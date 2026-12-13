// CRM-14 release rehearsal. Synthetic data in disposable databases only; the configured business database is never changed.
// Populated schema 8 -> current schema, CRM reconciliation, backup/restore with privacy replay, and rollback to schema 8.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, rmSync, statSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { createBackup, restoreBackup } from './recovery.mjs';

const require = createRequire(import.meta.url), root = fileURLToPath(new URL('../', import.meta.url));
require('../apps/server/dist/config.js');
const { Pool } = require('pg');
const { migrate, migrations, migrationStatus } = require('../apps/server/dist/database/migrate.js');
const { digest, encryptSecret } = require('../apps/server/dist/auth/crypto.js');
const { rolePermissions } = require('../packages/contracts/dist/index.js');

const BASELINE = 8, CURRENT = migrations.at(-1).version;
const configured = process.env.DATABASE_URL;
if (!configured) throw new Error('Configure a development PostgreSQL connection first.');
process.env.MFA_ENCRYPTION_KEY = randomBytes(32).toString('hex');
process.env.ADMIN_SETUP_TOKEN = randomBytes(32).toString('hex');

const owner = new Pool({ connectionString: configured, connectionTimeoutMillis: 5000 });
const suffix = () => randomUUID().replaceAll('-', '');
const names = { source: `erp_test_${suffix()}`, restored: `erp_restore_${suffix()}`, rollback: `erp_restore_${suffix()}` };
const urlFor = name => { const url = new URL(configured); url.pathname = '/' + name; return url.toString(); };
const folder = fileURLToPath(new URL('../.local/crm-release/', import.meta.url));
const run = suffix(), files = { baseline: `${folder}${run}-schema8.erpbak`, candidate: `${folder}${run}-crm.erpbak`, register: `${folder}${run}-register.json` };
const key = randomBytes(32), pools = [];
const connect = name => { const pool = new Pool({ connectionString: urlFor(name) }); pools.push(pool); return pool; };
const report = { generatedAt: new Date().toISOString(), scope: 'Synthetic rehearsal on one development computer. Not evidence about any deployed database, recovery objective or production capacity.', checks: [] };
const passed = text => { report.checks.push(text); console.log(`PASS: ${text}`); };
const timed = async work => { const start = performance.now(); const value = await work(); return { value, seconds: +((performance.now() - start) / 1000).toFixed(2) }; };

function candidate() {
  const git = args => { const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024 }); return r.status === 0 ? r.stdout : ''; };
  const source = git(['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', 'apps', 'packages', 'tools', 'package.json', 'package-lock.json']).split('\0').filter(Boolean).sort();
  const hash = createHash('sha256');
  for (const file of new Set(source)) if (existsSync(root + file)) hash.update(file + '\0').update(readFileSync(root + file, 'utf8').replaceAll('\r\n', '\n')).update('\0');
  const version = path => JSON.parse(readFileSync(root + path, 'utf8')).version;
  return {
    revision: git(['rev-parse', 'HEAD']).trim() || 'unknown',
    uncommittedChanges: git(['status', '--porcelain']).split('\n').filter(Boolean).length,
    sourceSha256: hash.digest('hex'), sourceFiles: new Set(source).size,
    versions: { application: version('package.json'), server: version('apps/server/package.json'), desktop: version('apps/desktop/package.json'), contracts: version('packages/contracts/package.json') },
    schema: CURRENT
  };
}

// Column-projected content digests: rows that existed before a change must be identical afterwards, whatever columns were added.
async function shape(pool) {
  const rows = (await pool.query("SELECT table_name,column_name FROM information_schema.columns WHERE table_schema='public' AND table_name LIKE 'erp\\_%' AND table_name<>'erp_schema_migrations' ORDER BY table_name,ordinal_position")).rows;
  const tables = new Map();
  for (const r of rows) tables.set(r.table_name, [...(tables.get(r.table_name) || []), r.column_name]);
  return tables;
}
async function fingerprint(pool, tables, where = {}) {
  const result = {};
  for (const [table, columns] of tables) {
    const row = (await pool.query(`SELECT count(*)::int AS count,coalesce(string_agg(x,E'\\n' ORDER BY x),'') AS content FROM (SELECT to_jsonb(t)::text AS x FROM (SELECT ${columns.map(c => `"${c}"`).join(',')} FROM "${table}"${where[table] ? ` WHERE ${where[table]}` : ''}) t) s`)).rows[0];
    result[table] = `${row.count}:${createHash('sha256').update(row.content).digest('hex')}`;
  }
  return result;
}
const schemaVersion = async pool => (await pool.query('SELECT max(version) AS version FROM erp_schema_migrations')).rows[0].version;
const count = async (pool, sql, values) => Number((await pool.query(`SELECT count(*) FROM ${sql}`, values)).rows[0].count);

