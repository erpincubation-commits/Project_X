const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { Pool } = require('pg');
require('../dist/config.js');
const { migrate } = require('../dist/database/migrate.js');
const { digest, encryptSecret } = require('../dist/auth/crypto.js');

// CRM-09 synthetic cases: link and request/approve conversion, separate grants, duplicate-review gate, atomicity and idempotency.
test('crm conversions: separate grants, review gate, one durable association, request/approve path, concurrency and rollback', async () => {
  process.env.MFA_ENCRYPTION_KEY = '6'.repeat(64);
  const originalUrl = process.env.DATABASE_URL, owner = new Pool({ connectionString: originalUrl });
  const schema = `erp_test_${randomUUID().replaceAll('-', '')}`;
  await owner.query(`CREATE SCHEMA "${schema}"`);
  const url = new URL(originalUrl); url.searchParams.set('options', `-c search_path=${schema}`); process.env.DATABASE_URL = url.toString();
  const pool = new Pool({ connectionString: url.toString() }); let app;
  try {
    await migrate(pool);
    const people = {};
    for (const [name, role] of Object.entries({ admin: 'admin', admin2: 'admin', repA: 'sales_representative', repB: 'sales_representative', manager: 'sales_manager', steward: 'customer_data_steward', steward2: 'customer_data_steward' })) {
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
    await pool.query("INSERT INTO erp_customers(code,name) VALUES('CUST-LNK','Linkable Customer Ltd'),('CUST-OTHER','Unrelated Customer')");
    const customersBefore = (await pool.query('SELECT code,name,created_at FROM erp_customers ORDER BY code')).rows;

    let seq = 0;
    const qualifiedLead = async (name, actor = 'repA') => {
      let lead = (await call('/crm/leads', 'POST', { displayName: name, nextAction: 'review requirements', businessNeed: 'Needs a service plan', contact: { newContact: { displayName: `Contact ${++seq}` } } }, actor)).data;
      return (await call(`/crm/leads/${lead.id}/qualify`, 'POST', { version: lead.version, identityConfirmed: true }, actor)).data;
    };
    const review = async (leadId, decision, customerCode, actor = 'steward') => {
      const c = (await call(`/crm/duplicates/${leadId}`, 'GET', undefined, actor)).data;
      const r = await call(`/crm/duplicates/${leadId}/decision`, 'POST', { version: c.lead.version, digest: c.digest, decision, ...(customerCode ? { customerCode } : {}), rationale: 'Reviewed by steward' }, actor);
      assert.equal(r.status, 201, JSON.stringify(r.data)); return r.data;
    };
    const lead = id => call(`/crm/leads/${id}`, 'GET', undefined, 'manager').then(r => r.data);
    const link = (l, body = {}, actor = 'manager', key) => call(`/crm/leads/${l.id}/convert`, 'POST', { version: l.version, mode: 'LINK_EXISTING', customerCode: 'cust-lnk', ...body }, actor, key);

    // L1 is a duplicate of an existing customer; L2 is a genuinely new organisation.
    const l1 = await qualifiedLead('Linkable Customer'), l2 = await qualifiedLead('Brand New Organisation');

    // Scope: conversion context follows lead scope and needs lead access.
    for (const actor of ['admin', 'steward']) assert.equal((await call(`/crm/leads/${l1.id}/conversion`, 'GET', undefined, actor)).status, 403, actor);
    assert.equal((await call(`/crm/leads/${l1.id}/conversion`, 'GET', undefined, 'repB')).status, 404, "another user's lead is hidden");
    assert.equal((await call(`/crm/leads/${l1.id}/convert`, 'POST', { version: 1, mode: 'LINK_EXISTING', customerCode: 'CUST-LNK' }, 'steward')).status, 403);
    assert.equal((await call(`/crm/leads/${l1.id}/convert`, 'POST', { version: 1, mode: 'CREATE_NEW', customerCode: 'bad code!', name: 'X' }, 'manager')).status, 400, 'current customer-code validation');

    // The steward's duplicate review gates conversion.
    let ctx = (await call(`/crm/leads/${l1.id}/conversion`, 'GET', undefined, 'manager')).data;
    assert.match(ctx.blockers.join(' '), /steward must review/); assert.deepEqual(ctx.can, { link: false, create: false, request: false });
    assert.equal((await link(l1)).status, 409, 'no review yet');
    await review(l1.id, 'ESCALATE');
    assert.equal((await link(l1)).status, 409, 'escalated review blocks conversion');
    await review(l1.id, 'LINK_EXISTING', 'CUST-LNK', 'steward2'); // a different steward decides the escalation
    ctx = (await call(`/crm/leads/${l1.id}/conversion`, 'GET', undefined, 'manager')).data;
    assert.deepEqual(ctx.blockers, []); assert.deepEqual(ctx.can, { link: true, create: false, request: false }); assert.deepEqual(ctx.customer, { code: 'CUST-LNK', name: 'Linkable Customer Ltd' });
    const repCtx = (await call(`/crm/leads/${l1.id}/conversion`)).data;
    assert.deepEqual(repCtx.can, { link: false, create: false, request: false }); assert.equal(repCtx.customer, null, 'representatives do not see the customer');

    // Separate grants and path checks.
    assert.equal((await link(l1, {}, 'repA')).status, 403, 'conversion alone does not allow linking customers');
    assert.equal((await call(`/crm/leads/${l1.id}/convert`, 'POST', { version: l1.version, mode: 'CREATE_NEW', customerCode: 'CUST-NEW', name: 'New Co' }, 'manager')).status, 403, 'managers cannot create customers');
    assert.equal((await link(l1, { customerCode: 'CUST-OTHER' })).status, 409, 'must link the customer the review confirmed');
    assert.equal((await link(l1, { version: 99 })).status, 409, 'stale version');
    assert.equal((await call(`/crm/leads/${l1.id}/conversion-request`, 'POST', { version: l1.version, customerCode: 'CUST-NEW', name: 'New Co', rationale: 'Wanted' }, 'repA')).status, 409, 'review chose to link');

    // Link: one durable association, exact retries, and simultaneous attempts.
    const k = randomUUID();
    const racers = await Promise.all([link(l1, {}, 'manager', k), link(l1, {}, 'manager'), link(l1, {}, 'manager', k)]);
    const statuses = racers.map(r => r.status).sort();
    assert.deepEqual(statuses, [201, 201, 409], 'the retry returns the original result; the competing attempt fails safely');
    const converted = racers.find(r => r.status === 201).data;
    assert.equal(converted.status, 'CONVERTED'); assert.equal(converted.customerCode, 'CUST-LNK');
    assert.deepEqual((await link(l1, {}, 'manager', k)).data, converted);
    assert.equal(Number((await pool.query("SELECT count(*) FROM erp_crm_leads WHERE customer_code='CUST-LNK'")).rows[0].count), 1);
    assert.equal((await call(`/crm/leads/${l1.id}/history`, 'GET', undefined, 'manager')).data[0].action, 'converted');
    assert.deepEqual((await pool.query('SELECT code,name,created_at FROM erp_customers ORDER BY code')).rows, customersBefore, 'existing customers are unchanged');
    // Converted is terminal.
    const done = await lead(l1.id);
    assert.equal((await call(`/crm/leads/${l1.id}`, 'PATCH', { version: done.version, displayName: 'Edit', nextAction: 'edit it' }, 'manager')).status, 409);
    assert.equal((await call(`/crm/leads/${l1.id}/disqualify`, 'POST', { version: done.version, reason: 'Not a fit' }, 'manager')).status, 409);
    assert.equal((await call(`/crm/leads/${l1.id}/contacts`, 'POST', { version: done.version, contact: { newContact: { displayName: 'Late contact' } } }, 'manager')).status, 409);
    assert.equal((await call('/crm/opportunities', 'POST', { description: 'Too late', expectedCloseDate: new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10), link: { leadId: l1.id } }, 'manager')).status, 409, 'Converted is not Qualified');
    assert.equal((await call('/crm/leads?status=CONVERTED', 'GET', undefined, 'manager')).data.total, 1);
    assert.equal((await call(`/crm/leads/${l1.id}/conversion`, 'GET', undefined, 'manager')).data.blockers[0], 'Already converted to customer CUST-LNK.');

    // Create path: a user without customer-create authority submits a request; a customers.create holder reviews it.
    await review(l2.id, 'CREATE_NEW');
    const req1Body = { version: l2.version, customerCode: 'cust-new', name: 'Brand New Organisation Ltd', rationale: 'New business customer' };
    assert.equal((await call(`/crm/leads/${l2.id}/conversion-request`, 'POST', { ...req1Body, customerCode: 'bad code!' })).status, 400);
    assert.equal((await call(`/crm/leads/${l2.id}/conversion-request`, 'POST', { ...req1Body, customerCode: 'cust-lnk' })).status, 409, 'code already exists');
    assert.equal((await call(`/crm/leads/${l2.id}/conversion-request`, 'POST', req1Body, 'repB')).status, 404);
    const ctx2 = (await call(`/crm/leads/${l2.id}/conversion`)).data; assert.deepEqual(ctx2.can, { link: false, create: false, request: true });
    const req1 = (await call(`/crm/leads/${l2.id}/conversion-request`, 'POST', req1Body)).data; assert.equal(req1.state, 'PENDING'); assert.equal(req1.customerCode, 'CUST-NEW');
    const req2 = (await call(`/crm/leads/${l2.id}/conversion-request`, 'POST', { ...req1Body, name: 'Brand New Organisation Limited' })).data;
    assert.equal((await pool.query('SELECT state FROM erp_crm_conversion_requests WHERE id=$1', [req1.id])).rows[0].state, 'SUPERSEDED');
    assert.equal((await call(`/crm/conversion-requests/${req1.id}/approve`, 'POST', {}, 'admin')).status, 409, 'a replaced request cannot be approved');
    for (const actor of ['manager', 'repA', 'steward']) assert.equal((await call('/crm/conversion-requests', 'GET', undefined, actor)).status, 403, actor);
    assert.equal((await call(`/crm/conversion-requests/${req2.id}/approve`, 'POST', {}, 'manager')).status, 403, 'approving needs customer-create authority');
    assert.equal((await call('/crm/leads', 'GET', undefined, 'admin')).status, 403, 'reviewers see requests, not the sales pipeline');
    const pending = (await call('/crm/conversion-requests', 'GET', undefined, 'admin')).data;
    assert.deepEqual(pending.items.map(i => i.id), [req2.id]); assert.equal(pending.items[0].leadNumber, l2.number); assert.equal(pending.items[0].stale, false);

    // A lead that changed after the request makes it stale; the requester resubmits.
    const l2Now = (await call(`/crm/leads/${l2.id}`)).data;
    assert.equal((await call(`/crm/leads/${l2.id}`, 'PATCH', { version: l2Now.version, displayName: l2Now.displayName, nextAction: 'prepare onboarding', businessNeed: l2Now.businessNeed })).status, 200);
    assert.equal((await call('/crm/conversion-requests', 'GET', undefined, 'admin')).data.items[0].stale, true);
    assert.equal((await call(`/crm/conversion-requests/${req2.id}/approve`, 'POST', {}, 'admin')).status, 409, 'stale request');
    const l2Fresh = (await call(`/crm/leads/${l2.id}`)).data;
    const req3 = (await call(`/crm/leads/${l2.id}/conversion-request`, 'POST', { ...req1Body, version: l2Fresh.version })).data;

    // Atomic approval: simultaneous reviewers produce one customer and one association; an exact retry returns the original result.
    const approveKey = randomUUID();
    const approvals = await Promise.all([call(`/crm/conversion-requests/${req3.id}/approve`, 'POST', { note: 'Looks right' }, 'admin', approveKey), call(`/crm/conversion-requests/${req3.id}/approve`, 'POST', {}, 'admin2')]);
    assert.deepEqual(approvals.map(r => r.status).sort(), [201, 409]);
    const approved = approvals.find(r => r.status === 201).data; assert.equal(approved.state, 'APPROVED');
    if (approved.decidedByEmail === 'admin@test.example') assert.deepEqual((await call(`/crm/conversion-requests/${req3.id}/approve`, 'POST', { note: 'Looks right' }, 'admin', approveKey)).data, approved);
    const created = (await pool.query("SELECT code,name FROM erp_customers WHERE code='CUST-NEW'")).rows;
    assert.deepEqual(created, [{ code: 'CUST-NEW', name: 'Brand New Organisation Ltd' }]);
    const l2Done = await lead(l2.id); assert.equal(l2Done.status, 'CONVERTED'); assert.equal(l2Done.customerCode, 'CUST-NEW');
    const h = (await call(`/crm/leads/${l2.id}/history`, 'GET', undefined, 'manager')).data[0];
    assert.equal(h.action, 'converted'); assert.equal(h.snapshot.context.requestedBy, people.repA.id); assert.equal(h.snapshot.context.mode, 'CREATE_NEW');
    assert.equal(Number((await pool.query("SELECT count(*) FROM erp_audit_events WHERE entity_type='customer' AND entity_id='CUST-NEW' AND action='create'")).rows[0].count), 1);
    assert.equal((await pool.query("SELECT conversion_mode FROM erp_crm_leads WHERE id=$1", [l2.id])).rows[0].conversion_mode, 'CREATE_NEW');

    // Rejection leaves the lead Qualified with a reason on record.
    const l3 = await qualifiedLead('Rejected Organisation'); await review(l3.id, 'CREATE_NEW');
    const rej = (await call(`/crm/leads/${l3.id}/conversion-request`, 'POST', { version: l3.version, customerCode: 'CUST-REJ', name: 'Rejected Org Ltd', rationale: 'New customer' })).data;
    assert.equal((await call(`/crm/conversion-requests/${rej.id}/reject`, 'POST', { reason: 'x' }, 'admin')).status, 400);
    assert.equal((await call(`/crm/conversion-requests/${rej.id}/reject`, 'POST', { reason: 'Existing customer under another name' }, 'admin')).data.state, 'REJECTED');
    assert.equal((await lead(l3.id)).status, 'QUALIFIED'); assert.equal((await call(`/crm/conversion-requests/${rej.id}/approve`, 'POST', {}, 'admin')).status, 409);

    // Rollback: a customer with the requested code appears before approval. Nothing is half-applied.
    const l4 = await qualifiedLead('Race Organisation'); await review(l4.id, 'CREATE_NEW');
    const raceReq = (await call(`/crm/leads/${l4.id}/conversion-request`, 'POST', { version: l4.version, customerCode: 'CUST-RACE', name: 'Race Org Ltd', rationale: 'New customer' })).data;
    await pool.query("INSERT INTO erp_customers(code,name) VALUES('CUST-RACE','Somebody else')");
    assert.equal((await call(`/crm/conversion-requests/${raceReq.id}/approve`, 'POST', {}, 'admin')).status, 409);
    assert.equal((await lead(l4.id)).status, 'QUALIFIED'); assert.equal((await pool.query('SELECT state FROM erp_crm_conversion_requests WHERE id=$1', [raceReq.id])).rows[0].state, 'PENDING');
    assert.equal((await pool.query("SELECT name FROM erp_customers WHERE code='CUST-RACE'")).rows[0].name, 'Somebody else', 'the existing customer is never overwritten');

    // Permission changes apply at once; a new matching customer forces a fresh duplicate review.
    const l5 = await qualifiedLead('Demotion Organisation'); await review(l5.id, 'CREATE_NEW');
    const demoReq = (await call(`/crm/leads/${l5.id}/conversion-request`, 'POST', { version: l5.version, customerCode: 'CUST-DEMO', name: 'Demotion Org Ltd', rationale: 'New customer' })).data;
    await pool.query("UPDATE erp_users SET role='reader' WHERE id=$1", [people.admin2.id]);
    assert.equal((await call(`/crm/conversion-requests/${demoReq.id}/approve`, 'POST', {}, 'admin2')).status, 403);
    await pool.query("INSERT INTO erp_customers(code,name) VALUES('CUST-SAME','Demotion Organisation Trading')");
    assert.equal((await call(`/crm/conversion-requests/${demoReq.id}/approve`, 'POST', {}, 'admin')).status, 409, 'review is out of date after a matching customer appears');
    assert.equal((await call(`/crm/leads/${l5.id}/conversion-request`, 'POST', { version: l5.version, customerCode: 'CUST-DEMO2', name: 'Demotion Org Two', rationale: 'Again' })).status, 409);

    // Nothing in conversion touched the ledger, stock or invoices.
    assert.deepEqual(await finance(), financeBefore);
    assert.deepEqual((await pool.query("SELECT code FROM erp_customers ORDER BY code")).rows.map(r => r.code), ['CUST-LNK', 'CUST-NEW', 'CUST-OTHER', 'CUST-RACE', 'CUST-SAME']);
  } finally {
    if (app) await app.close();
    await pool.end(); process.env.DATABASE_URL = originalUrl;
    await owner.query(`DROP SCHEMA "${schema}" CASCADE`); await owner.end();
  }
});
