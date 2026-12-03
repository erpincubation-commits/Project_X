const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { mkdtempSync, readFileSync, writeFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { Pool } = require('pg');
require('../dist/config.js');
const { migrate } = require('../dist/database/migrate.js');
const { digest, encryptSecret } = require('../dist/auth/crypto.js');

// CRM-13 synthetic cases: verified matching, protected extracts, restriction that no ordinary path bypasses,
// hold-aware minimisation with retained history, denied access, and replay of decisions onto a pre-decision copy.
test('crm privacy: discovery, extract, enforced restriction, holds, minimisation and replay', async () => {
  process.env.MFA_ENCRYPTION_KEY = '8'.repeat(64);
  const originalUrl = process.env.DATABASE_URL, owner = new Pool({ connectionString: originalUrl });
  const schema = `erp_test_${randomUUID().replaceAll('-', '')}`;
  await owner.query(`CREATE SCHEMA "${schema}"`);
  const url = new URL(originalUrl); url.searchParams.set('options', `-c search_path=${schema}`); process.env.DATABASE_URL = url.toString();
  const pool = new Pool({ connectionString: url.toString() }); let app; const folder = mkdtempSync(path.join(tmpdir(), 'erp-privacy-'));
  try {
    await migrate(pool);
    const people = {};
    for (const [name, role] of Object.entries({ admin: 'admin', auditor: 'auditor', repA: 'sales_representative', repB: 'sales_representative', manager: 'sales_manager', steward: 'customer_data_steward' })) {
      const id = randomUUID(), token = randomBytes(32).toString('hex');
      await pool.query('INSERT INTO erp_users(id,email,password_hash,role,mfa_secret) VALUES($1,$2,$3,$4,$5)', [id, `${name}@test.example`, 'test-fixture-not-a-password-hash', role, encryptSecret('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', id)]);
      await pool.query("INSERT INTO erp_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '8 hours')", [digest(token), id]); people[name] = { id, token };
    }
    app = await require('../dist/bootstrap.js').createApplication(); await app.listen(0, '127.0.0.1'); const base = await app.getUrl();
    async function call(route, method = 'GET', body, actor = 'repA', key = randomUUID()) {
      const response = await fetch(base + '/api/v1' + route, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${people[actor].token}`, ...(key ? { 'Idempotency-Key': key } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
      return { status: response.status, data: await response.json() };
    }
    const ok = async (...args) => { const r = await call(...args); assert.ok(r.status < 300, `${args[0]} ${r.status} ${JSON.stringify(r.data)}`); return r.data; };
    const refused = async (...args) => { const r = await call(...args); assert.equal(r.status, 409, `${args[0]} ${r.status} ${JSON.stringify(r.data)}`); assert.match(r.data.message, /privacy/i); };
    const one = async (sql, values) => (await pool.query(sql, values)).rows[0];
    const finance = async () => JSON.stringify([(await pool.query('SELECT count(*) FROM erp_journals')).rows, (await pool.query('SELECT * FROM erp_customers ORDER BY code')).rows]);
    await pool.query("INSERT INTO erp_customers(code,name) VALUES('CUST-PRIV','Retained Customer')");
    const financeBefore = await finance();

    // Synthetic subject: a lead with the subject's contact and an unrelated second person, an opportunity and an activity.
    let lead = await ok('/crm/leads', 'POST', { displayName: 'Subject Prospect', nextAction: 'call the subject', businessNeed: 'private need detail', contact: { newContact: { displayName: 'Dana Subject', email: 'dana@subject.test', phone: '+91 90000 11111', addresses: [{ line1: '1 Private Lane', city: 'Pune', countryCode: 'IN' }] } } });
    const dana = lead.contacts[0].id;
    lead = await ok(`/crm/leads/${lead.id}/contacts`, 'POST', { version: lead.version, contact: { newContact: { displayName: 'Olive Other', email: 'olive@other.test' } } });
    const olive = lead.contacts.find(c => c.id !== dana).id;
    lead = await ok(`/crm/leads/${lead.id}/qualify`, 'POST', { version: lead.version, identityConfirmed: true });
    const opp = await ok('/crm/opportunities', 'POST', { description: 'subject service plan', expectedCloseDate: '2027-03-01', link: { leadId: lead.id } });
    const activity = await ok('/crm/activities', 'POST', { type: 'NOTE', subject: 'subject note', notes: 'private remark', dueDate: '2027-02-01', link: { leadId: lead.id } });

    // Discovery and cases are administrator-only; CRM roles and auditors are denied.
    const search = { term: 'dana@subject.test', verificationRef: 'TICKET-1' };
    for (const actor of ['repA', 'manager', 'steward', 'auditor']) assert.equal((await call('/operations/privacy/crm-matches', 'POST', search, actor)).status, 403, actor);
    const matches = await ok('/operations/privacy/crm-matches', 'POST', search, 'admin');
    assert.deepEqual(matches.items.map(m => [m.subjectType, m.subjectId, m.matchedOn]), [['crm_contact', dana, 'Email']]);
    assert.equal((await ok('/operations/privacy/crm-matches', 'POST', { term: '+91 (90000) 11111', verificationRef: 'TICKET-1' }, 'admin')).items[0].matchedOn, 'Phone');
    // A disputed name match lists both kinds and changes nothing.
    assert.deepEqual((await ok('/operations/privacy/crm-matches', 'POST', { term: 'subject', verificationRef: 'TICKET-1' }, 'admin')).items.map(m => m.subjectType), ['crm_contact', 'crm_lead']);
    const retained = JSON.stringify([(await pool.query('SELECT payload,response FROM erp_operations WHERE actor_id=$1', [people.admin.id])).rows, (await pool.query("SELECT changes FROM erp_audit_events WHERE entity_type='privacy'")).rows]);
    assert.ok(!retained.includes('dana@subject.test') && !retained.includes('Dana Subject'));
    assert.equal((await call('/crm/contacts', 'GET', undefined, 'admin')).status, 403, 'privacy authority is not CRM access');

    const open = (subjectType, subjectId, kind) => ok('/operations/privacy', 'POST', { subjectType, subjectId, kind, receivedOn: '2026-11-30', verificationRef: 'TICKET-1' }, 'admin');
    assert.equal((await call('/operations/privacy', 'POST', { subjectType: 'crm_contact', subjectId: randomUUID(), kind: 'ACCESS', receivedOn: '2026-11-30', verificationRef: 'TICKET-1' }, 'admin')).status, 404);
    const act = (record, action) => call(`/operations/privacy/${record.id}/action`, 'POST', { version: record.version, action, resolutionRef: 'DECISION-1' }, 'admin');
    const done = async (record, action) => { const r = await act(record, action); assert.equal(r.status, 201, `${action} ${JSON.stringify(r.data)}`); return r.data; };

    // Access extracts: scoped to the subject, without other people's contact records, and only for access cases.
    const access = await open('crm_contact', dana, 'ACCESS');
    const extract = await ok(`/operations/privacy/${access.id}/export`, 'POST', {}, 'admin');
    assert.equal(extract.record.email, 'dana@subject.test'); assert.equal(extract.crm.addresses[0].line1, '1 Private Lane');
    assert.deepEqual([extract.crm.leads.length, extract.crm.opportunities.length, extract.crm.activities.length], [1, 1, 1]);
    assert.ok(!JSON.stringify(extract).includes('olive@other.test'));
    const leadAccess = await open('crm_lead', lead.id, 'ACCESS');
    const leadExtract = await ok(`/operations/privacy/${leadAccess.id}/export`, 'POST', {}, 'admin');
    assert.equal(leadExtract.crm.contactReferences.length, 2); assert.ok(!/Olive Other|dana@subject\.test/.test(JSON.stringify(leadExtract)));
    for (const actor of ['manager', 'steward']) assert.equal((await call(`/operations/privacy/${access.id}/export`, 'POST', {}, actor)).status, 403, actor);
    let restriction = await open('crm_contact', dana, 'RESTRICTION');
    assert.equal((await call(`/operations/privacy/${restriction.id}/export`, 'POST', {}, 'admin')).status, 404);

    // A pre-decision copy of the CRM rows stands in for a restored backup.
    const snapshot = await one('SELECT * FROM erp_crm_contacts WHERE id=$1', [dana]);

    // Pending import staging is discarded when a restriction is applied.
    const staged = await ok('/crm/imports/preview', 'POST', { kind: 'LEAD', fileText: 'leadName,nextAction,contactName,ownerEmail\nPending Sample,call back,Pe Sample,repA@test.example' }, 'steward');
    restriction = await done(restriction, 'RESTRICT');
    assert.deepEqual(await one('SELECT state,staged FROM erp_crm_import_batches WHERE id=$1', [staged.id]), { state: 'EXPIRED', staged: {} });

    // Details and history are hidden from ordinary users.
    const hidden = await ok(`/crm/contacts/${dana}`, 'GET', undefined, 'manager');
    assert.deepEqual([hidden.privacyRestricted, hidden.active, hidden.email, hidden.phone, hidden.addresses], [true, false, '', '', []]);
    assert.ok((await ok(`/crm/contacts/${dana}/history`, 'GET', undefined, 'manager')).every(entry => entry.snapshot === null));
    assert.ok((await ok(`/crm/leads/${lead.id}/history`, 'GET', undefined, 'manager')).every(entry => entry.snapshot === null));

    // Ordinary edits, links, imports, duplicate matching and conversion cannot bypass it.
    await refused(`/crm/contacts/${dana}`, 'PATCH', { version: hidden.version, displayName: 'Dana Subject', email: 'new@subject.test', active: true }, 'manager');
    assert.equal((await call(`/crm/contacts/${dana}/links`, 'POST', { version: hidden.version, party: { customerCode: 'CUST-PRIV' } }, 'steward')).status, 409);
    assert.equal((await call(`/crm/leads/${lead.id}/contacts/remove`, 'POST', { version: lead.version, contactId: dana }, 'manager')).status, 409);
    // The database refuses it too, whatever the service checks first.
    await assert.rejects(pool.query('DELETE FROM erp_crm_lead_contacts WHERE lead_id=$1 AND contact_id=$2', [lead.id, dana]), { code: 'ERP01' });
    assert.equal((await call('/crm/leads', 'POST', { displayName: 'Reuse attempt', nextAction: 'call back', contact: { contactId: dana } }, 'manager')).status, 409);
    const blockedImport = await ok('/crm/imports/preview', 'POST', { kind: 'LEAD', fileText: 'leadName,nextAction,contactName,email,ownerEmail\nAgain Sample,call back,Dana Again,dana@subject.test,repA@test.example' }, 'steward');
    assert.equal(blockedImport.id, null); assert.match(blockedImport.errors[0].message, /privacy officer/);
    const duplicate = await ok(`/crm/duplicates/${lead.id}`, 'GET', undefined, 'steward');
    assert.ok(!JSON.stringify(duplicate).includes('dana@subject.test'));
    const decision = { version: duplicate.lead.version, digest: duplicate.digest, decision: 'CREATE_NEW', rationale: 'No match' };
    await ok(`/crm/duplicates/${lead.id}/decision`, 'POST', decision, 'steward');
    const context = await ok(`/crm/leads/${lead.id}/conversion`, 'GET', undefined, 'manager');
    assert.ok(context.blockers.some(b => /privacy/i.test(b)));
    await assert.rejects(pool.query("UPDATE erp_crm_leads SET status='CONVERTED',customer_code='CUST-PRIV',converted_at=now(),converted_by=$2,conversion_mode='LINK_EXISTING' WHERE id=$1", [lead.id, people.manager.id]), { code: 'ERP01' });

    // Lead restriction blocks lead, opportunity and activity changes, but open work can still be cancelled.
    let leadRestriction = await open('crm_lead', lead.id, 'RESTRICTION');
    leadRestriction = await done(leadRestriction, 'RESTRICT');
    const restrictedLead = await ok(`/crm/leads/${lead.id}`, 'GET', undefined, 'manager');
    assert.deepEqual([restrictedLead.privacyRestricted, restrictedLead.businessNeed, restrictedLead.nextAction], [true, '', 'Restricted']);
    await refused(`/crm/leads/${lead.id}`, 'PATCH', { version: restrictedLead.version, displayName: 'Changed', nextAction: 'call back', businessNeed: 'changed' }, 'manager');
    await refused(`/crm/leads/${lead.id}/transfer`, 'POST', { version: restrictedLead.version, ownerId: people.repB.id, reason: 'cover' }, 'manager');
    await refused(`/crm/opportunities/${opp.id}/win`, 'POST', { version: opp.version, reason: 'FIT_VALUE' }, 'manager');
    await refused('/crm/opportunities', 'POST', { description: 'another one', expectedCloseDate: '2027-03-01', link: { leadId: lead.id } }, 'manager');
    await refused(`/crm/activities/${activity.id}/complete`, 'POST', { version: activity.version }, 'manager');
    await ok(`/crm/activities/${activity.id}/cancel`, 'POST', { version: activity.version, reason: 'restricted' }, 'manager');
    assert.equal((await call(`/crm/duplicates/${lead.id}`, 'GET', undefined, 'steward')).status, 409);
    assert.ok(!(await ok('/crm/duplicates', 'GET', undefined, 'steward')).items.some(item => item.id === lead.id));

    // A legal hold blocks release and minimisation.
    let erasure = await open('crm_contact', dana, 'ERASURE');
    erasure = await done(erasure, 'HOLD');
    for (const [record, action] of [[erasure, 'MINIMISE'], [restriction, 'RELEASE_RESTRICTION']]) {
      const current = (await ok('/operations/privacy', 'GET', undefined, 'admin')).items.find(c => c.id === record.id);
      assert.equal((await act(current, action)).status, 409, action);
    }
    erasure = await done(erasure, 'RELEASE_HOLD');

    // Release leaves the contact inactive.
    const releasable = (await ok('/operations/privacy', 'GET', undefined, 'admin')).items.find(c => c.id === leadRestriction.id);
    assert.equal(releasable.status, 'COMPLETED');
    const leadRelease = await open('crm_lead', lead.id, 'RESTRICTION');
    await done(leadRelease, 'RELEASE_RESTRICTION');
    assert.equal((await ok(`/crm/leads/${lead.id}`, 'GET', undefined, 'manager')).businessNeed, 'private need detail');

    // Minimisation removes current personal details, keeps history and business records, and cannot be released.
    erasure = await done(erasure, 'MINIMISE');
    assert.equal(erasure.status, 'APPLIED_WITH_RETENTION');
    const minimised = await one('SELECT * FROM erp_crm_contacts WHERE id=$1', [dana]);
    assert.deepEqual([minimised.email, minimised.phone, minimised.job_title, minimised.privacy_restricted, minimised.active], ['', '', '', true, false]);
    assert.match(minimised.display_name, /^Removed contact /);
    assert.equal((await one('SELECT count(*) FROM erp_crm_addresses WHERE contact_id=$1', [dana])).count, '0');
    assert.ok((await one("SELECT count(*) FROM erp_record_history WHERE entity_id=$1 AND snapshot::text LIKE '%dana@subject.test%'", [dana])).count > '0', 'history is retained');
    assert.equal((await one('SELECT email FROM erp_crm_contacts WHERE id=$1', [olive])).email, 'olive@other.test');
    const again = await open('crm_contact', dana, 'RESTRICTION');
    assert.equal((await act(again, 'RELEASE_RESTRICTION')).status, 409);

    let leadErasure = await open('crm_lead', lead.id, 'ERASURE');
    leadErasure = await done(leadErasure, 'MINIMISE');
    const gone = await one('SELECT * FROM erp_crm_leads WHERE id=$1', [lead.id]);
    assert.match(gone.display_name, /^Removed lead /); assert.deepEqual([gone.next_action, gone.business_need], ['Removed', 'Removed']);
    assert.equal((await one('SELECT description FROM erp_crm_opportunities WHERE id=$1', [opp.id])).description, 'Removed');
    assert.deepEqual(await one('SELECT subject,notes,close_note FROM erp_crm_activities WHERE id=$1', [activity.id]), { subject: 'Removed', notes: '', close_note: 'Removed' });
    assert.equal(await finance(), financeBefore);

    // Replay: export the register, put the contact back to its pre-decision values as a restored backup would, and re-apply.
    const root = path.resolve(__dirname, '../../..');
    const tool = (...args) => spawnSync(process.execPath, ['tools/privacy-register.mjs', ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, DATABASE_URL: url.toString() }, windowsHide: true });
    const file = path.join(folder, 'register.json');
    let run = tool('export', file); assert.equal(run.status, 0, run.stderr);
    assert.ok(!/dana@subject\.test|Dana Subject|private need/.test(readFileSync(file, 'utf8')), 'register holds no record content');
    assert.equal(tool('export', file).status, 1, 'never overwrites');
    const restore = await pool.connect();
    try {
      await restore.query('BEGIN'); await restore.query("SELECT set_config('erp.privacy_action','on',true)");
      await restore.query('UPDATE erp_crm_contacts SET display_name=$2,email=$3,phone=$4,active=true,privacy_restricted=false,privacy_minimised_at=NULL WHERE id=$1', [dana, snapshot.display_name, snapshot.email, snapshot.phone]);
      await restore.query("DELETE FROM erp_privacy_cases WHERE subject_type='crm_contact'");
      await restore.query('COMMIT');
    } finally { restore.release(); }
    run = tool('replay', file); assert.equal(run.status, 0, run.stderr);
    assert.deepEqual([JSON.parse(run.stdout).dryRun, JSON.parse(run.stdout).minimised], [true, 1]);
    assert.equal((await one('SELECT email FROM erp_crm_contacts WHERE id=$1', [dana])).email, 'dana@subject.test', 'dry run changes nothing');
    run = tool('replay', file, '--apply'); assert.equal(run.status, 0, run.stderr);
    assert.ok(JSON.parse(run.stdout).casesRestored >= 3);
    assert.deepEqual(await one('SELECT email,privacy_restricted FROM erp_crm_contacts WHERE id=$1', [dana]), { email: '', privacy_restricted: true });
    run = tool('replay', file, '--apply'); assert.deepEqual([JSON.parse(run.stdout).minimised, JSON.parse(run.stdout).casesRestored], [0, 0], 'idempotent');
    const damaged = path.join(folder, 'damaged.json'); writeFileSync(damaged, readFileSync(file, 'utf8').replace('"minimised": true', '"minimised": false'));
    run = tool('replay', damaged, '--apply'); assert.equal(run.status, 1); assert.match(run.stderr, /damaged/);
  } finally {
    rmSync(folder, { recursive: true, force: true });
    if (app) await app.close();
    process.env.DATABASE_URL = originalUrl; await pool.end(); await owner.query(`DROP SCHEMA "${schema}" CASCADE`); await owner.end();
  }
});
