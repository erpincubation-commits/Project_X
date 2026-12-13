const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { Pool } = require('pg');
require('../dist/config.js');
const { migrate } = require('../dist/database/migrate.js');
const { digest, encryptSecret } = require('../dist/auth/crypto.js');

// CRM-06 synthetic review cases: explainable matching, steward-only scope, escalation, stale reviews, concurrency, no merge.
test('crm duplicates: explainable candidates, steward-only decisions, stale and concurrent reviews, no merge', async () => {
  process.env.MFA_ENCRYPTION_KEY = '6'.repeat(64);
  const originalUrl = process.env.DATABASE_URL, owner = new Pool({ connectionString: originalUrl });
  const schema = `erp_test_${randomUUID().replaceAll('-', '')}`;
  await owner.query(`CREATE SCHEMA "${schema}"`);
  const url = new URL(originalUrl); url.searchParams.set('options', `-c search_path=${schema}`); process.env.DATABASE_URL = url.toString();
  const pool = new Pool({ connectionString: url.toString() }); let app;
  try {
    await migrate(pool);
    const people = {};
    for (const [name, role] of Object.entries({ admin: 'admin', repA: 'sales_representative', manager: 'sales_manager', steward: 'customer_data_steward', steward2: 'customer_data_steward' })) {
      const id = randomUUID(), token = randomBytes(32).toString('hex');
      await pool.query('INSERT INTO erp_users(id,email,password_hash,role,mfa_secret) VALUES($1,$2,$3,$4,$5)', [id, `${name}@test.example`, 'test-fixture-not-a-password-hash', role, encryptSecret('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', id)]);
      await pool.query("INSERT INTO erp_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '8 hours')", [digest(token), id]); people[name] = { id, token };
    }
    app = await require('../dist/bootstrap.js').createApplication(); await app.listen(0, '127.0.0.1'); const base = await app.getUrl();
    async function call(path, method = 'GET', body, actor = 'repA', key = randomUUID()) {
      const response = await fetch(base + '/api/v1' + path, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${people[actor].token}`, ...(key ? { 'Idempotency-Key': key } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
      return { status: response.status, data: await response.json() };
    }
    const customers = async () => (await pool.query('SELECT code,name,created_at FROM erp_customers ORDER BY code')).rows;
    const newLead = async (displayName, contact) => (await call('/crm/leads', 'POST', { displayName, nextAction: 'review requirements', contact: { newContact: contact } }, 'repA')).data;
    for (const [code, name] of [['CUST-DUP1', 'Acme Widgets Ltd'], ['CUST-DUP2', 'Acme Widgets Trading'], ['CUST-ZETA', 'Zeta Corp']]) await pool.query('INSERT INTO erp_customers(code,name) VALUES($1,$2)', [code, name]);

    // The same contact details are linked to two different customer organisations.
    const shared = (await call('/crm/contacts', 'POST', { displayName: 'Pat Shared', email: 'shared@example.test', phone: '+44 20 7946 0958', party: { customerCode: 'CUST-DUP1' } }, 'steward')).data;
    assert.equal((await call(`/crm/contacts/${shared.id}/links`, 'POST', { version: shared.version, party: { customerCode: 'CUST-DUP2' } }, 'steward')).status, 201);

    const lead = await newLead('ACME Widgets', { displayName: 'Sam Example', email: 'SHARED@example.test', phone: '+44 (20) 7946-0958' });
    const dupPath = `/crm/duplicates/${lead.id}`;

    // Scope: only stewards review; representatives, managers and administrators are denied.
    for (const actor of ['repA', 'manager', 'admin']) { assert.equal((await call('/crm/duplicates', 'GET', undefined, actor)).status, 403, actor); assert.equal((await call(dupPath, 'GET', undefined, actor)).status, 403, actor); }
    assert.equal((await call(dupPath + '/decision', 'POST', { version: 1, digest: 'a'.repeat(64), decision: 'CREATE_NEW', rationale: 'No match' }, 'repA')).status, 403);

    // Explainable, deterministic candidates. Same email at two organisations: both are listed; unrelated customers are not.
    const queue = (await call('/crm/duplicates', 'GET', undefined, 'steward')).data;
    assert.ok(queue.items.some(item => item.id === lead.id && item.reviewState === 'NOT_REVIEWED'));
    let review = (await call(dupPath, 'GET', undefined, 'steward')).data;
    assert.deepEqual(review.candidates.map(c => [c.customerCode, c.reasons]), [
      ['CUST-DUP1', ['NAME_EXACT', 'EMAIL_SHARED', 'PHONE_SHARED']],
      ['CUST-DUP2', ['EMAIL_SHARED', 'PHONE_SHARED', 'NAME_SIMILAR']]]);
    assert.equal(review.truncated, false); assert.equal(review.review, null); assert.match(review.digest, /^[a-f0-9]{64}$/);
    assert.deepEqual((await call(dupPath, 'GET', undefined, 'steward')).data.digest, review.digest, 'digest is deterministic');

    // Decision validation.
    const decide = (body, actor = 'steward', key) => call(dupPath + '/decision', 'POST', { version: review.lead.version, digest: review.digest, ...body }, actor, key);
    assert.equal((await decide({ decision: 'LINK_EXISTING', rationale: 'Same organisation' })).status, 400, 'link needs a customer');
    assert.equal((await decide({ decision: 'CREATE_NEW', customerCode: 'CUST-DUP1', rationale: 'Conflicting input' })).status, 400);
    assert.equal((await decide({ decision: 'LINK_EXISTING', customerCode: 'CUST-ZETA', rationale: 'Not a listed candidate' })).status, 409);
    assert.equal((await decide({ decision: 'CREATE_NEW', digest: 'b'.repeat(64), rationale: 'Stale view' })).status, 409);

    // Escalation: the escalating steward cannot also decide; another steward can.
    assert.equal((await decide({ decision: 'ESCALATE', rationale: 'Two organisations share this contact' })).status, 201);
    assert.equal((await call('/crm/duplicates', 'GET', undefined, 'steward')).data.items.find(i => i.id === lead.id).reviewState, 'ESCALATED');
    assert.equal((await decide({ decision: 'ESCALATE', rationale: 'Escalating again' }, 'steward2')).status, 409);
    assert.equal((await decide({ decision: 'LINK_EXISTING', customerCode: 'CUST-DUP1', rationale: 'Own escalation' })).status, 409);
    const linkKey = randomUUID();
    const linked = await decide({ decision: 'LINK_EXISTING', customerCode: 'CUST-DUP1', rationale: 'Exact name and contact match' }, 'steward2', linkKey);
    assert.equal(linked.status, 201); assert.equal(linked.data.review.decision, 'LINK_EXISTING'); assert.equal(linked.data.review.customerCode, 'CUST-DUP1'); assert.equal(linked.data.review.current, true);
    assert.deepEqual((await decide({ decision: 'LINK_EXISTING', customerCode: 'CUST-DUP1', rationale: 'Exact name and contact match' }, 'steward2', linkKey)).data, linked.data, 'exact retry returns the same result');
    assert.equal((await decide({ decision: 'CREATE_NEW', rationale: 'Second opinion' }, 'steward')).status, 409, 'a current review blocks another');
    assert.equal((await call('/crm/duplicates', 'GET', undefined, 'steward')).data.items.some(i => i.id === lead.id), false);

    // Changed lead details make the earlier review stale.
    const current = (await call(`/crm/leads/${lead.id}`)).data;
    assert.equal((await call(`/crm/leads/${lead.id}`, 'PATCH', { version: current.version, displayName: 'Completely Different Name', nextAction: 'review requirements' })).status, 200);
    assert.equal((await call('/crm/duplicates', 'GET', undefined, 'steward')).data.items.find(i => i.id === lead.id).reviewState, 'STALE');
    const afterRename = (await call(dupPath, 'GET', undefined, 'steward')).data;
    assert.equal(afterRename.review.current, false); assert.deepEqual(afterRename.candidates.map(c => c.customerCode), ['CUST-DUP1', 'CUST-DUP2'], 'shared contact details still match');

    // A customer created after the review was loaded forces a fresh review; simultaneous reviewers: exactly one wins.
    const beta = await newLead('Beta Gadgets', { displayName: 'Robin Example' });
    const betaPath = `/crm/duplicates/${beta.id}`, before = (await call(betaPath, 'GET', undefined, 'steward')).data;
    assert.deepEqual(before.candidates, []);
    await pool.query("INSERT INTO erp_customers(code,name) VALUES('CUST-BETA','Beta Gadgets Ltd')");
    const staleBody = { version: before.lead.version, digest: before.digest, decision: 'CREATE_NEW', rationale: 'No match when I looked' };
    assert.equal((await call(betaPath + '/decision', 'POST', staleBody, 'steward')).status, 409, 'new matching customer forces a fresh review');
    const fresh = (await call(betaPath, 'GET', undefined, 'steward')).data;
    assert.deepEqual(fresh.candidates.map(c => [c.customerCode, c.reasons]), [['CUST-BETA', ['NAME_EXACT']]]);
    const freshBody = { version: fresh.lead.version, digest: fresh.digest, decision: 'CREATE_NEW', rationale: 'Different organisation, confirmed' };
    const racers = await Promise.all(['steward', 'steward2'].map(actor => call(betaPath + '/decision', 'POST', freshBody, actor)));
    assert.deepEqual(racers.map(r => r.status).sort(), [201, 409]);
    assert.equal(Number((await pool.query('SELECT count(*) FROM erp_crm_duplicate_reviews WHERE lead_id=$1', [beta.id])).rows[0].count), 1);

    // Results are bounded and flagged when truncated.
    for (let i = 1; i <= 12; i++) await pool.query('INSERT INTO erp_customers(code,name) VALUES($1,$2)', [`OMEGA-${String(i).padStart(2, '0')}`, `Omega Works Branch ${i}`]);
    const omega = await newLead('Omega Works', { displayName: 'Casey Example' });
    const omegaCase = (await call(`/crm/duplicates/${omega.id}`, 'GET', undefined, 'steward')).data;
    assert.equal(omegaCase.candidates.length, 10); assert.equal(omegaCase.truncated, true);

    // Disqualified leads are not reviewable. Unknown ids look like missing records.
    const dq = await newLead('Gamma Prospect', { displayName: 'Dana Example' });
    await call(`/crm/leads/${dq.id}/disqualify`, 'POST', { version: dq.version, reason: 'Not a fit' }, 'repA');
    const dqCase = (await call(`/crm/duplicates/${dq.id}`, 'GET', undefined, 'steward')).data;
    assert.equal((await call(`/crm/duplicates/${dq.id}/decision`, 'POST', { version: dqCase.lead.version, digest: dqCase.digest, decision: 'CREATE_NEW', rationale: 'Not reviewable' }, 'steward')).status, 409);
    assert.equal((await call(`/crm/duplicates/${randomUUID()}`, 'GET', undefined, 'steward')).status, 404);

    // Nothing merged, renamed or deleted; decisions are append-only and audited.
    const rows = await customers();
    assert.equal(rows.length, 3 + 1 + 12); assert.equal(rows.find(r => r.code === 'CUST-DUP1').name, 'Acme Widgets Ltd');
    assert.equal(Number((await pool.query("SELECT count(*) FROM erp_audit_events WHERE action='crm_lead.duplicate_reviewed'")).rows[0].count), 3);
    await assert.rejects(pool.query("UPDATE erp_crm_duplicate_reviews SET rationale='tampered'"), /cannot be changed/);
  } finally {
    if (app) await app.close();
    await pool.end(); process.env.DATABASE_URL = originalUrl;
    await owner.query(`DROP SCHEMA "${schema}" CASCADE`); await owner.end();
  }
});
