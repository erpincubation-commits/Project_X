const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { Pool } = require('pg');
require('../dist/config.js');
const { migrate } = require('../dist/database/migrate.js');
const { digest, encryptSecret } = require('../dist/auth/crypto.js');

// CRM-08 synthetic cases: scoped follow-ups, business-calendar overdue, modify rights, transfer policy, stale/concurrent writes.
test('crm activities: scoped views, overdue by business date, rights, reassignment, transfer policy and retries', async () => {
  process.env.MFA_ENCRYPTION_KEY = '6'.repeat(64);
  const originalUrl = process.env.DATABASE_URL, owner = new Pool({ connectionString: originalUrl });
  const schema = `erp_test_${randomUUID().replaceAll('-', '')}`;
  await owner.query(`CREATE SCHEMA "${schema}"`);
  const url = new URL(originalUrl); url.searchParams.set('options', `-c search_path=${schema}`); process.env.DATABASE_URL = url.toString();
  const pool = new Pool({ connectionString: url.toString() }); let app;
  try {
    await migrate(pool);
    const people = {};
    for (const [name, role] of Object.entries({ admin: 'admin', repA: 'sales_representative', repB: 'sales_representative', manager: 'sales_manager', steward: 'customer_data_steward' })) {
      const id = randomUUID(), token = randomBytes(32).toString('hex');
      await pool.query('INSERT INTO erp_users(id,email,password_hash,role,mfa_secret) VALUES($1,$2,$3,$4,$5)', [id, `${name}@test.example`, 'test-fixture-not-a-password-hash', role, encryptSecret('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', id)]);
      await pool.query("INSERT INTO erp_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '8 hours')", [digest(token), id]); people[name] = { id, token };
    }
    app = await require('../dist/bootstrap.js').createApplication(); await app.listen(0, '127.0.0.1'); const base = await app.getUrl();
    async function call(path, method = 'GET', body, actor = 'repA', key = randomUUID()) {
      const response = await fetch(base + '/api/v1' + path, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${people[actor].token}`, ...(key ? { 'Idempotency-Key': key } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
      return { status: response.status, data: await response.json() };
    }
    const count = async table => Number((await pool.query(`SELECT count(*) FROM ${table}`)).rows[0].count);
    const finance = async () => [await count('erp_journals'), await count('erp_stock_entries'), await count('erp_trade_invoices')];
    const financeBefore = await finance();

    // Business calendar: today is taken in the configured timezone, and overdue is relative to it.
    const first = (await call('/crm/activities?view=ALL')).data;
    assert.equal(first.timezone, 'Asia/Kolkata');
    assert.equal(first.today, new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()));
    const day = n => { const d = new Date(first.today + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

    const lead = await (async () => {
      let l = (await call('/crm/leads', 'POST', { displayName: 'Example Prospect', nextAction: 'review requirements', businessNeed: 'Needs a service plan', contact: { newContact: { displayName: 'Sam Example' } } })).data;
      return (await call(`/crm/leads/${l.id}/qualify`, 'POST', { version: l.version, identityConfirmed: true })).data;
    })();
    const opp = (await call('/crm/opportunities', 'POST', { description: 'Annual service plan', expectedCloseDate: day(30), estimatedValue: '1000', link: { leadId: lead.id } })).data;
    const input = (link, extra = {}) => ({ type: 'TASK', subject: 'Send overview', dueDate: day(3), link, ...extra });

    // Scope and validation.
    for (const actor of ['admin', 'steward']) assert.equal((await call('/crm/activities', 'GET', undefined, actor)).status, 403, actor);
    assert.equal((await call('/crm/activities', 'POST', input({ leadId: lead.id }, { type: 'EMAIL' }))).status, 400);
    assert.equal((await call('/crm/activities', 'POST', input({ leadId: lead.id }, { subject: 'x' }))).status, 400);
    assert.equal((await call('/crm/activities', 'POST', { type: 'TASK', subject: 'No link', dueDate: day(1) })).status, 400);
    assert.equal((await call('/crm/activities', 'POST', input({ leadId: lead.id, opportunityId: opp.id }))).status, 400, 'exactly one link');
    assert.equal((await call('/crm/activities', 'POST', input({ leadId: lead.id }), 'repB')).status, 404, "another user's lead is hidden");
    assert.equal((await call('/crm/activities', 'POST', input({ opportunityId: opp.id }), 'repB')).status, 404, "another user's opportunity is hidden");
    assert.equal((await call('/crm/activities', 'POST', input({ leadId: randomUUID() }))).status, 404, 'missing record looks the same');
    assert.equal((await call('/crm/activities', 'POST', input({ leadId: lead.id }, { assigneeId: people.repB.id }))).status, 403, 'only managers assign others');
    assert.equal((await call('/crm/activities', 'POST', input({ leadId: lead.id }, { assigneeId: people.steward.id }), 'manager')).status, 409, 'assignee must be an active sales user');

    // Create with retries and a simultaneous duplicate request.
    const key = randomUUID();
    const created = await Promise.all([1, 2].map(() => call('/crm/activities', 'POST', input({ leadId: lead.id }), 'repA', key)));
    assert.deepEqual(created.map(r => r.status), [201, 201]); assert.deepEqual(created[0].data, created[1].data);
    let act = created[0].data;
    assert.equal(act.state, 'OPEN'); assert.equal(act.assigneeId, people.repA.id); assert.equal(act.overdue, false); assert.match(act.number, /^ACT-\d+$/); assert.equal(act.linkedName, 'Example Prospect');
    assert.equal(await count('erp_crm_activities'), 1);
    assert.equal((await call('/crm/activities', 'POST', input({ leadId: lead.id }, { subject: 'Different' }), 'repA', key)).status, 409, 'same key, different payload');

    // Visibility: assignee, linked-record owner and managers see it; nobody else does. Denied reads are audited.
    const managerActivity = (await call('/crm/activities', 'POST', input({ opportunityId: opp.id }, { type: 'CALL', subject: 'Call about pricing', assigneeId: people.manager.id }), 'manager')).data;
    assert.equal((await call(`/crm/activities/${managerActivity.id}`, 'GET', undefined, 'repA')).status, 200, 'owner of the linked opportunity can see it');
    const denied = await count("erp_audit_events WHERE action='crm.access_denied'");
    for (const path of [`/crm/activities/${act.id}`, `/crm/activities/${act.id}/history`]) assert.equal((await call(path, 'GET', undefined, 'repB')).status, 404, path);
    assert.equal(await count("erp_audit_events WHERE action='crm.access_denied'"), denied + 2);
    assert.equal((await call(`/crm/activities/${act.id}/complete`, 'POST', { version: 1 }, 'repB')).status, 404);
    assert.equal((await call('/crm/activities?view=ALL', 'GET', undefined, 'repB')).data.total, 0);
    assert.equal((await call('/crm/activities?view=ALL', 'GET', undefined, 'repA')).data.total, 2);
    assert.equal((await call('/crm/activities?view=ALL', 'GET', undefined, 'manager')).data.total, 2);
    assert.equal((await call('/crm/activities?view=ALL&mine=true', 'GET', undefined, 'manager')).data.total, 1);
    // Visibility is not the right to change: the lead owner cannot complete the manager's activity.
    assert.equal((await call(`/crm/activities/${managerActivity.id}/complete`, 'POST', { version: 1 }, 'repA')).status, 403);
    assert.equal((await call(`/crm/activities/${act.id}/complete`, 'POST', { version: 99 }, 'manager')).status, 409, 'managers can change but versions still apply');

    // Upcoming and overdue views follow the business date; due today is not overdue.
    const overdue = (await call('/crm/activities', 'POST', input({ leadId: lead.id }, { subject: 'Chase the quote', dueDate: day(-3) }))).data;
    const dueToday = (await call('/crm/activities', 'POST', input({ leadId: lead.id }, { type: 'MEETING', subject: 'Review meeting', dueDate: day(0) }))).data;
    assert.equal(overdue.overdue, true); assert.equal(dueToday.overdue, false);
    const view = async (name, actor = 'repA') => (await call(`/crm/activities?view=${name}`, 'GET', undefined, actor)).data.items.map(i => i.number).sort();
    assert.deepEqual(await view('OVERDUE'), [overdue.number]);
    assert.deepEqual(await view('UPCOMING'), [act.number, dueToday.number, managerActivity.number].sort());
    assert.deepEqual(await view('COMPLETED'), []);

    // Edit, complete, cancel: stale versions, closed records and simultaneous decisions.
    let result = await call(`/crm/activities/${act.id}`, 'PATCH', { version: 1, type: 'CALL', subject: 'Call with overview', dueDate: day(5), notes: 'Keep it short' }); assert.equal(result.status, 200); act = result.data; assert.equal(act.version, 2); assert.equal(act.type, 'CALL');
    assert.equal((await call(`/crm/activities/${act.id}`, 'PATCH', { version: 1, type: 'CALL', subject: 'Stale', dueDate: day(5) })).status, 409);
    result = await call(`/crm/activities/${overdue.id}/complete`, 'POST', { version: 1, note: 'Quote sent' }); assert.equal(result.status, 201); assert.equal(result.data.state, 'COMPLETED'); assert.equal(result.data.overdue, false, 'completed work is not overdue'); assert.ok(result.data.closedAt);
    assert.equal((await call(`/crm/activities/${overdue.id}/complete`, 'POST', { version: 2 })).status, 409, 'cannot complete twice');
    assert.equal((await call(`/crm/activities/${overdue.id}`, 'PATCH', { version: 2, type: 'TASK', subject: 'Edit closed', dueDate: day(1) })).status, 409);
    assert.deepEqual(await view('COMPLETED'), [overdue.number]); assert.deepEqual(await view('OVERDUE'), []);
    assert.equal((await call(`/crm/activities/${dueToday.id}/cancel`, 'POST', { version: 1, reason: 'x' })).status, 400, 'cancellation needs a reason');
    assert.equal((await call(`/crm/activities/${dueToday.id}/cancel`, 'POST', { version: 1, reason: 'Meeting no longer needed' })).status, 201);
    assert.deepEqual(await view('CANCELLED'), [dueToday.number]);
    const race = await Promise.all([call(`/crm/activities/${act.id}/complete`, 'POST', { version: 2 }), call(`/crm/activities/${act.id}/cancel`, 'POST', { version: 2, reason: 'No longer relevant' })]);
    assert.deepEqual(race.map(r => r.status).sort(), [201, 409]);
    assert.deepEqual((await call(`/crm/activities/${overdue.id}/history`)).data.map(h => h.action), ['completed', 'created']);

    // Reassignment is manager-only, to a different eligible user, and only while Open.
    const open = (await call('/crm/activities', 'POST', input({ leadId: lead.id }, { subject: 'Reassign me' }))).data, rp = `/crm/activities/${open.id}/reassign`;
    assert.equal((await call(rp, 'POST', { version: 1, assigneeId: people.repB.id, reason: 'Covering' }, 'repA')).status, 403);
    assert.equal((await call(rp, 'POST', { version: 1, assigneeId: people.repA.id, reason: 'Same user' }, 'manager')).status, 409);
    assert.equal((await call(rp, 'POST', { version: 1, assigneeId: people.steward.id, reason: 'Wrong role' }, 'manager')).status, 409);
    result = await call(rp, 'POST', { version: 1, assigneeId: people.manager.id, reason: 'Manager takes it over' }, 'manager'); assert.equal(result.status, 201); assert.equal(result.data.assigneeId, people.manager.id);
    assert.equal((await call(`/crm/activities/${overdue.id}/reassign`, 'POST', { version: 3, assigneeId: people.manager.id, reason: 'Closed activity' }, 'manager')).status, 409);
    const reassigned = (await call(`/crm/activities/${open.id}/history`)).data[0]; assert.equal(reassigned.action, 'reassigned'); assert.equal(reassigned.snapshot.context.toAssigneeId, people.manager.id);

    // Transfer policy: Open activities held by the previous owner follow a transferred lead (and its Open opportunities).
    const onLead = (await call('/crm/activities', 'POST', input({ leadId: lead.id }, { subject: 'On the lead' }))).data;
    const onOpp = (await call('/crm/activities', 'POST', input({ opportunityId: opp.id }, { subject: 'On the opportunity' }))).data;
    const leadNow = (await call(`/crm/leads/${lead.id}`, 'GET', undefined, 'manager')).data;
    assert.equal((await call(`/crm/leads/${lead.id}/transfer`, 'POST', { version: leadNow.version, ownerId: people.repB.id, reason: 'Rebalancing the team' }, 'manager')).status, 201);
    for (const record of [onLead, onOpp]) assert.equal((await call(`/crm/activities/${record.id}`, 'GET', undefined, 'repB')).data.assigneeId, people.repB.id, record.subject);
    assert.equal((await call(`/crm/activities/${open.id}`, 'GET', undefined, 'manager')).data.assigneeId, people.manager.id, "other people's activities stay");
    assert.equal((await call(`/crm/activities/${overdue.id}`, 'GET', undefined, 'manager')).data.assigneeId, people.repA.id, 'closed activities stay');
    assert.equal((await call(`/crm/activities/${onLead.id}/history`, 'GET', undefined, 'repB')).data[0].snapshot.context.via, 'lead_transfer');
    // Opportunity transfer moves its own Open activities from the previous owner.
    const second = (await call('/crm/opportunities', 'POST', { description: 'Second opportunity', expectedCloseDate: day(20), link: { customerCode: 'CUST-X' } }, 'manager'));
    assert.equal(second.status, 404, 'unknown customer');
    await pool.query("INSERT INTO erp_customers(code,name) VALUES('CUST-X','Example Customer Ltd')");
    const customerOpp = (await call('/crm/opportunities', 'POST', { description: 'Customer renewal', expectedCloseDate: day(20), ownerId: people.repA.id, link: { customerCode: 'CUST-X' } }, 'manager')).data;
    const renewalTask = (await call('/crm/activities', 'POST', input({ opportunityId: customerOpp.id }, { subject: 'Renewal call' }), 'repA')).data;
    assert.equal((await call(`/crm/opportunities/${customerOpp.id}/transfer`, 'POST', { version: customerOpp.version, ownerId: people.repB.id, reason: 'Moving accounts' }, 'manager')).status, 201);
    assert.equal((await call(`/crm/activities/${renewalTask.id}`, 'GET', undefined, 'repB')).data.assigneeId, people.repB.id);

    // Activities create no customer, ledger, stock or invoice effects.
    assert.deepEqual(await finance(), financeBefore);
    assert.equal(await count('erp_customers'), 1);
  } finally {
    if (app) await app.close();
    await pool.end(); process.env.DATABASE_URL = originalUrl;
    await owner.query(`DROP SCHEMA "${schema}" CASCADE`); await owner.end();
  }
});
