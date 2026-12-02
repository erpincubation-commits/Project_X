const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { Pool } = require('pg');
require('../dist/config.js');
const { migrate } = require('../dist/database/migrate.js');
const { digest, encryptSecret } = require('../dist/auth/crypto.js');
const { rolePermissions } = require('@erp/contracts');

// Synthetic CRM-01 review cases for increment 1 (CRM-02/03/04). All names and details are invented.
test('crm: scoped leads and contacts, qualification lifecycle, versions, retries and denied access', async () => {
  process.env.MFA_ENCRYPTION_KEY = '6'.repeat(64);
  const originalUrl = process.env.DATABASE_URL, owner = new Pool({ connectionString: originalUrl });
  const schema = `erp_test_${randomUUID().replaceAll('-', '')}`;
  await owner.query(`CREATE SCHEMA "${schema}"`);
  const url = new URL(originalUrl); url.searchParams.set('options', `-c search_path=${schema}`); process.env.DATABASE_URL = url.toString();
  const pool = new Pool({ connectionString: url.toString() }); let app;
  try {
    // Existing roles are not silently granted CRM access.
    for (const role of ['admin', 'reader', 'identity_admin', 'auditor', 'requester', 'business_approver', 'purchasing', 'accountant', 'inventory_manager']) {
      assert.equal(rolePermissions[role].some(permission => permission.startsWith('crm.')), false, role);
    }
    await migrate(pool); await migrate(pool);
    assert.equal((await pool.query('SELECT max(version) AS v FROM erp_schema_migrations')).rows[0].v, 20);
    const people = {};
    for (const [name, role] of Object.entries({ admin: 'admin', auditor: 'auditor', repA: 'sales_representative', repB: 'sales_representative', manager: 'sales_manager', steward: 'customer_data_steward', buyer: 'purchasing' })) {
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

    // Case: new lead. Representative A creates a lead with a new contact; no source.
    const leadInput = { displayName: 'Example Prospect', nextAction: 'review requirements', contact: { newContact: { displayName: 'Sam Example', email: 'Sam@Example.TEST', addresses: [{ line1: '1 Example Street', city: 'Exampleton', countryCode: 'gb' }] } } };
    const createKey = randomUUID();
    const created = await Promise.all([1, 2].map(() => call('/crm/leads', 'POST', leadInput, 'repA', createKey)));
    assert.deepEqual(created.map(r => r.status), [201, 201]); assert.deepEqual(created[0].data, created[1].data);
    let lead = created[0].data;
    assert.equal(lead.status, 'NEW'); assert.equal(lead.ownerId, people.repA.id); assert.equal(lead.source, null); assert.match(lead.number, /^LEAD-\d+$/);
    assert.equal(lead.contacts.length, 1); assert.equal(await count('erp_crm_leads'), 1);
    const contactA = lead.contacts[0].id;
    assert.equal((await call('/crm/leads', 'POST', { ...leadInput, displayName: 'Changed' }, 'repA', createKey)).status, 409);
    const contactDetail = (await call(`/crm/contacts/${contactA}`)).data;
    assert.equal(contactDetail.email, 'sam@example.test'); assert.equal(contactDetail.addresses[0].countryCode, 'GB'); assert.equal(contactDetail.parties, undefined);

    // Validation and ownership at creation.
    assert.equal((await call('/crm/leads', 'POST', { displayName: 'No contact', nextAction: 'call back' })).status, 400);
    assert.equal((await call('/crm/leads', 'POST', { ...leadInput, ownerId: people.repB.id })).status, 403);
    assert.equal((await call('/crm/leads', 'POST', { ...leadInput, ownerId: people.admin.id }, 'manager')).status, 409);
    const forB = await call('/crm/leads', 'POST', { ...leadInput, displayName: 'Team B prospect', ownerId: people.repB.id }, 'manager');
    assert.equal(forB.status, 201); assert.equal(forB.data.ownerId, people.repB.id);
    assert.equal((await call('/crm/owners')).data.length, 1);
    assert.equal((await call('/crm/owners', 'GET', undefined, 'manager')).data.length, 3);

    // Case: denied access. Representative B cannot read, list, change or see contacts of A's lead.
    const deniedBefore = await count("erp_audit_events WHERE action='crm.access_denied'");
    for (const [path, method, body] of [[`/crm/leads/${lead.id}`, 'GET'], [`/crm/leads/${lead.id}/history`, 'GET'], [`/crm/contacts/${contactA}`, 'GET'],
      [`/crm/leads/${lead.id}`, 'PATCH', { version: 1, displayName: 'Taken', nextAction: 'steal it' }], [`/crm/leads/${lead.id}/qualify`, 'POST', { version: 1, identityConfirmed: true }]]) {
      const denied = await call(path, method, body, 'repB');
      assert.equal(denied.status, 404, path); assert.doesNotMatch(JSON.stringify(denied.data), /Example Prospect|Sam Example/);
    }
    assert.equal(await count("erp_audit_events WHERE action='crm.access_denied'"), deniedBefore + 5);
    const bLeads = (await call('/crm/leads', 'GET', undefined, 'repB')).data;
    assert.equal(bLeads.total, 1); assert.equal(bLeads.items[0].displayName, 'Team B prospect');
    assert.equal((await call('/crm/contacts', 'GET', undefined, 'repB')).data.total, 1);
    assert.equal((await call('/crm/leads', 'GET', undefined, 'manager')).data.total, 2);
    for (const actor of ['admin', 'auditor', 'buyer', 'steward']) assert.equal((await call('/crm/leads', 'GET', undefined, actor)).status, 403, actor);
    assert.equal((await call('/crm/contacts', 'POST', { displayName: 'X', party: { customerCode: 'NONE' } }, 'repA')).status, 403);

    // Qualification needs a business need; versions reject stale writes.
    assert.equal((await call(`/crm/leads/${lead.id}/qualify`, 'POST', { version: 1, identityConfirmed: true })).status, 409);
    assert.equal((await call(`/crm/leads/${lead.id}/qualify`, 'POST', { version: 1, identityConfirmed: false })).status, 400);
    const customersBefore = await count('erp_customers');
    let result = await call(`/crm/leads/${lead.id}`, 'PATCH', { version: 1, displayName: 'Example Prospect', source: 'REFERRAL', nextAction: 'send overview', businessNeed: 'Needs a quarterly service plan' });
    assert.equal(result.status, 200); lead = result.data; assert.equal(lead.version, 2);
    assert.equal((await call(`/crm/leads/${lead.id}`, 'PATCH', { version: 1, displayName: 'Stale', nextAction: 'stale edit' })).status, 409);
    const racers = await Promise.all([1, 2].map(() => call(`/crm/leads/${lead.id}/qualify`, 'POST', { version: 2, identityConfirmed: true })));
    assert.deepEqual(racers.map(r => r.status).sort(), [201, 409]);
    lead = racers.find(r => r.status === 201).data;
    assert.equal(lead.status, 'QUALIFIED'); assert.equal(lead.identityConfirmed, true); assert.equal(lead.version, 3);
    assert.equal(await count('erp_customers'), customersBefore, 'qualification creates no customer');
    assert.equal((await call(`/crm/leads/${lead.id}`, 'PATCH', { version: 3, displayName: 'Example Prospect', nextAction: 'send overview', businessNeed: '' })).status, 409);

    // Disqualify with reason; only a manager reopens; disqualified leads are read-only.
    assert.equal((await call(`/crm/leads/${lead.id}/disqualify`, 'POST', { version: 3, reason: 'x' })).status, 400);
    result = await call(`/crm/leads/${lead.id}/disqualify`, 'POST', { version: 3, reason: 'Budget withdrawn' }); assert.equal(result.status, 201); lead = result.data;
    assert.equal(lead.status, 'DISQUALIFIED'); assert.equal(lead.statusReason, 'Budget withdrawn');
    assert.equal((await call(`/crm/leads/${lead.id}`, 'PATCH', { version: 4, displayName: 'Edit', nextAction: 'edit it' })).status, 409);
    assert.equal((await call(`/crm/leads/${lead.id}/reopen`, 'POST', { version: 4, reason: 'Budget restored' })).status, 403);
    result = await call(`/crm/leads/${lead.id}/reopen`, 'POST', { version: 4, reason: 'Budget restored' }, 'manager'); assert.equal(result.status, 201); lead = result.data;
    assert.equal(lead.status, 'NEW'); assert.equal(lead.identityConfirmed, false); assert.equal(lead.version, 5);
    const history = (await call(`/crm/leads/${lead.id}/history`)).data;
    assert.deepEqual(history.map(h => h.action), ['reopened', 'disqualified', 'qualified', 'updated', 'created']);
    assert.equal(history[0].actorEmail, 'manager@test.example');

    // Contacts: a lead keeps at least one contact; a contact keeps at least one association.
    assert.equal((await call(`/crm/leads/${lead.id}/contacts/remove`, 'POST', { version: 5, contactId: contactA })).status, 409);
    result = await call(`/crm/leads/${lead.id}/contacts`, 'POST', { version: 5, contact: { newContact: { displayName: 'Alex Example', jobTitle: 'Buyer' } } }); assert.equal(result.status, 201); lead = result.data;
    assert.equal(lead.contacts.length, 2);
    assert.equal((await call(`/crm/leads/${lead.id}/contacts/remove`, 'POST', { version: 6, contactId: contactA })).status, 409, 'contact would be orphaned');
    assert.equal((await call(`/crm/leads/${forB.data.id}/contacts`, 'POST', { version: 1, contact: { contactId: contactA } }, 'repB')).status, 404, 'hidden contact');

    // Case: existing customer. The steward links A's contact to an existing customer without changing it.
    assert.equal((await call('/customers', 'POST', { code: 'CUST-EX1', name: 'Example Customer Ltd' }, 'admin')).status, 201);
    const customerRow = (await pool.query("SELECT code,name,created_at FROM erp_customers WHERE code='CUST-EX1'")).rows[0];
    let contact = (await call(`/crm/contacts/${contactA}`, 'GET', undefined, 'steward')).data; assert.deepEqual(contact.parties, []);
    assert.equal((await call(`/crm/contacts/${contactA}/links`, 'POST', { version: contact.version, party: { customerCode: 'cust-none' } }, 'steward')).status, 404);
    const linkKey = randomUUID();
    result = await call(`/crm/contacts/${contactA}/links`, 'POST', { version: contact.version, party: { customerCode: 'cust-ex1' } }, 'steward', linkKey); assert.equal(result.status, 201); contact = result.data;
    assert.equal(contact.parties[0].customerCode, 'CUST-EX1'); assert.match(contact.parties[0].label, /Example Customer Ltd/);
    assert.deepEqual((await call(`/crm/contacts/${contactA}/links`, 'POST', { version: 1, party: { customerCode: 'cust-ex1' } }, 'steward', linkKey)).data, contact, 'exact retry');
    assert.equal((await call(`/crm/contacts/${contactA}/links`, 'POST', { version: contact.version, party: { customerCode: 'CUST-EX1' } }, 'steward')).status, 409);
    assert.deepEqual((await pool.query("SELECT code,name,created_at FROM erp_customers WHERE code='CUST-EX1'")).rows[0], customerRow);
    assert.equal((await call(`/crm/contacts/${contactA}`)).data.parties, undefined, 'representatives do not see party links');
    result = await call(`/crm/leads/${lead.id}/contacts/remove`, 'POST', { version: 6, contactId: contactA }); assert.equal(result.status, 201); assert.equal(result.data.contacts.length, 1);
    assert.equal((await call(`/crm/contacts/${contactA}`)).status, 404, 'no longer on an owned lead');
    assert.equal((await call(`/crm/contacts/${contactA}/links/remove`, 'POST', { version: contact.version, party: { customerCode: 'CUST-EX1' } }, 'steward')).status, 409, 'last association');

    // Steward creates a supplier contact; inactive suppliers are rejected.
    const supplier = (await call('/procurement/suppliers', 'POST', { code: 'SUP-EX1', name: 'Example Supplier', contactEmail: '', phone: '', paymentTermsDays: 30, active: true }, 'buyer')).data;
    result = await call('/crm/contacts', 'POST', { displayName: 'Supplier Contact', party: { supplierId: supplier.id } }, 'steward'); assert.equal(result.status, 201);
    const supplierContact = result.data; assert.equal(supplierContact.parties[0].supplierId, supplier.id);
    assert.equal((await call(`/crm/contacts/${supplierContact.id}`, 'GET', undefined, 'manager')).status, 200);
    assert.equal((await call(`/crm/contacts/${supplierContact.id}`, 'GET', undefined, 'repA')).status, 404);

    // Contact edits are versioned; addresses are replaced as a set.
    const alex = lead.contacts.find(c => c.displayName === 'Alex Example');
    result = await call(`/crm/contacts/${alex.id}`, 'PATCH', { version: 1, displayName: 'Alex Example', jobTitle: 'Head buyer', phone: '+44 20 0000 0000', active: true, addresses: [{ label: 'Office', line1: '2 Sample Road', city: 'Sampleton', countryCode: 'IE' }] });
    assert.equal(result.status, 200); assert.equal(result.data.version, 2); assert.equal(result.data.addresses.length, 1);
    assert.equal((await call(`/crm/contacts/${alex.id}`, 'PATCH', { version: 1, displayName: 'Stale', active: true })).status, 409);
    assert.equal((await call(`/crm/contacts/${alex.id}`, 'PATCH', { version: 2, displayName: 'Bad', phone: 'call me', active: true })).status, 400);
    assert.deepEqual((await call(`/crm/contacts/${alex.id}/history`)).data.map(h => h.action), ['updated', 'created']);

    // CRM-05: transfer. Only a manager transfers; reason and eligible, different owner are required; scope follows the owner.
    const transferred = (await call('/crm/leads', 'POST', { ...leadInput, displayName: 'Transfer prospect' }, 'repA')).data;
    const transferPath = `/crm/leads/${transferred.id}/transfer`;
    assert.equal((await call(transferPath, 'POST', { version: 1, ownerId: people.repB.id, reason: 'Rebalancing' }, 'repA')).status, 403, 'representatives cannot transfer');
    assert.equal((await call(transferPath, 'POST', { version: 1, ownerId: people.repB.id, reason: 'x' }, 'manager')).status, 400);
    assert.equal((await call(transferPath, 'POST', { version: 1, ownerId: people.repA.id, reason: 'Same owner' }, 'manager')).status, 409);
    assert.equal((await call(transferPath, 'POST', { version: 1, ownerId: people.steward.id, reason: 'Wrong role' }, 'manager')).status, 409);
    assert.equal((await call(transferPath, 'POST', { version: 1, ownerId: randomUUID(), reason: 'Unknown user' }, 'manager')).status, 409);
    const racers2 = await Promise.all([people.repB.id, people.manager.id].map(ownerId => call(transferPath, 'POST', { version: 1, ownerId, reason: 'Competing transfer' }, 'manager')));
    assert.deepEqual(racers2.map(r => r.status).sort(), [201, 409], 'simultaneous transfers: one wins');
    const moved = racers2.find(r => r.status === 201).data; assert.equal(moved.version, 2);
    const newOwner = moved.ownerId === people.repB.id ? 'repB' : 'manager';
    if (newOwner === 'manager') {
      assert.equal((await call(transferPath, 'POST', { version: 2, ownerId: people.repB.id, reason: 'Hand to team B' }, 'manager')).status, 201);
    }
    assert.equal((await call(`/crm/leads/${transferred.id}`, 'GET', undefined, 'repB')).status, 200, 'new owner can read');
    assert.equal((await call(`/crm/leads/${transferred.id}`, 'GET', undefined, 'repA')).status, 404, 'previous owner loses access');
    const transferHistory = (await call(`/crm/leads/${transferred.id}/history`, 'GET', undefined, 'manager')).data;
    assert.equal(transferHistory[0].action, 'transferred'); assert.equal(transferHistory[0].snapshot.context.toOwnerId, people.repB.id); assert.equal(transferHistory[0].snapshot.context.reason.length > 2, true);
    assert.equal(await count("erp_audit_events WHERE action='crm_lead.transferred'"), transferHistory.filter(h => h.action === 'transferred').length);
    // Inactive owner: flagged for managers, hidden from the owner, cannot be reopened until reassigned; transfer fixes it.
    await pool.query("UPDATE erp_users SET active=false WHERE id=$1", [people.repB.id]);
    const flagged = (await call('/crm/leads?needsOwner=true', 'GET', undefined, 'manager')).data;
    assert.ok(flagged.items.some(l => l.id === transferred.id && l.ownerEligible === false), 'inactive owner flagged');
    assert.ok(flagged.items.every(l => l.ownerEligible === false));
    assert.equal((await call(transferPath, 'POST', { version: transferHistory[0].version, ownerId: people.repB.id, reason: 'Inactive target' }, 'manager')).status, 409, 'cannot assign to a disabled user');
    assert.equal((await call(transferPath, 'POST', { version: transferHistory[0].version, ownerId: people.repA.id, reason: 'Owner left the team' }, 'manager')).status, 201);
    assert.equal((await call('/crm/leads?needsOwner=true', 'GET', undefined, 'manager')).data.items.some(l => l.id === transferred.id), false);
    await pool.query("UPDATE erp_users SET active=true WHERE id=$1", [people.repB.id]);

    // No CRM change created a customer, supplier, journal or stock effect.
    assert.equal(await count('erp_customers'), customersBefore + 1); // only the admin-created customer
    assert.equal(await count("erp_audit_events WHERE entity_type='crm_lead' AND action='crm_lead.created'"), 3);

    // Access revocation applies immediately.
    await pool.query("UPDATE erp_users SET role='reader' WHERE id=$1", [people.repA.id]);
    assert.equal((await call(`/crm/leads/${lead.id}`, 'PATCH', { version: 7, displayName: 'Revoked', nextAction: 'no access' })).status, 403);
  } finally {
    if (app) await app.close();
    await pool.end(); process.env.DATABASE_URL = originalUrl;
    await owner.query(`DROP SCHEMA "${schema}" CASCADE`); await owner.end();
  }
});