// ---- populated schema 8 -----------------------------------------------------------------------------------------------------
const legacyRoles = ['admin', 'reader', 'identity_admin', 'auditor', 'requester', 'business_approver', 'purchasing', 'accountant', 'inventory_manager'];
const customers = [['LEG-001', 'Legacy Services Ltd'], ['LEG-002', 'Legacy Services Ltd'], ['A', 'Single Character Code'], ['ACME_IN-' + 'X'.repeat(24), 'Longest Customer Code'], ['0042', 'Numeric Code Traders']];

async function user(pool, people, name, role, active = true) {
  const id = randomUUID(), token = randomBytes(32).toString('hex');
  await pool.query('INSERT INTO erp_users(id,email,password_hash,role,active,mfa_secret) VALUES($1,$2,$3,$4,$5,$6)', [id, `${name}@rehearsal.invalid`, 'rehearsal-fixture-not-a-password', role, active, encryptSecret('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', id)]);
  people[name] = { id, token, role };
  if (active) await session(pool, people[name]);
}
const session = (pool, person) => pool.query("INSERT INTO erp_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '4 hours')", [digest(person.token), person.id]);

async function populateBaseline(pool, people) {
  for (const role of legacyRoles) await user(pool, people, role, role);
  await user(pool, people, 'former', 'reader', false);
  for (const [code, name] of customers) await pool.query('INSERT INTO erp_customers(code,name) VALUES($1,$2)', [code, name]);
  const admin = people.admin.id, supplier = randomUUID(), item = randomUUID(), warehouse = randomUUID(), request = randomUUID();
  await pool.query("INSERT INTO erp_suppliers(id,code,name,created_by,updated_by) VALUES($1,'LEG-SUP','Legacy supplier',$2,$2)", [supplier, admin]);
  await pool.query("INSERT INTO erp_items(id,code,name,unit,created_by,updated_by) VALUES($1,'LEG-ITEM','Legacy item','EA',$2,$2)", [item, admin]);
  await pool.query("INSERT INTO erp_purchase_requests(id,title,justification,currency,requester_id,approver_id,status,submitted_at,decided_at,decision_reason) VALUES($1,'Legacy request','Synthetic baseline','INR',$2,$3,'APPROVED',now(),now(),'Approved')", [request, people.requester.id, people.business_approver.id]);
  await pool.query("INSERT INTO erp_books(currency,valuation,created_by) VALUES('INR','MOVING_AVERAGE',$1)", [admin]);
  const account = {};
  for (const [code, name, type, control] of [['1110', 'Bank', 'ASSET', 'BANK'], ['1120', 'Inventory', 'ASSET', 'INVENTORY'], ['1130', 'Receivable', 'ASSET', 'AR'], ['3100', 'Opening', 'EQUITY', 'OPENING'], ['4000', 'Sales', 'INCOME', 'SALES']]) {
    account[control] = randomUUID();
    await pool.query('INSERT INTO erp_accounts(id,code,name,type,control) VALUES($1,$2,$3,$4,$5)', [account[control], code, name, type, control]);
  }
  await pool.query("INSERT INTO erp_periods(id,name,starts_on,ends_on) VALUES($1,'Baseline period',current_date-31,current_date+31)", [randomUUID()]);
  await pool.query("INSERT INTO erp_warehouses(id,code,name) VALUES($1,'MAIN','Main')", [warehouse]);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const post = async (source, sourceId, debit, credit, amount) => {
      const id = randomUUID();
      await client.query('INSERT INTO erp_journals(id,date,description,source,source_id,created_by) VALUES($1,current_date,$2,$3,$4,$5)', [id, `Baseline ${source}`, source, sourceId, admin]);
      await client.query('INSERT INTO erp_journal_lines(id,journal_id,line_no,account_id,debit,credit) VALUES($1,$2,1,$3,$5,0),($4,$2,2,$6,0,$5)', [randomUUID(), id, account[debit], randomUUID(), amount, account[credit]]);
      await client.query("UPDATE erp_journals SET status='POSTED',posted_by=$2,posted_at=now() WHERE id=$1", [id, admin]);
      return id;
    };
    const movement = randomUUID(), stockJournal = await post('STOCK', movement, 'INVENTORY', 'OPENING', '50.00');
    await client.query("INSERT INTO erp_stock_movements(id,kind,date,reason,item_id,quantity,value,warehouse_id,journal_id,actor_id) VALUES($1,'OPENING',current_date,'Baseline stock',$2,5,50,$3,$4,$5)", [movement, item, warehouse, stockJournal, admin]);
    await client.query('INSERT INTO erp_stock_entries(movement_id,warehouse_id,item_id,quantity,value) VALUES($1,$2,$3,5,50)', [movement, warehouse, item]);
    await client.query('INSERT INTO erp_stock_balances(item_id,warehouse_id,quantity,value) VALUES($1,$2,5,50)', [item, warehouse]);
    const invoice = randomUUID();
    await client.query("INSERT INTO erp_trade_invoices(id,kind,reference,customer_code,party_name,date,due_date,description,net,tax,gross,created_by) VALUES($1,'AR','LEG-INV','LEG-001','Legacy Services Ltd',current_date,current_date+30,'Legacy service',300,0,300,$2)", [invoice, admin]);
    await client.query("INSERT INTO erp_trade_invoice_lines(id,invoice_id,line_no,description,quantity,unit_price,tax_id,tax_version,tax_code,tax_rate,recoverable,net,tax) VALUES($1,$2,1,'Legacy service',1,300,'00000000-0000-4000-8000-000000000006',1,'NONE',0,false,300,0)", [randomUUID(), invoice]);
    const invoiceJournal = await post('AR_INVOICE', invoice, 'AR', 'SALES', '300.00');
    await client.query("UPDATE erp_trade_invoices SET status='POSTED',journal_id=$2 WHERE id=$1", [invoice, invoiceJournal]);
    const collection = randomUUID(), collectionJournal = await post('AR_COLLECTION', collection, 'BANK', 'AR', '100.00');
    await client.query("INSERT INTO erp_collections(id,customer_code,date,reference,description,total,journal_id,created_by) VALUES($1,'LEG-001',current_date,'LEG-COL','Part collection',100,$2,$3)", [collection, collectionJournal, admin]);
    await client.query('INSERT INTO erp_collection_allocations(collection_id,invoice_id,amount) VALUES($1,$2,100)', [collection, invoice]);
    await client.query('COMMIT');
  } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
  await pool.query("INSERT INTO erp_record_history(entity_type,entity_id,version,action,actor_id,snapshot) VALUES('supplier',$1,1,'create',$2,'{\"code\":\"LEG-SUP\"}')", [supplier, admin]);
  await pool.query("INSERT INTO erp_audit_events(actor_id,action,entity_type,entity_id,changes) VALUES($1,'create','customer','LEG-001','{}')", [admin]);
  await pool.query("INSERT INTO erp_privacy_cases(id,subject_type,subject_id,kind,verification_ref,created_by,received_on) VALUES($1,'customer','LEG-002','ACCESS','LEG-TICKET',$2,current_date)", [randomUUID(), admin]);
}

