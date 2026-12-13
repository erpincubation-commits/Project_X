const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { Pool } = require('pg');
require('../dist/config.js');
const { migrate } = require('../dist/database/migrate.js');
const { digest, encryptSecret } = require('../dist/auth/crypto.js');

// CRM-07 synthetic cases: scoped opportunities, stage machine, transfer policy, stale/concurrent writes, no ledger or stock effects.
test('crm opportunities: scoped stage machine, transfer policy, retries, concurrency and no ledger effects', async () => {
  process.env.MFA_ENCRYPTION_KEY = '6'.repeat(64);
  const originalUrl = process.env.DATABASE_URL, owner = new Pool({ connectionString: originalUrl });
  const schema = `erp_test_${randomUUID().replaceAll('-', '')}`;
  await owner.query(`CREATE SCHEMA "${schema}"`);
  const url = new URL(originalUrl); url.searchParams.set('options', `-c search_path=${schema}`); process.env.DATABASE_URL = url.toString();
  const pool = new Pool({ connectionString: url.toString() }); let app;
  try {
    await migrate(pool);
    const people = {};
    for (const [name, role] of Object.entries({ admin: 'admin', auditor: 'auditor', repA: 'sales_representative', repB: 'sales_representative', manager: 'sales_manager', steward: 'customer_data_steward' })) {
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
    await pool.query("INSERT INTO erp_customers(code,name) VALUES('CUST-OPP','Example Customer Ltd')");
    const future = days => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
    const qualifiedLead = async (name, actor = 'repA') => {
      let lead = (await call('/crm/leads', 'POST', { displayName: name, nextAction: 'review requirements', businessNeed: 'Needs a service plan', contact: { newContact: { displayName: 'Sam Example' } } }, actor)).data;
      lead = (await call(`/crm/leads/${lead.id}/qualify`, 'POST', { version: lead.version, identityConfirmed: true }, actor)).data; assert.equal(lead.status, 'QUALIFIED'); return lead;
    };
    const oppInput = (link, extra = {}) => ({ description: 'Annual service plan', expectedCloseDate: future(30), estimatedValue: '1500.50', link, ...extra });

    const lead = await qualifiedLead('Example Prospect');
    const newLead = (await call('/crm/leads', 'POST', { displayName: 'Unqualified Prospect', nextAction: 'review requirements', contact: { newContact: { displayName: 'Alex Example' } } })).data;

    // Scope and validation.
    for (const actor of ['admin', 'auditor', 'steward']) assert.equal((await call('/crm/opportunities', 'GET', undefined, actor)).status, 403, actor);
    assert.equal((await call('/crm/opportunities', 'POST', oppInput({ leadId: newLead.id }))).status, 409, 'lead must be Qualified');
    assert.equal((await call('/crm/opportunities', 'POST', oppInput({ leadId: lead.id }, { estimatedValue: '12.345' }))).status, 400);
    assert.equal((await call('/crm/opportunities', 'POST', oppInput({ leadId: lead.id }, { estimatedValue: '-5' }))).status, 400);
    assert.equal((await call('/crm/opportunities', 'POST', oppInput({ leadId: lead.id }, { expectedCloseDate: future(-2) }))).status, 409, 'past close date');
    assert.equal((await call('/crm/opportunities', 'POST', { description: 'No link', expectedCloseDate: future(5) })).status, 400);
    assert.equal((await call('/crm/opportunities', 'POST', oppInput({ leadId: lead.id, customerCode: 'CUST-OPP' }))).status, 400, 'exactly one link');
    assert.equal((await call('/crm/opportunities', 'POST', oppInput({ leadId: lead.id }), 'repB')).status, 404, "another team's lead is hidden");
    assert.equal((await call('/crm/opportunities', 'POST', oppInput({ customerCode: 'CUST-OPP' }), 'repA')).status, 403, 'representatives cannot link customers');
    assert.equal((await call('/crm/opportunities', 'POST', oppInput({ customerCode: 'NOPE' }), 'manager')).status, 404);
    assert.equal((await call('/crm/opportunities', 'POST', oppInput({ leadId: lead.id }, { ownerId: people.repB.id }))).status, 403, 'only managers choose another owner');

    // Create with retries and a simultaneous duplicate request.
    const key = randomUUID();
    const created = await Promise.all([1, 2].map(() => call('/crm/opportunities', 'POST', oppInput({ leadId: lead.id }), 'repA', key)));
    assert.deepEqual(created.map(r => r.status), [201, 201]); assert.deepEqual(created[0].data, created[1].data);
    let opp = created[0].data;
    assert.equal(opp.stage, 'OPEN'); assert.equal(opp.currency, 'INR'); assert.equal(opp.estimatedValue, '1500.50'); assert.equal(opp.ownerId, people.repA.id); assert.equal(opp.leadId, lead.id); assert.match(opp.number, /^OPP-\d+$/);
    assert.equal(await count('erp_crm_opportunities'), 1);
    assert.equal((await call('/crm/opportunities', 'POST', oppInput({ leadId: lead.id }, { description: 'Different' }), 'repA', key)).status, 409, 'same key, different payload');
    const customerOpp = (await call('/crm/opportunities', 'POST', oppInput({ customerCode: 'CUST-OPP' }, { estimatedValue: null }), 'manager')).data;
    assert.equal(customerOpp.customerCode, 'CUST-OPP'); assert.equal(customerOpp.customerName, 'Example Customer Ltd'); assert.equal(customerOpp.leadId, null); assert.equal(customerOpp.estimatedValue, null);

    // History and searches obey the opportunity's scope.
    const denied = await count("erp_audit_events WHERE action='crm.access_denied'");
    for (const path of [`/crm/opportunities/${opp.id}`, `/crm/opportunities/${opp.id}/history`]) assert.equal((await call(path, 'GET', undefined, 'repB')).status, 404, path);
    assert.equal(await count("erp_audit_events WHERE action='crm.access_denied'"), denied + 2);
    assert.equal((await call(`/crm/opportunities/${opp.id}`, 'PATCH', { version: 1, description: 'Taken over', expectedCloseDate: future(9) }, 'repB')).status, 404);
    assert.equal((await call('/crm/opportunities', 'GET', undefined, 'repB')).data.total, 0);
    assert.equal((await call('/crm/opportunities', 'GET', undefined, 'repA')).data.total, 1);
    assert.equal((await call('/crm/opportunities', 'GET', undefined, 'manager')).data.total, 2);
    assert.equal((await call('/crm/opportunities?search=OPP-1', 'GET', undefined, 'manager')).data.items.every(i => i.number.toLowerCase().includes('opp-1')), true);

    // Edit while Open; stale versions are rejected.
    let result = await call(`/crm/opportunities/${opp.id}`, 'PATCH', { version: 1, description: 'Annual service plan (revised)', expectedCloseDate: future(45), estimatedValue: '2000' }); assert.equal(result.status, 200); opp = result.data; assert.equal(opp.version, 2);
    assert.equal((await call(`/crm/opportunities/${opp.id}`, 'PATCH', { version: 1, description: 'Stale edit', expectedCloseDate: future(45) })).status, 409);

    // Stage machine: reasons required, Other needs an explanation, only Open can close, only a manager reopens.
    const winPath = `/crm/opportunities/${opp.id}/win`, losePath = `/crm/opportunities/${opp.id}/lose`;
    assert.equal((await call(winPath, 'POST', { version: 2, reason: 'OTHER' })).status, 400);
    assert.equal((await call(winPath, 'POST', { version: 2, reason: 'PRICE' })).status, 400, 'loss reason is not a win reason');
    assert.equal((await call(losePath, 'POST', { version: 2, reason: 'FIT_VALUE' })).status, 400, 'win reason is not a loss reason');
    result = await call(winPath, 'POST', { version: 2, reason: 'FIT_VALUE' }); assert.equal(result.status, 201); opp = result.data;
    assert.equal(opp.stage, 'WON'); assert.equal(opp.outcomeReason, 'FIT_VALUE'); assert.equal(opp.version, 3);
    assert.equal((await call(winPath, 'POST', { version: 3, reason: 'FIT_VALUE' })).status, 409, 'cannot win twice');
    assert.equal((await call(losePath, 'POST', { version: 3, reason: 'TIMING' })).status, 409, 'invalid reversal without reopening');
    assert.equal((await call(`/crm/opportunities/${opp.id}`, 'PATCH', { version: 3, description: 'Edit won', expectedCloseDate: future(9) })).status, 409);
    assert.equal((await call(`/crm/opportunities/${opp.id}/reopen`, 'POST', { version: 3, reason: 'Customer reopened talks' })).status, 403);
    result = await call(`/crm/opportunities/${opp.id}/reopen`, 'POST', { version: 3, reason: 'Customer reopened talks' }, 'manager'); assert.equal(result.status, 201); opp = result.data;
    assert.equal(opp.stage, 'OPEN'); assert.equal(opp.outcomeReason, null); assert.equal(opp.version, 4);
    assert.equal((await call(`/crm/opportunities/${opp.id}/reopen`, 'POST', { version: 4, reason: 'Already open' }, 'manager')).status, 409);
    result = await call(losePath, 'POST', { version: 4, reason: 'OTHER', note: 'Budget frozen' }); assert.equal(result.status, 201); opp = result.data; assert.equal(opp.stage, 'LOST'); assert.equal(opp.outcomeNote, 'Budget frozen');
    assert.deepEqual((await call(`/crm/opportunities/${opp.id}/history`)).data.map(h => h.action), ['lost', 'reopened', 'won', 'updated', 'created']);

    // Concurrent decisions: win and lose race; exactly one is applied.
    const racing = (await call('/crm/opportunities', 'POST', oppInput({ leadId: lead.id }, { description: 'Racing opportunity' }))).data;
    const race = await Promise.all([call(`/crm/opportunities/${racing.id}/win`, 'POST', { version: 1, reason: 'FIT_VALUE' }), call(`/crm/opportunities/${racing.id}/lose`, 'POST', { version: 1, reason: 'PRICE' })]);
    assert.deepEqual(race.map(r => r.status).sort(), [201, 409]);

    // Lead policies: an Open opportunity blocks disqualification; transfer moves Open opportunities held by the previous owner.
    const open = (await call('/crm/opportunities', 'POST', oppInput({ leadId: lead.id }, { description: 'Open on the lead' }))).data;
    const managerOwned = (await call('/crm/opportunities', 'POST', oppInput({ leadId: lead.id }, { description: 'Manager owned', ownerId: people.manager.id }), 'manager')).data;
    let leadNow = (await call(`/crm/leads/${lead.id}`)).data;
    assert.equal((await call(`/crm/leads/${lead.id}/disqualify`, 'POST', { version: leadNow.version, reason: 'Not a fit' })).status, 409, 'Open opportunity blocks disqualification');
    leadNow = (await call(`/crm/leads/${lead.id}`, 'GET', undefined, 'manager')).data;
    assert.equal((await call(`/crm/leads/${lead.id}/transfer`, 'POST', { version: leadNow.version, ownerId: people.repB.id, reason: 'Rebalancing the team' }, 'manager')).status, 201);
    assert.equal((await call(`/crm/opportunities/${open.id}`, 'GET', undefined, 'repB')).data.ownerId, people.repB.id, 'Open opportunity follows the lead');
    assert.equal((await call(`/crm/opportunities/${open.id}`, 'GET', undefined, 'repA')).status, 404, 'previous owner loses it');
    assert.equal((await call(`/crm/opportunities/${managerOwned.id}`, 'GET', undefined, 'manager')).data.ownerId, people.manager.id, 'opportunities owned by someone else stay');
    assert.equal((await call(`/crm/opportunities/${opp.id}`, 'GET', undefined, 'repA')).data.stage, 'LOST', 'closed opportunities stay with their owner');
    assert.equal((await call(`/crm/opportunities/${open.id}/history`, 'GET', undefined, 'repB')).data[0].action, 'transferred');

    // Opportunity transfer: manager-only, different eligible owner, Open only.
    const o = (await call(`/crm/opportunities/${open.id}`, 'GET', undefined, 'manager')).data, tp = `/crm/opportunities/${open.id}/transfer`;
    assert.equal((await call(tp, 'POST', { version: o.version, ownerId: people.repA.id, reason: 'Back to A' }, 'repB')).status, 403);
    assert.equal((await call(tp, 'POST', { version: o.version, ownerId: people.repB.id, reason: 'Same owner' }, 'manager')).status, 409);
    assert.equal((await call(tp, 'POST', { version: o.version, ownerId: people.steward.id, reason: 'Wrong role' }, 'manager')).status, 409);
    assert.equal((await call(tp, 'POST', { version: o.version + 5, ownerId: people.repA.id, reason: 'Stale version' }, 'manager')).status, 409);
    assert.equal((await call(tp, 'POST', { version: o.version, ownerId: people.repA.id, reason: 'Back to A' }, 'manager')).status, 201);
    assert.equal((await call(`/crm/opportunities/${opp.id}/transfer`, 'POST', { version: opp.version, ownerId: people.repB.id, reason: 'Closed record' }, 'manager')).status, 409, 'closed opportunities are not transferred');

    // A closed opportunity cannot be reopened while its owner is inactive.
    await pool.query('UPDATE erp_users SET active=false WHERE id=$1', [people.repA.id]);
    assert.equal((await call(`/crm/opportunities/${opp.id}/reopen`, 'POST', { version: opp.version, reason: 'Owner inactive' }, 'manager')).status, 409);
    await pool.query('UPDATE erp_users SET active=true WHERE id=$1', [people.repA.id]);

    // Opportunities and their stages never touched the ledger, stock, invoices or the customer register.
    assert.deepEqual(await finance(), financeBefore);
    assert.equal(await count('erp_customers'), 1);
    assert.equal((await pool.query('SELECT stage FROM erp_crm_opportunities WHERE id=$1', [opp.id])).rows[0].stage, 'LOST');
  } finally {
    if (app) await app.close();
    await pool.end(); process.env.DATABASE_URL = originalUrl;
    await owner.query(`DROP SCHEMA "${schema}" CASCADE`); await owner.end();
  }
});
