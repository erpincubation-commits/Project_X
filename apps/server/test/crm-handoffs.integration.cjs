const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { Pool } = require('pg');
require('../dist/config.js');
const { migrate } = require('../dist/database/migrate.js');
const { digest, encryptSecret } = require('../dist/auth/crypto.js');

// CRM-10 synthetic cases: eligibility, frozen minimal payload, scope, separation of duties, retry/version policy, no finance effects.
test('crm handoffs: eligibility, frozen payload, scope, acknowledgement, withdrawal, reopen policy and retries', async () => {
  process.env.MFA_ENCRYPTION_KEY = '6'.repeat(64);
  const originalUrl = process.env.DATABASE_URL, owner = new Pool({ connectionString: originalUrl });
  const schema = `erp_test_${randomUUID().replaceAll('-', '')}`;
  await owner.query(`CREATE SCHEMA "${schema}"`);
  const url = new URL(originalUrl); url.searchParams.set('options', `-c search_path=${schema}`); process.env.DATABASE_URL = url.toString();
  const pool = new Pool({ connectionString: url.toString() }); let app;
  try {
    await migrate(pool);
    const people = {};
    for (const [name, role] of Object.entries({ admin: 'admin', repA: 'sales_representative', repB: 'sales_representative', manager: 'sales_manager', manager2: 'sales_manager', steward: 'customer_data_steward' })) {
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
    await pool.query("INSERT INTO erp_customers(code,name) VALUES('CUST-HAND','Handoff Customer Ltd')");
    const customersBefore = (await pool.query('SELECT code,name,created_at FROM erp_customers')).rows;
    const future = n => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
    const opp = async (link, extra = {}, actor = 'manager') => (await call('/crm/opportunities', 'POST', { description: 'Annual service plan', expectedCloseDate: future(30), estimatedValue: '2500.75', link, ...extra }, actor)).data;
    const win = async (o, actor) => { const r = await call(`/crm/opportunities/${o.id}/win`, 'POST', { version: o.version, reason: 'FIT_VALUE' }, actor); assert.equal(r.status, 201, JSON.stringify(r.data)); return r.data; };
    const handoff = (o, body = {}, actor = 'repA', key) => call('/crm/handoffs', 'POST', { opportunityId: o.id, version: o.version, nextAction: 'Prepare the service quotation', ...body }, actor, key);

    // Customer-linked opportunity, owned by repA and won.
    let oppA = await opp({ customerCode: 'CUST-HAND' }, { ownerId: people.repA.id });
    // Lead-linked opportunity: the lead is not converted yet.
    let lead = (await call('/crm/leads', 'POST', { displayName: 'Handoff Customer', nextAction: 'review requirements', businessNeed: 'Needs a service plan', contact: { newContact: { displayName: 'Pat Contact', jobTitle: 'Buyer', email: 'pat@example.test', phone: '+44 20 7946 0958' } } })).data;
    lead = (await call(`/crm/leads/${lead.id}/qualify`, 'POST', { version: lead.version, identityConfirmed: true })).data;
    let oppB = await opp({ leadId: lead.id }, {}, 'repA');

    // Eligibility: only Won, only with a resolved customer, hidden records stay hidden.
    let check = (await call(`/crm/opportunities/${oppA.id}/handoff`)).data;
    assert.deepEqual(check.blockers, ['Only a Won opportunity can be handed off.']); assert.equal(check.preview, null);
    assert.equal((await handoff(oppA)).status, 409, 'Open opportunity');
    oppA = await win(oppA, 'repA'); oppB = await win(oppB, 'repA');
    check = (await call(`/crm/opportunities/${oppB.id}/handoff`)).data;
    assert.match(check.blockers.join(' '), /not been converted/); assert.equal(check.preview, null);
    assert.equal((await handoff(oppB)).status, 409, 'lead not converted');
    for (const actor of ['admin', 'steward']) assert.equal((await call(`/crm/opportunities/${oppA.id}/handoff`, 'GET', undefined, actor)).status, 403, actor);
    assert.equal((await call(`/crm/opportunities/${oppA.id}/handoff`, 'GET', undefined, 'repB')).status, 404, 'hidden opportunity');
    assert.equal((await handoff(oppA, {}, 'repB')).status, 404);
    assert.equal((await handoff(oppA, {}, 'steward')).status, 403);
    assert.equal((await handoff(oppA, { nextAction: 'x' })).status, 400);
    assert.equal((await handoff(oppA, { version: 99 })).status, 409, 'stale opportunity version');

    // Convert the lead (steward review, manager link); the lead-linked opportunity becomes eligible.
    const reviewCase = (await call(`/crm/duplicates/${lead.id}`, 'GET', undefined, 'steward')).data;
    assert.equal((await call(`/crm/duplicates/${lead.id}/decision`, 'POST', { version: reviewCase.lead.version, digest: reviewCase.digest, decision: 'LINK_EXISTING', customerCode: 'CUST-HAND', rationale: 'Same organisation' }, 'steward')).status, 201);
    const leadNow = (await call(`/crm/leads/${lead.id}`, 'GET', undefined, 'manager')).data;
    assert.equal((await call(`/crm/leads/${lead.id}/convert`, 'POST', { version: leadNow.version, mode: 'LINK_EXISTING', customerCode: 'CUST-HAND' }, 'manager')).status, 201);
    check = (await call(`/crm/opportunities/${oppB.id}/handoff`)).data;
    assert.deepEqual(check.blockers, []);
    assert.deepEqual(check.preview.contacts.map(c => Object.keys(c).sort()), [['displayName', 'id', 'jobTitle']], 'no email, phone or address in the payload');
    assert.equal(check.preview.customer.name, 'Handoff Customer Ltd'); assert.equal(check.preview.source.leadNumber, lead.number); assert.equal(check.preview.opportunity.currency, 'INR');

    // Send: exact retry, simultaneous different requests, frozen payload with source identifiers.
    const key = randomUUID();
    const sent = await Promise.all([handoff(oppB, {}, 'repA', key), handoff(oppB, {}, 'repA', key), handoff(oppB, {}, 'repA')]);
    assert.deepEqual(sent.map(r => r.status).sort(), [201, 201, 409]);
    const h = sent.find(r => r.status === 201).data;
    assert.equal(h.state, 'PENDING'); assert.match(h.number, /^HND-\d+$/); assert.equal(h.receiver, 'Sales (manual handoff)'); assert.equal(h.senderEmail, 'repA@test.example');
    assert.equal(h.payload.source.opportunityId, oppB.id); assert.equal(h.payload.source.customerCode, 'CUST-HAND'); assert.equal(h.payload.nextAction, 'Prepare the service quotation');
    assert.equal(JSON.stringify(h.payload).includes('pat@example.test'), false); assert.equal(JSON.stringify(h.payload).includes('7946'), false);
    assert.equal(await count('erp_crm_handoffs'), 1);
    assert.equal((await handoff(oppB, { nextAction: 'Different next action' })).status, 409, 'a second active handoff is refused');
    assert.equal((await call(`/crm/opportunities/${oppB.id}`)).data.handoff.number, h.number, 'the opportunity shows its handoff reference');
    // The snapshot is frozen: later contact edits do not change it.
    const contact = (await call(`/crm/leads/${lead.id}`, 'GET', undefined, 'manager')).data.contacts[0];
    const contactNow = (await call(`/crm/contacts/${contact.id}`, 'GET', undefined, 'manager')).data;
    assert.equal((await call(`/crm/contacts/${contact.id}`, 'PATCH', { version: contactNow.version, displayName: 'Renamed Contact', active: true }, 'manager')).status, 200);
    assert.equal((await call(`/crm/handoffs/${h.id}`)).data.payload.contacts[0].displayName, 'Pat Contact');
    assert.deepEqual((await call(`/crm/handoffs/${h.id}/history`)).data.map(e => e.action), ['sent']);

    // Scope at both ends.
    assert.equal((await call(`/crm/handoffs/${h.id}`, 'GET', undefined, 'repB')).status, 404);
    assert.equal((await call(`/crm/handoffs/${h.id}/history`, 'GET', undefined, 'repB')).status, 404);
    assert.equal((await call('/crm/handoffs', 'GET', undefined, 'repB')).data.total, 0);
    assert.equal((await call('/crm/handoffs', 'GET', undefined, 'repA')).data.total, 1);
    assert.equal((await call('/crm/handoffs', 'GET', undefined, 'manager2')).data.total, 1);
    for (const actor of ['admin', 'steward']) assert.equal((await call('/crm/handoffs', 'GET', undefined, actor)).status, 403, actor);

    // Reopening an opportunity with an active handoff is refused.
    assert.equal((await call(`/crm/opportunities/${oppB.id}/reopen`, 'POST', { version: oppB.version, reason: 'Customer changed their mind' }, 'manager')).status, 409);

    // Acknowledgement is a separate manager step; senders cannot receive their own handoff.
    assert.equal((await call(`/crm/handoffs/${h.id}/acknowledge`, 'POST', { version: h.version }, 'repA')).status, 403);
    assert.equal((await call(`/crm/handoffs/${h.id}/acknowledge`, 'POST', { version: 99 }, 'manager')).status, 409, 'stale handoff version');
    const own = await win(await opp({ customerCode: 'CUST-HAND' }, { description: 'Manager sent' }), 'manager');
    const ownHandoff = (await handoff(own, {}, 'manager')).data;
    assert.equal((await call(`/crm/handoffs/${ownHandoff.id}/acknowledge`, 'POST', { version: ownHandoff.version }, 'manager')).status, 409, 'sender cannot acknowledge');
    const acked = await call(`/crm/handoffs/${ownHandoff.id}/acknowledge`, 'POST', { version: ownHandoff.version, note: 'Received by Sales' }, 'manager2');
    assert.equal(acked.status, 201); assert.equal(acked.data.state, 'ACKNOWLEDGED'); assert.equal(acked.data.acknowledgedByEmail, 'manager2@test.example'); assert.equal(acked.data.ackNote, 'Received by Sales');
    assert.equal((await call(`/crm/handoffs/${ownHandoff.id}/acknowledge`, 'POST', { version: acked.data.version }, 'manager2')).status, 409, 'cannot acknowledge twice');
    assert.equal((await call(`/crm/handoffs/${ownHandoff.id}/withdraw`, 'POST', { version: acked.data.version, reason: 'Changed my mind' }, 'manager')).status, 409, 'an acknowledged handoff cannot be withdrawn');
    assert.equal((await handoff(own, {}, 'manager')).status, 409, 'no new handoff while one is acknowledged');
    assert.equal((await call(`/crm/opportunities/${own.id}/reopen`, 'POST', { version: own.version, reason: 'Reopen it' }, 'manager')).status, 409);
    assert.deepEqual((await call(`/crm/handoffs/${ownHandoff.id}/history`, 'GET', undefined, 'manager')).data.map(e => e.action), ['acknowledged', 'sent']);

    // Withdrawal: a reason, sender or manager only, and then a fresh handoff or a reopen is allowed.
    const wd = await win(await opp({ customerCode: 'CUST-HAND' }, { description: 'Withdrawn handoff' }, 'manager'), 'manager');
    const pending = (await handoff(wd, {}, 'manager')).data;
    assert.equal((await call(`/crm/handoffs/${pending.id}/withdraw`, 'POST', { version: pending.version, reason: 'x' }, 'manager')).status, 400);
    assert.equal((await call(`/crm/handoffs/${pending.id}/withdraw`, 'POST', { version: pending.version, reason: 'Wrong customer context' }, 'repA')).status, 404, 'unrelated users cannot see it');
    const withdrawn = await call(`/crm/handoffs/${pending.id}/withdraw`, 'POST', { version: pending.version, reason: 'Wrong customer context' }, 'manager');
    assert.equal(withdrawn.status, 201); assert.equal(withdrawn.data.state, 'WITHDRAWN');
    assert.equal((await call(`/crm/handoffs/${pending.id}/acknowledge`, 'POST', { version: withdrawn.data.version }, 'manager2')).status, 409, 'a withdrawn handoff cannot be received');
    assert.equal((await call(`/crm/opportunities/${wd.id}`, 'GET', undefined, 'manager')).data.handoff, null);
    assert.equal((await handoff(wd, { nextAction: 'Corrected context for Sales' }, 'manager')).status, 201, 'a new handoff follows a withdrawal');
    const wd2 = await win(await opp({ customerCode: 'CUST-HAND' }, { description: 'Reopen after withdrawal' }, 'manager'), 'manager');
    const wd2h = (await handoff(wd2, {}, 'manager')).data;
    await call(`/crm/handoffs/${wd2h.id}/withdraw`, 'POST', { version: wd2h.version, reason: 'Sent too early' }, 'manager');
    assert.equal((await call(`/crm/opportunities/${wd2.id}/reopen`, 'POST', { version: wd2.version, reason: 'More work needed' }, 'manager')).status, 201, 'reopen is allowed once the handoff is withdrawn');

    // Revoked permissions apply immediately.
    const revoked = await win(await opp({ customerCode: 'CUST-HAND' }, { description: 'Permission change', ownerId: people.repB.id }, 'manager'), 'repB');
    await pool.query("UPDATE erp_users SET role='reader' WHERE id=$1", [people.repB.id]);
    assert.equal((await handoff(revoked, {}, 'repB')).status, 403);

    // A handoff is not a sale: no customer, ledger, stock or invoice effect.
    assert.deepEqual(await finance(), financeBefore);
    assert.deepEqual((await pool.query('SELECT code,name,created_at FROM erp_customers')).rows, customersBefore);
  } finally {
    if (app) await app.close();
    await pool.end(); process.env.DATABASE_URL = originalUrl;
    await owner.query(`DROP SCHEMA "${schema}" CASCADE`); await owner.end();
  }
});