async function startApi(name) {
  process.env.DATABASE_URL = urlFor(name);
  const app = await require('../apps/server/dist/bootstrap.js').createApplication();
  await app.listen(0, '127.0.0.1');
  return { app, base: await app.getUrl() };
}
const client = (api, people) => {
  const call = async (path, method = 'GET', body, actor = 'repA', idempotency = randomUUID()) => {
    const response = await fetch(api.base + '/api/v1' + path, { method, signal: AbortSignal.timeout(20000), headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${people[actor].token}`, 'Idempotency-Key': idempotency }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, data: await response.json() };
  };
  const ok = async (...args) => { const r = await call(...args); assert.ok(r.status < 300, `${args[1] || 'GET'} ${args[0]} -> ${r.status} ${JSON.stringify(r.data)}`); return r.data; };
  return { call, ok };
};
const privacyTool = (name, ...args) => {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./privacy-register.mjs', import.meta.url)), ...args], { encoding: 'utf8', windowsHide: true, env: { ...process.env, DATABASE_URL: urlFor(name) } });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
};

let api;
try {
  mkdirSync(folder, { recursive: true });
  report.candidate = candidate();
  report.environment = { platform: `${os.type()} ${os.release()} ${os.arch()}`, node: process.version, postgresql: (await owner.query('SHOW server_version')).rows[0].server_version, cpus: os.cpus().length, memoryGb: Math.round(os.totalmem() / 2 ** 30) };
  await owner.query(`CREATE DATABASE "${names.source}"`);
  const pool = connect(names.source), people = {};

  // 1. A populated schema 8 installation.
  const later = migrations.splice(BASELINE);
  try { await migrate(pool); } finally { migrations.push(...later); }
  assert.equal(await schemaVersion(pool), BASELINE);
  await populateBaseline(pool, people);
  const baselineShape = await shape(pool), baseline = await fingerprint(pool, baselineShape);
  const baselineBackup = await timed(() => createBackup(urlFor(names.source), files.baseline, key));
  passed(`schema ${BASELINE} baseline populated (${customers.length} customers, ${legacyRoles.length} roles, posted stock, invoice and collection) and backed up as the rollback point`);

  // 2. Compatibility and forward repair before upgrading.
  process.env.DATABASE_URL = urlFor(names.source);
  await assert.rejects(() => require('../apps/server/dist/bootstrap.js').createApplication(), /migrations are missing/);
  passed(`the schema ${CURRENT} server refuses to start on schema ${BASELINE}`);
  const dry = await migrate(pool, { dryRun: true });
  assert.deepEqual(dry.pending, migrations.slice(BASELINE).map(m => m.version));
  assert.equal(await schemaVersion(pool), BASELINE);
  migrations.push({ version: CURRENT + 1, sql: 'SELECT 1/0' });
  try { await assert.rejects(() => migrate(pool), /division by zero/); } finally { migrations.pop(); }
  assert.equal(await schemaVersion(pool), BASELINE);
  assert.deepEqual(await fingerprint(pool, baselineShape), baseline);
  assert.equal((await shape(pool)).size, baselineShape.size);
  passed('a dry run and an upgrade that fails at its last step both leave schema 8 and its data unchanged');

  // 3. Upgrade.
  const upgrade = await timed(() => migrate(pool));
  assert.equal(await schemaVersion(pool), CURRENT);
  assert.deepEqual(await fingerprint(pool, baselineShape), baseline, 'every pre-upgrade row and column is unchanged');
  assert.ok((await migrationStatus(pool)).every(m => m.state === 'applied' && m.verified));
  assert.deepEqual((await migrate(pool)).pending, []);
  assert.equal((await pool.query('SELECT 1 FROM erp_trade_reconciliation(current_date) WHERE difference<>0')).rowCount, 0);
  const upgradedShape = await shape(pool);
  for (const table of upgradedShape.keys()) if (table.startsWith('erp_crm_')) assert.equal(await count(pool, table), 0, table);
  const crmGrants = Object.fromEntries(legacyRoles.map(role => [role, rolePermissions[role].filter(p => p.startsWith('crm.'))]));
  assert.ok(Object.values(crmGrants).every(list => !list.length), 'no pre-CRM role gains a CRM permission');
  passed(`upgrade ${BASELINE} -> ${CURRENT} keeps every legacy row, customer code, invoice reference, role and active flag; creates no CRM data; migrations verify and re-run is a no-op`);

  // 4. The upgraded database in use.
  for (const [name, role] of Object.entries({ repA: 'sales_representative', repB: 'sales_representative', manager: 'sales_manager', steward: 'customer_data_steward' })) await user(pool, people, name, role);
  api = await startApi(names.source);
  let { call, ok } = client(api, people);
  for (const role of legacyRoles) for (const path of ['/crm/leads', '/crm/contacts', '/crm/opportunities', '/crm/pipeline', '/crm/handoffs']) assert.equal((await call(path, 'GET', undefined, role)).status, 403, `${role} ${path}`);
  const listed = await ok('/customers?page=1', 'GET', undefined, 'admin');
  assert.deepEqual(listed.items.map(c => c.code).sort(), customers.map(c => c[0]).sort());
  passed('upgraded accounts keep their sessions and customer access, and every pre-CRM role is refused CRM routes');

  const financeTables = new Map([...upgradedShape].filter(([table]) => /^erp_(accounts|periods|journals|journal_lines|stock_|bank_|tax_codes|trade_invoice|payment|collection|purchase_order|order_lines|goods_receipts|receipt_lines|service_)/.test(table)));
  const finance = await fingerprint(pool, financeTables);
  const make = async (name, email) => {
    const lead = await ok('/crm/leads', 'POST', { displayName: name, nextAction: 'review requirements', businessNeed: 'Needs a service plan', contact: { newContact: { displayName: `${name} contact`, email } } });
    return ok(`/crm/leads/${lead.id}/qualify`, 'POST', { version: lead.version, identityConfirmed: true });
  };
  const review = async (lead, body) => {
    const context = await ok(`/crm/duplicates/${lead.id}`, 'GET', undefined, 'steward');
    await ok(`/crm/duplicates/${lead.id}/decision`, 'POST', { version: context.lead.version, digest: context.digest, rationale: 'Rehearsal review', ...body }, 'steward');
    return ok(`/crm/leads/${lead.id}`, 'GET', undefined, 'manager');
  };
  // Link an existing legacy customer: five simultaneous attempts and an exact retry.
  const prospect = await make('Legacy Services Ltd', 'buyer@legacy.invalid');
  let opportunity = await ok('/crm/opportunities', 'POST', { description: 'Annual service plan', expectedCloseDate: '2027-03-31', estimatedValue: '2500.00', link: { leadId: prospect.id } });
  const linked = await review(prospect, { decision: 'LINK_EXISTING', customerCode: 'LEG-001' });
  const body = { version: linked.version, mode: 'LINK_EXISTING', customerCode: 'LEG-001' }, keys = Array.from({ length: 5 }, randomUUID);
  const attempts = await Promise.all(keys.map(k => call(`/crm/leads/${linked.id}/convert`, 'POST', body, 'manager', k)));
  assert.deepEqual(attempts.map(r => r.status).sort(), [201, 409, 409, 409, 409]);
  assert.equal((await call(`/crm/leads/${linked.id}/convert`, 'POST', body, 'manager', keys[attempts.findIndex(r => r.status === 201)])).status, 201);
  // Create a new customer through the reviewed request path, approved twice at once.
  const fresh = await review(await make('Fresh Prospect', 'buyer@fresh.invalid'), { decision: 'CREATE_NEW' });
  const requestBody = { version: fresh.version, code: 'NEW-001', name: 'Fresh Prospect Ltd', rationale: 'No existing customer' };
  assert.equal((await call(`/crm/leads/${fresh.id}/convert`, 'POST', { version: fresh.version, mode: 'CREATE_NEW', customerCode: 'NEW-001', name: 'Fresh Prospect Ltd' }, 'manager')).status, 403);
  const requested = await ok(`/crm/leads/${fresh.id}/conversion-request`, 'POST', { version: requestBody.version, customerCode: requestBody.code, name: requestBody.name, rationale: requestBody.rationale });
  const approvals = await Promise.all([1, 2].map(() => call(`/crm/conversion-requests/${requested.id}/approve`, 'POST', {}, 'admin')));
  assert.deepEqual(approvals.map(r => r.status).sort(), [201, 409]);
  opportunity = await ok(`/crm/opportunities/${opportunity.id}/win`, 'POST', { version: opportunity.version, reason: 'FIT_VALUE' });
  const handoff = await ok('/crm/handoffs', 'POST', { opportunityId: opportunity.id, version: opportunity.version, nextAction: 'Prepare the quotation' });
  await ok(`/crm/handoffs/${handoff.id}/acknowledge`, 'POST', { version: handoff.version }, 'manager');
  await ok('/crm/activities', 'POST', { type: 'TASK', subject: 'Follow up', dueDate: '2027-01-15', link: { leadId: fresh.id } });
  const subject = await make('Restore Subject', 'subject@restore.invalid'), subjectContact = subject.contacts[0].id;

  // Reconciliation.
  const conversions = (await pool.query("SELECT id,customer_code,conversion_mode FROM erp_crm_leads WHERE status='CONVERTED' ORDER BY customer_code")).rows;
  assert.deepEqual(conversions.map(r => [r.customer_code, r.conversion_mode]), [['LEG-001', 'LINK_EXISTING'], ['NEW-001', 'CREATE_NEW']]);
  assert.equal(await count(pool, 'erp_customers'), customers.length + conversions.filter(r => r.conversion_mode === 'CREATE_NEW').length);
  assert.equal(await count(pool, "erp_record_history WHERE entity_type='crm_lead' AND action='converted'"), conversions.length);
  const legacyCustomers = new Map([['erp_customers', baselineShape.get('erp_customers')]]);
  assert.deepEqual(await fingerprint(pool, legacyCustomers, { erp_customers: "code<>'NEW-001'" }), { erp_customers: baseline.erp_customers });
  assert.deepEqual(await fingerprint(pool, financeTables), finance, 'no CRM event posted to stock, the ledger or any finance document');
  report.reconciliation = { legacyCustomers: customers.length, customersAfter: await count(pool, 'erp_customers'), convertedLeads: conversions.length, linkedExisting: 1, createdNew: 1, financeTablesCompared: financeTables.size, financeChanges: 0 };
  passed(`concurrent and repeated conversion reconcile: ${conversions.length} converted leads, one new customer, legacy customers unchanged, ${financeTables.size} finance and stock tables identical`);

  // 5. Backup, a later privacy decision and a later write, then isolated restore.
  await api.app.close(); api = undefined;
  const restoredShape = new Map([...upgradedShape].filter(([table]) => !['erp_sessions', 'erp_auth_challenges'].includes(table)));
  const noRestoreEvent = { erp_audit_events: "action<>'recovery.restored'" };
  const atBackup = await fingerprint(pool, restoredShape, noRestoreEvent);
  const backup = await timed(() => createBackup(urlFor(names.source), files.candidate, key));
  const crmTables = [...upgradedShape.keys()].filter(t => t.startsWith('erp_crm_'));
  assert.ok(crmTables.every(t => t in backup.value.rowCounts), 'every CRM table is inside the backup');
  api = await startApi(names.source); ({ call, ok } = client(api, people));
  const lost = await ok('/crm/leads', 'POST', { displayName: 'Entered After Backup', nextAction: 'will be lost', contact: { newContact: { displayName: 'Late contact' } } });
  const opened = await ok('/operations/privacy', 'POST', { subjectType: 'crm_contact', subjectId: subjectContact, kind: 'ERASURE', receivedOn: '2026-12-01', verificationRef: 'REH-VERIFY' }, 'admin');
  await ok(`/operations/privacy/${opened.id}/action`, 'POST', { version: opened.version, action: 'MINIMISE', resolutionRef: 'REH-DECIDE' }, 'admin');
  const exported = privacyTool(names.source, 'export', files.register);
  await api.app.close(); api = undefined;

  const recoveryStart = performance.now();
  const restore = await timed(() => restoreBackup(urlFor(names.source), files.candidate, names.restored, key));
  const restored = connect(names.restored);
  assert.deepEqual(await fingerprint(restored, restoredShape, noRestoreEvent), atBackup, 'restored content equals the backup point');
  assert.equal(await count(restored, 'erp_sessions'), 0);
  assert.equal(await count(restored, 'erp_crm_leads WHERE id=$1', [lost.id]), 0);
  const dryReplay = privacyTool(names.restored, 'replay', files.register);
  assert.equal(await count(restored, 'erp_crm_contacts WHERE id=$1 AND privacy_restricted', [subjectContact]), 0, 'a dry run changes nothing');
  const replay = privacyTool(names.restored, 'replay', files.register, '--apply');
  assert.equal(replay.minimised, 1);
  api = await startApi(names.restored); ({ call, ok } = client(api, people));
  const ready = +((performance.now() - recoveryStart) / 1000).toFixed(2);
  assert.equal((await call('/crm/leads', 'GET', undefined, 'manager')).status, 401, 'sessions from before the restore are dead');
  for (const person of Object.values(people)) if (person.token && person !== people.former) await session(restored, person); // stands in for a fresh MFA sign-in
  const contact = await ok(`/crm/contacts/${subjectContact}`, 'GET', undefined, 'manager');
  assert.deepEqual([contact.privacyRestricted, contact.email], [true, '']);
  assert.ok(!JSON.stringify((await ok(`/crm/contacts/${subjectContact}/history`, 'GET', undefined, 'manager'))).includes('subject@restore.invalid'));
  const access = await ok('/operations/privacy', 'POST', { subjectType: 'crm_lead', subjectId: linked.id, kind: 'ACCESS', receivedOn: '2026-12-01', verificationRef: 'REH-VERIFY' }, 'admin');
  for (const actor of ['manager', 'steward', 'repA', 'auditor']) assert.equal((await call(`/operations/privacy/${access.id}/export`, 'POST', {}, actor)).status, 403, actor);
  const extract = await ok(`/operations/privacy/${access.id}/export`, 'POST', {}, 'admin');
  assert.equal(extract.crm.handoffs.length, 1);
  assert.equal((await ok(`/crm/leads/${linked.id}`, 'GET', undefined, 'manager')).customerCode, 'LEG-001');
  assert.equal((await call(`/crm/leads/${lost.id}`, 'GET', undefined, 'manager')).status, 404);
  await ok('/crm/leads', 'POST', { displayName: 'Re-entered After Restore', nextAction: 'continue work', contact: { newContact: { displayName: 'Re-entered contact' } } });
  assert.deepEqual(await fingerprint(restored, financeTables), finance);
  await api.app.close(); api = undefined;
  passed('isolated restore matches the backup table by table, revokes sessions, replays the later minimisation, keeps relationships and export restrictions, and accepts new CRM work');
  report.recovery = {
    backupSeconds: backup.seconds, backupBytes: statSync(files.candidate).size, restoreAndVerifySeconds: restore.seconds, restoreToApiReadyWithReplaySeconds: ready,
    recoveryPoint: 'The backup snapshot. A lead entered after it was absent after restore and had to be re-entered.',
    registerCases: exported.exported.cases, replayDryRun: dryReplay, replayApplied: replay, crmTables: crmTables.length,
    note: 'Timings are for a very small synthetic database on one computer and exclude detection, decisions, key retrieval, sign-in and business reconciliation. They are not an agreed or demonstrated RTO/RPO.'
  };

  // 6. Rollback: recover the pre-upgrade backup into a new database.
  const rollback = await timed(() => restoreBackup(urlFor(names.source), files.baseline, names.rollback, key));
  const rolled = connect(names.rollback);
  assert.equal(await schemaVersion(rolled), BASELINE);
  const unchanged = new Map([...baselineShape].filter(([table]) => !['erp_sessions', 'erp_auth_challenges'].includes(table)));
  const expected = Object.fromEntries([...unchanged.keys()].map(t => [t, baseline[t]]));
  assert.deepEqual(await fingerprint(rolled, unchanged, noRestoreEvent), expected);
  assert.equal((await shape(rolled)).size, baselineShape.size);
  passed(`rollback: the pre-upgrade backup restores as schema ${BASELINE} with the original data and no CRM objects (run it only with the matching older release)`);
  report.upgrade = { from: BASELINE, to: CURRENT, seconds: upgrade.seconds, legacyTablesCompared: baselineShape.size, baselineBackupSeconds: baselineBackup.seconds, rollbackRestoreSeconds: rollback.seconds, crmPermissionsGrantedToExistingRoles: 0 };
  report.passed = true;
} catch (error) {
  report.passed = false;
  report.failure = String(error?.message || error).slice(0, 2000);
  console.error(`Rehearsal failed: ${report.failure}`);
  process.exitCode = 1;
} finally {
  await api?.app.close();
  for (const pool of pools) await pool.end();
  for (const name of Object.values(names)) await owner.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`).catch(() => { console.error(`Could not remove disposable database ${name}.`); process.exitCode = 1; });
  await owner.end();
  // Archives use a key that is never saved, so they are removed rather than left looking like usable backups.
  for (const file of [files.baseline, files.candidate]) for (const path of [file, file + '.json']) rmSync(path, { force: true });
  rmSync(files.register, { force: true });
  mkdirSync(folder, { recursive: true });
  writeFileSync(folder + 'report.json', JSON.stringify(report, null, 2));
  console.log(`Report: .local/crm-release/report.json (${report.passed ? 'passed' : 'failed'})`);
}
