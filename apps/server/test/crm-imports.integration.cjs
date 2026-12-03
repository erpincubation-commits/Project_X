const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { Pool } = require('pg');
require('../dist/config.js');
const { migrate } = require('../dist/database/migrate.js');
const { digest, encryptSecret } = require('../dist/auth/crypto.js');
const { readCsv } = require('../dist/crm/crm-import-csv.js');

// CRM-12 synthetic batches: format and row validation, candidates, bound commit, rollback, repeat/concurrency, access and staging disposal.
test('crm imports: reviewed all-or-nothing CSV import with protected staging', async () => {
  assert.deepEqual(readCsv('﻿a,b\r\n"x, ""y""",2\r\n\r\n'), { records: [['a', 'b'], ['x, "y"', '2']] });
  assert.ok(readCsv('a\n"open').error); assert.ok(readCsv('a\nx"y').error); assert.ok(readCsv('a\n"x"y').error);

  process.env.MFA_ENCRYPTION_KEY = '7'.repeat(64);
  const originalUrl = process.env.DATABASE_URL, owner = new Pool({ connectionString: originalUrl });
  const schema = `erp_test_${randomUUID().replaceAll('-', '')}`;
  await owner.query(`CREATE SCHEMA "${schema}"`);
  const url = new URL(originalUrl); url.searchParams.set('options', `-c search_path=${schema}`); process.env.DATABASE_URL = url.toString();
  const pool = new Pool({ connectionString: url.toString() }); let app;
  try {
    await migrate(pool);
    const people = {};
    for (const [name, role] of Object.entries({ admin: 'admin', repA: 'sales_representative', repB: 'sales_representative', manager: 'sales_manager', steward: 'customer_data_steward', steward2: 'customer_data_steward' })) {
      const id = randomUUID(), token = randomBytes(32).toString('hex');
      await pool.query('INSERT INTO erp_users(id,email,password_hash,role,mfa_secret) VALUES($1,$2,$3,$4,$5)', [id, `${name}@test.example`, 'test-fixture-not-a-password-hash', role, encryptSecret('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', id)]);
      await pool.query("INSERT INTO erp_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '8 hours')", [digest(token), id]); people[name] = { id, token };
    }
    app = await require('../dist/bootstrap.js').createApplication(); await app.listen(0, '127.0.0.1'); const base = await app.getUrl();
    async function call(route, method = 'GET', body, actor = 'steward', key = randomUUID()) {
      const response = await fetch(base + '/api/v1/crm/imports' + route, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${people[actor].token}`, ...(key ? { 'Idempotency-Key': key } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
      return { status: response.status, data: await response.json() };
    }
    const preview = (fileText, extra = {}, actor = 'steward', key) => call('/preview', 'POST', { kind: 'LEAD', fileText, ...extra }, actor, key);
    const commit = (p, extra = {}, actor = 'steward', key) => call(`/${p.id}/commit`, 'POST', { digest: p.digest, reviewed: true, ...extra }, actor, key);
    const count = async table => Number((await pool.query(`SELECT count(*) FROM ${table}`)).rows[0].count);
    const records = async () => [await count('erp_crm_leads'), await count('erp_crm_contacts'), await count('erp_crm_contact_parties')];
    const finance = async () => [await count('erp_journals'), await count('erp_stock_entries'), await count('erp_trade_invoices')];
    const financeBefore = await finance();
    await pool.query("INSERT INTO erp_customers(code,name) VALUES('CUST-IMP','Northwind Sample Ltd')");
    const customersBefore = (await pool.query('SELECT * FROM erp_customers ORDER BY code')).rows;
    const supplier = (code, restricted, active) => pool.query('INSERT INTO erp_suppliers(id,code,name,active,privacy_restricted,created_by,updated_by) VALUES($1,$2,$2,$3,$4,$5,$5)', [randomUUID(), code, active, restricted, people.admin.id]);
    await supplier('SUP-OK', false, true); await supplier('SUP-RESTRICTED', true, false);

    // Access: only stewards, on every route.
    for (const actor of ['admin', 'repA', 'manager']) {
      assert.equal((await preview('contactName\nX', {}, actor)).status, 403, actor);
      assert.equal((await call('', 'GET', undefined, actor)).status, 403, actor);
      assert.equal((await call('/owners', 'GET', undefined, actor)).status, 403, actor);
    }
    assert.deepEqual((await call('/owners')).data.map(o => o.email), ['manager@test.example', 'repA@test.example', 'repB@test.example']);

    // File-level problems never create staging and never echo content.
    const header = 'leadName,nextAction,contactName,email,phone,ownerEmail,source';
    for (const [text, expected] of [
      ['secretperson@example.test,call,Secret Person', /first line must name the columns/],
      ['leadName,nextAction\nA,call them', /Missing required columns: contactName/],
      ['leadName,leadName,nextAction,contactName\nA,A,call,B', /more than once/],
      [header, /no data rows/],
      [header + '\n' + Array.from({ length: 101 }, (_, i) => `Lead ${i},call back,Person ${i},,,repA@test.example,`).join('\n'), /more than 100/],
      [header + '\n"unclosed', /not closed/]
    ]) {
      const r = await preview(text); assert.equal(r.status, 201, JSON.stringify(r.data)); assert.equal(r.data.id, null); assert.match(r.data.errors[0].message, expected);
      assert.ok(!JSON.stringify(r.data).includes('secretperson'));
    }
    assert.equal((await preview('x'.repeat(65537))).status, 400);
    assert.equal((await preview('é'.repeat(40000))).status, 400, 'byte limit');
    assert.equal((await call('/preview', 'POST', { kind: 'LEAD', fileText: 'a', extra: true })).status, 400);

    // Row-level validation: nothing is staged when any row is wrong.
    const bad = (await preview([header,
      'A,x,P One,not-an-email,,repA@test.example,',
      'Prospect Two,call back,P Two,,abc,admin@test.example,PIGEON',
      'Prospect Three,call back,P Three,,,,',
      'Prospect Four,call back,P Four,four@example.test,,repA@test.example,referral',
      'prospect four ltd,call again,Other,four@example.test,,repB@test.example,'
    ].join('\n'))).data;
    assert.equal(bad.id, null);
    const found = bad.errors.map(e => `${e.row}:${e.field}`);
    for (const expected of ['1:nextAction', '1:email', '2:phone', '2:source', '2:ownerEmail', '3:ownerEmail', '5:row']) assert.ok(found.includes(expected), `${expected} in ${found}`);
    assert.ok(!JSON.stringify(bad.errors).includes('not-an-email'));
    const short = (await preview(header + '\nShort,row')).data;
    assert.deepEqual([short.id, short.errors.map(e => `${e.row}:${e.field}`)], [null, ['1:row']]);
    assert.deepEqual(await records(), [0, 0, 0]); assert.equal(await count('erp_crm_import_batches'), 0);

    // Valid lead file with candidates. Matching an email or name never links anything.
    const existing = randomUUID();
    await pool.query("INSERT INTO erp_crm_contacts(id,display_name,email,created_by,updated_by) VALUES($1,'Existing Person','shared@example.test',$2,$2)", [existing, people.steward.id]);
    await pool.query("INSERT INTO erp_crm_contact_parties(id,contact_id,customer_code,linked_by) VALUES($1,$2,'CUST-IMP',$3)", [randomUUID(), existing, people.steward.id]);
    const start = await records();
    const second = '"Contoso, Sample",call back,Bo Sample,bo@example.test,,repB@test.example,';
    const firstRow = 'Northwind Sample,send overview,Ada Sample,SHARED@example.test,+91 98765 43210,,referral';
    const file = [header, firstRow, second].join('\r\n');
    const key = randomUUID(), defaults = { defaultOwnerId: people.repA.id, defaultSource: 'OTHER' };
    const first = (await preview(file, defaults, 'steward', key)).data;
    assert.deepEqual(first.errors, []); assert.ok(first.id); assert.match(first.digest, /^[a-f0-9]{64}$/);
    assert.deepEqual(first.rows.map(r => [r.leadName, r.ownerEmail, r.source]), [['Northwind Sample', 'repA@test.example', 'REFERRAL'], ['Contoso, Sample', 'repB@test.example', 'OTHER']]);
    assert.deepEqual(first.warnings.map(w => [w.row, w.code, w.customers.map(c => c.code)]), [[1, 'CUSTOMER_NAME', ['CUST-IMP']], [1, 'CONTACT_EMAIL', ['CUST-IMP']]]);
    const replay = (await preview(file, defaults, 'steward', key)).data;
    assert.deepEqual([replay.id, replay.digest], [first.id, first.digest]);
    assert.equal((await preview(file, { defaultOwnerId: people.repB.id }, 'steward', key)).status, 409, 'changed input under the same key');
    assert.deepEqual(await records(), start, 'preview creates nothing');
    // Retry table and audit hold no file content.
    const retained = JSON.stringify([(await pool.query('SELECT payload,response FROM erp_operations')).rows, (await pool.query('SELECT changes FROM erp_audit_events')).rows]);
    for (const secret of ['Ada Sample', 'bo@example.test', 'Northwind Sample']) assert.ok(!retained.includes(secret), secret);

    // Bound approval.
    assert.equal((await call(`/${first.id}/commit`, 'POST', { digest: first.digest })).status, 400, 'confirmation required');
    assert.equal((await commit({ id: first.id, digest: 'a'.repeat(64) }, { acknowledgeCandidates: true })).status, 409);
    assert.equal((await commit(first)).status, 409, 'candidates need acknowledgement');
    assert.equal((await commit(first, { acknowledgeCandidates: true }, 'steward2')).status, 404, 'another steward cannot commit it');
    assert.equal((await call(`/${first.id}/discard`, 'POST', {}, 'steward2')).status, 404);
    assert.equal((await call('', 'GET', undefined, 'steward2')).data.total, 0);

    // A reference that changes after preview blocks the whole batch.
    await pool.query('UPDATE erp_users SET active=false WHERE id=$1', [people.repB.id]);
    assert.equal((await commit(first, { acknowledgeCandidates: true })).status, 409);
    assert.deepEqual(await records(), start);
    await pool.query('UPDATE erp_users SET active=true WHERE id=$1', [people.repB.id]);

    // A failure on a later row rolls back earlier rows.
    await pool.query("ALTER TABLE erp_crm_leads ADD CONSTRAINT test_fail CHECK(display_name<>'Contoso, Sample') NOT VALID");
    assert.equal((await commit(first, { acknowledgeCandidates: true })).status, 500);
    assert.deepEqual(await records(), start);
    await pool.query('ALTER TABLE erp_crm_leads DROP CONSTRAINT test_fail');

    // Concurrent commits create the rows once.
    const commitKey = randomUUID();
    const [a, b] = await Promise.all([commit(first, { acknowledgeCandidates: true }, 'steward', commitKey), commit(first, { acknowledgeCandidates: true })]);
    assert.deepEqual([a.status, b.status], [201, 201], JSON.stringify([a.data, b.data])); assert.deepEqual(a.data, b.data);
    assert.equal(a.data.count, 2); assert.ok(a.data.records.every(r => /^LEAD-\d+$/.test(r.number)));
    assert.deepEqual((await commit(first, { acknowledgeCandidates: true }, 'steward', commitKey)).data, a.data);
    assert.deepEqual(await records(), [start[0] + 2, start[1] + 2, start[2]]);
    const leads = (await pool.query('SELECT l.display_name,l.status,l.customer_code,u.email FROM erp_crm_leads l JOIN erp_users u ON u.id=l.owner_id ORDER BY l.display_name')).rows;
    assert.deepEqual(leads.map(l => [l.display_name, l.status, l.customer_code, l.email]), [['Contoso, Sample', 'NEW', null, 'repB@test.example'], ['Northwind Sample', 'NEW', null, 'repA@test.example']]);
    assert.equal((await pool.query("SELECT count(*) FROM erp_record_history WHERE action='imported' AND snapshot->'context'->>'importBatchId'=$1", [first.id])).rows[0].count, '4');
    const batch = (await pool.query('SELECT state,staged FROM erp_crm_import_batches WHERE id=$1', [first.id])).rows[0];
    assert.deepEqual([batch.state, batch.staged], ['COMMITTED', {}]);
    const owned = await fetch(base + '/api/v1/crm/leads', { headers: { Authorization: `Bearer ${people.repA.token}` } });
    assert.deepEqual((await owned.json()).items.map(l => l.displayName), ['Northwind Sample'], 'owner scope applies to imported leads');

    // The same content cannot be imported again, in any order; an overlapping file is blocked row by row without identifiers.
    const reordered = (await preview([header, second, firstRow].join('\n'), defaults, 'steward2')).data;
    assert.equal(reordered.id, null); assert.equal(reordered.errors[0].row, 0); assert.match(reordered.errors[0].message, /already been imported/);
    const overlap = (await preview([header, 'NORTHWIND SAMPLE LTD,again,Someone Else,shared@example.test,,repA@test.example,'].join('\n'))).data;
    assert.deepEqual(overlap.errors.map(e => [e.row, e.field]), [[1, 'leadName']]); assert.ok(!/LEAD-\d/.test(JSON.stringify(overlap.errors)));

    // Two previews of the same new content: only one can commit.
    const twin = header + '\nTwin Sample,call back,Tw Sample,tw@example.test,,repA@test.example,';
    const one = (await preview(twin)).data, two = (await preview(twin, {}, 'steward2')).data;
    const twins = await Promise.all([commit(one), commit(two, {}, 'steward2')]);
    assert.deepEqual(twins.map(r => r.status).sort(), [201, 409]);
    assert.equal((await pool.query("SELECT count(*) FROM erp_crm_leads WHERE display_name='Twin Sample'")).rows[0].count, '1');

    // Contact import: restricted and missing references look the same; exact existing contacts are blocked.
    const contactHeader = 'contactName,email,customerCode,supplierCode';
    const contacts = fileText => call('/preview', 'POST', { kind: 'CONTACT', fileText });
    const refs = (await contacts([contactHeader, 'R One,,,SUP-RESTRICTED', 'R Two,,,SUP-MISSING', 'R Three,,CUST-NONE,', 'R Four,,CUST-IMP,SUP-OK', 'R Five,,,', 'Existing Person,shared@example.test,cust-imp,'].join('\n'))).data;
    assert.deepEqual(refs.errors.map(e => e.row), [1, 2, 3, 4, 5, 6]);
    assert.equal(refs.errors[0].message, refs.errors[1].message); assert.match(refs.errors[5].message, /already exists/);
    const buyers = (await contacts([contactHeader, 'New Buyer,buyer@example.test,cust-imp,', 'New Vendor,shared@example.test,,sup-ok'].join('\n'))).data;
    assert.deepEqual(buyers.rows.map(r => r.party), ['Customer CUST-IMP', 'Supplier SUP-OK']);
    const beforeContacts = await records();
    const imported = await commit(buyers, { acknowledgeCandidates: true }); assert.equal(imported.status, 201, JSON.stringify(imported.data));
    assert.deepEqual(await records(), [beforeContacts[0], beforeContacts[1] + 2, beforeContacts[2] + 2]);

    // The largest accepted file fits through the request limit.
    const large = [header, ...Array.from({ length: 100 }, (_, i) => `Bulk Sample ${i},call back,Person ${i},p${i}@example.test,,repA@test.example,`)].join('\n');
    const bulk = (await preview(large)).data; assert.deepEqual(bulk.errors, []); assert.equal(bulk.count, 100);
    assert.equal((await commit(bulk, { acknowledgeCandidates: true })).data.count, 100);

    // Role change applies immediately.
    const pending = (await preview(header + '\nRole Sample,call back,Ro Sample,,,repA@test.example,')).data;
    await pool.query("UPDATE erp_users SET role='reader' WHERE id=$1", [people.steward.id]);
    assert.equal((await commit(pending)).status, 403);
    await pool.query("UPDATE erp_users SET role='customer_data_steward' WHERE id=$1", [people.steward.id]);

    // Discard and expiry clear staged personal data; cleanup removes uncommitted batches only.
    const discardKey = randomUUID();
    assert.equal((await call(`/${pending.id}/discard`, 'POST', {}, 'steward', discardKey)).data.state, 'DISCARDED');
    assert.equal((await call(`/${pending.id}/discard`, 'POST', {}, 'steward', discardKey)).data.state, 'DISCARDED');
    assert.equal((await commit(pending)).status, 409);
    const stale = (await preview(header + '\nStale Sample,call back,St Sample,,,repA@test.example,')).data;
    await pool.query("UPDATE erp_crm_import_batches SET expires_at=now()-interval '1 second' WHERE id=$1", [stale.id]);
    assert.equal((await commit(stale)).status, 409);
    assert.deepEqual((await pool.query('SELECT state,staged FROM erp_crm_import_batches WHERE id=$1', [stale.id])).rows[0], { state: 'EXPIRED', staged: {} });
    assert.equal((await pool.query("SELECT count(*) FROM erp_crm_import_batches WHERE state<>'PREVIEWED' AND staged<>'{}'::jsonb")).rows[0].count, '0');
    const committed = Number((await pool.query("SELECT count(*) FROM erp_crm_import_batches WHERE state='COMMITTED'")).rows[0].count);
    await pool.query("UPDATE erp_crm_import_batches SET expires_at=now()-interval '1 second' WHERE state<>'COMMITTED'");
    const cleanup = spawnSync(process.execPath, ['tools/maintenance.mjs', '--apply'], { cwd: path.resolve(__dirname, '../../..'), encoding: 'utf8', env: { ...process.env, DATABASE_URL: url.toString() }, windowsHide: true });
    assert.equal(cleanup.status, 0, cleanup.stderr);
    assert.equal(await count('erp_crm_import_batches'), committed);

    assert.deepEqual((await pool.query('SELECT * FROM erp_customers ORDER BY code')).rows, customersBefore);
    assert.deepEqual(await finance(), financeBefore);
  } finally {
    if (app) await app.close();
    process.env.DATABASE_URL = originalUrl; await pool.end(); await owner.query(`DROP SCHEMA "${schema}" CASCADE`); await owner.end();
  }
});
