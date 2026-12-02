const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { Pool } = require('pg');
require('../dist/config.js');
const { migrate } = require('../dist/database/migrate.js');
const { digest, encryptSecret } = require('../dist/auth/crypto.js');

// CRM-11: a hand-built synthetic dataset with independently computed expectations, scope checks and drill-through reconciliation.
test('crm pipeline: scoped metrics match independent calculations and their drill-through lists', async () => {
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
    const report = async (actor, query = '') => { const r = await call(`/crm/pipeline${query}`, 'GET', undefined, actor); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
    const total = async (actor, path) => (await call(path, 'GET', undefined, actor)).data.total;

    const empty = await report('manager');
    const today = empty.today, day = n => { const d = new Date(today + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
    assert.deepEqual([empty.open.count, empty.leads.createdInPeriod, empty.closed.winRate, empty.leads.conversionRate, empty.activities.open], [0, 0, null, null, 0], 'an empty system reports zeros and no rates');
    assert.equal(empty.timezone, 'Asia/Kolkata'); assert.equal(empty.currency, 'INR'); assert.equal(empty.period.to, today); assert.equal(empty.period.from, today.slice(0, 8) + '01');

    // ---- synthetic dataset -------------------------------------------------------------------------------------------------
    const lead = async (name, actor = 'repA') => (await call('/crm/leads', 'POST', { displayName: name, nextAction: 'review requirements', businessNeed: 'Needs a service plan', contact: { newContact: { displayName: `Contact of ${name}` } } }, actor)).data;
    const qualify = async (l, actor = 'repA') => (await call(`/crm/leads/${l.id}/qualify`, 'POST', { version: l.version, identityConfirmed: true }, actor)).data;
    const opp = async (l, description, value, offset, actor) => (await call('/crm/opportunities', 'POST', { description, expectedCloseDate: day(offset), estimatedValue: value, link: { leadId: l.id } }, actor)).data;
    const close = async (o, outcome, reason, actor) => { const r = await call(`/crm/opportunities/${o.id}/${outcome}`, 'POST', { version: o.version, reason }, actor); assert.equal(r.status, 201); return r.data; };
    await pool.query("INSERT INTO erp_customers(code,name) VALUES('CUST-P1','Pipeline Customer Ltd')");

    const la1 = await qualify(await lead('Alpha One')), la2 = await lead('Alpha Two'), la3 = await lead('Alpha Three'), la4 = await qualify(await lead('Pipeline Customer'));
    const lb1 = await qualify(await lead('Beta One', 'repB'), 'repB');
    assert.equal((await call(`/crm/leads/${la3.id}/disqualify`, 'POST', { version: la3.version, reason: 'Not a fit' })).status, 201);
    const c = (await call(`/crm/duplicates/${la4.id}`, 'GET', undefined, 'steward')).data;
    assert.equal((await call(`/crm/duplicates/${la4.id}/decision`, 'POST', { version: c.lead.version, digest: c.digest, decision: 'LINK_EXISTING', customerCode: 'CUST-P1', rationale: 'Same organisation' }, 'steward')).status, 201);
    const converted = { version: (await call(`/crm/leads/${la4.id}`, 'GET', undefined, 'manager')).data.version, mode: 'LINK_EXISTING', customerCode: 'CUST-P1' };
    const conversionKey = randomUUID();
    assert.equal((await call(`/crm/leads/${la4.id}/convert`, 'POST', converted, 'manager', conversionKey)).status, 201);
    assert.equal((await call(`/crm/leads/${la4.id}/convert`, 'POST', converted, 'manager', conversionKey)).status, 201, 'a duplicate conversion request is the same conversion');
    assert.equal((await call(`/crm/leads/${la4.id}/convert`, 'POST', converted, 'manager')).status, 409);

    const o1 = await opp(la1, 'Open one', '1000.50', 10, 'repA'), o2 = await opp(la1, 'Open past close', '1500', 10, 'repA'), o3 = await opp(la1, 'Open later', '2000', 40, 'repA');
    const o4 = await opp(la1, 'To be won', '5000', 15, 'repA'), o5 = await opp(la1, 'To be lost', '700', 15, 'repA');
    const p1 = await opp(lb1, 'Beta open', '3000', 20, 'repB'), p2 = await opp(lb1, 'Beta won', '400', 20, 'repB');
    await close(o4, 'win', 'FIT_VALUE', 'repA'); await close(o5, 'lose', 'PRICE', 'repA'); const p2won = await close(p2, 'win', 'FIT_VALUE', 'repB');
    await pool.query('UPDATE erp_crm_opportunities SET expected_close_date=$2::date WHERE id=$1', [o2.id, day(-5)]); // an overdue forecast
    const act = async (l, subject, offset, actor = 'repA') => (await call('/crm/activities', 'POST', { type: 'TASK', subject, dueDate: day(offset), link: { leadId: l.id } }, actor)).data;
    await act(la2, 'Overdue A', -3); await act(la2, 'Upcoming A', 2);
    const done = await act(la2, 'Done A', 1), cancelled = await act(la2, 'Cancelled A', 5), overdueB = await act(lb1, 'Overdue B', -1, 'repB');
    assert.equal((await call(`/crm/activities/${done.id}/complete`, 'POST', { version: 1 })).status, 201);
    assert.equal((await call(`/crm/activities/${cancelled.id}/cancel`, 'POST', { version: 1, reason: 'No longer needed' })).status, 201);

    // ---- manager (all data): independent expectations ---------------------------------------------------------------------
    const money = cents => (cents / 100).toFixed(2);
    const m = await report('manager');
    assert.deepEqual(m.open, { count: 4, value: money(100050 + 150000 + 200000 + 300000), withValue: 4 });
    assert.deepEqual(m.openPastExpectedClose, { count: 1, value: '1500.00', withValue: 1 });
    const months = new Map(); for (const [date, cents] of [[day(10), 100050], [day(-5), 150000], [day(40), 200000], [day(20), 300000]]) { const k = date.slice(0, 7), v = months.get(k) || { count: 0, cents: 0 }; months.set(k, { count: v.count + 1, cents: v.cents + cents }); }
    assert.deepEqual(m.openByCloseMonth, [...months].sort(([a], [b]) => a.localeCompare(b)).map(([month, v]) => ({ month, count: v.count, value: money(v.cents), withValue: v.count })));
    assert.deepEqual(m.openByOwner.map(o => [o.ownerEmail, o.count, o.value]), [['repA@test.example', 3, money(100050 + 150000 + 200000)], ['repB@test.example', 1, '3000.00']]);
    assert.deepEqual([m.closed.won, m.closed.lost], [{ count: 2, value: '5400.00', withValue: 2 }, { count: 1, value: '700.00', withValue: 1 }]);
    assert.equal(m.closed.winRate, 0.6667); assert.deepEqual(m.closed.winReasons, [{ reason: 'FIT_VALUE', count: 2 }]); assert.deepEqual(m.closed.lossReasons, [{ reason: 'PRICE', count: 1 }]);
    assert.deepEqual(m.leads.byStatus, { NEW: 1, QUALIFIED: 2, DISQUALIFIED: 1, CONVERTED: 1 });
    assert.deepEqual([m.leads.createdInPeriod, m.leads.convertedOfCreated, m.leads.disqualifiedOfCreated, m.leads.conversionRate], [5, 1, 1, 0.2], 'the lead converted once counts once');
    assert.deepEqual(m.activities, { open: 3, overdue: 2, dueNext7Days: 1, completedInPeriod: 1, cancelledInPeriod: 1, overdueByAssignee: [{ assigneeId: people.repA.id, assigneeEmail: 'repA@test.example', count: 1 }, { assigneeId: people.repB.id, assigneeEmail: 'repB@test.example', count: 1 }] });

    // ---- scope: representatives see only their own data; others are denied ------------------------------------------------
    const a = await report('repA'), b = await report('repB');
    assert.deepEqual([a.open.count, a.open.value, a.closed.won.count, a.closed.lost.count, a.closed.winRate], [3, money(100050 + 150000 + 200000), 1, 1, 0.5]);
    assert.deepEqual(a.leads.byStatus, { NEW: 1, QUALIFIED: 1, DISQUALIFIED: 1, CONVERTED: 1 }); assert.deepEqual(a.openByOwner.map(o => o.ownerEmail), ['repA@test.example']);
    assert.deepEqual([a.activities.open, a.activities.overdue, a.activities.completedInPeriod, a.activities.overdueByAssignee.length], [2, 1, 1, 1]);
    assert.deepEqual([b.open.count, b.open.value, b.closed.won.count, b.closed.lost.count, b.leads.byStatus.QUALIFIED, b.activities.overdue, b.activities.completedInPeriod], [1, '3000.00', 1, 0, 1, 1, 0]);
    assert.equal(JSON.stringify(b).includes('repA@test.example'), false, "no other user's identity appears in a representative's report");
    for (const actor of ['admin', 'steward']) assert.equal((await call('/crm/pipeline', 'GET', undefined, actor)).status, 403, actor);

    // ---- every figure reconciles with its drill-through list under the same scope --------------------------------------
    const { from, to } = m.period;
    assert.equal(await total('manager', '/crm/opportunities?stage=OPEN'), m.open.count);
    assert.equal(await total('manager', '/crm/opportunities?stage=OPEN&overdueClose=true'), m.openPastExpectedClose.count);
    assert.equal(await total('manager', `/crm/opportunities?stage=OPEN&ownerId=${people.repA.id}`), 3);
    assert.equal(await total('manager', `/crm/opportunities?stage=WON&closedFrom=${from}&closedTo=${to}`), m.closed.won.count);
    assert.equal(await total('manager', `/crm/opportunities?stage=LOST&closedFrom=${from}&closedTo=${to}`), m.closed.lost.count);
    for (const status of ['NEW', 'QUALIFIED', 'DISQUALIFIED', 'CONVERTED']) assert.equal(await total('manager', `/crm/leads?status=${status}`), m.leads.byStatus[status], status);
    assert.equal(await total('manager', `/crm/leads?createdFrom=${from}&createdTo=${to}`), m.leads.createdInPeriod);
    assert.equal(await total('manager', '/crm/activities?view=OVERDUE'), m.activities.overdue);
    assert.equal(await total('manager', '/crm/activities?view=UPCOMING'), m.activities.open - m.activities.overdue);
    assert.equal(await total('manager', `/crm/activities?view=OVERDUE&assigneeId=${people.repB.id}`), 1);
    assert.equal(await total('manager', `/crm/activities?view=COMPLETED&closedFrom=${from}&closedTo=${to}`), m.activities.completedInPeriod);
    assert.equal(await total('repA', '/crm/opportunities?stage=OPEN'), a.open.count); assert.equal(await total('repB', '/crm/opportunities?stage=OPEN'), b.open.count);
    assert.equal(await total('repB', `/crm/opportunities?stage=OPEN&ownerId=${people.repA.id}`), 0, "drill-through never reaches another user's records");
    assert.equal(await total('repA', '/crm/activities?view=OVERDUE'), a.activities.overdue);

    // ---- changes in stage and owner move the numbers consistently --------------------------------------------------------
    const p2Now = (await call(`/crm/opportunities/${p2won.id}`, 'GET', undefined, 'manager')).data;
    assert.equal((await call(`/crm/opportunities/${p2won.id}/reopen`, 'POST', { version: p2Now.version, reason: 'Customer reopened talks' }, 'manager')).status, 201);
    let r = await report('manager');
    assert.deepEqual([r.open.count, r.open.value, r.closed.won.count, r.closed.won.value, r.closed.winRate], [5, money(100050 + 150000 + 200000 + 300000 + 40000), 1, '5000.00', 0.5]);
    const o1Now = (await call(`/crm/opportunities/${o1.id}`, 'GET', undefined, 'manager')).data;
    assert.equal((await call(`/crm/opportunities/${o1.id}/transfer`, 'POST', { version: o1Now.version, ownerId: people.repB.id, reason: 'Moving the account' }, 'manager')).status, 201);
    r = await report('manager');
    assert.equal(r.openByOwner.find(o => o.ownerEmail === 'repA@test.example').count, 2); assert.equal(r.openByOwner.find(o => o.ownerEmail === 'repB@test.example').count, 3);
    assert.equal((await report('repA')).open.count, 2); assert.equal((await report('repB')).open.count, 3, 'repB now owns P1, the reopened P2 and the transferred O1');

    // ---- period handling and validation ------------------------------------------------------------------------------------------
    const past = await report('manager', '?from=2000-01-01&to=2000-01-31');
    assert.deepEqual([past.closed.won.count, past.closed.winRate, past.leads.createdInPeriod, past.leads.conversionRate, past.activities.completedInPeriod], [0, null, 0, null, 0]);
    assert.equal(past.open.count, 5, 'open metrics are as of now, not period-bound');
    assert.equal((await call('/crm/pipeline?from=2026-02-01&to=2026-01-01')).status, 400);
    assert.equal((await call('/crm/pipeline?from=2024-01-01&to=2026-01-01')).status, 400, 'periods are limited to 366 days');
    assert.equal((await call('/crm/pipeline?from=not-a-date')).status, 400);

    // Reporting changes nothing and touches no finance record.
    assert.deepEqual(await finance(), financeBefore);
  } finally {
    if (app) await app.close();
    await pool.end(); process.env.DATABASE_URL = originalUrl;
    await owner.query(`DROP SCHEMA "${schema}" CASCADE`); await owner.end();
  }
});
