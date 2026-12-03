// CRM-14 workload check: synthetic CRM volumes and scoped reads/writes against a disposable local database.
// The volumes and the budget are assumptions for regression, not an agreed workload or a capacity guarantee.
import { createRequire } from 'node:module';
import { randomUUID, randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
const require = createRequire(import.meta.url); require('../apps/server/dist/config.js');
const { Pool } = require('pg'), { migrate } = require('../apps/server/dist/database/migrate.js'), { digest, encryptSecret } = require('../apps/server/dist/auth/crypto.js');

const count = Number(process.env.CRM_LOAD_REQUESTS || 800), concurrency = Number(process.env.CRM_LOAD_CONCURRENCY || 10), budget = Number(process.env.LOAD_P95_MS || 2000), scale = Number(process.env.CRM_LOAD_SCALE || 1);
if (!Number.isInteger(count) || count < 100 || count > 10000 || !Number.isInteger(concurrency) || concurrency < 1 || concurrency > 32 || !Number.isFinite(budget) || budget < 1 || !Number.isInteger(scale) || scale < 1 || scale > 10) throw new Error('Use CRM_LOAD_REQUESTS=100..10000, CRM_LOAD_CONCURRENCY=1..32, CRM_LOAD_SCALE=1..10 and a positive LOAD_P95_MS.');
const volumes = { representatives: 20, contacts: 5000 * scale, leads: 3000 * scale, opportunities: 4000 * scale, activities: 8000 * scale };
const original = process.env.DATABASE_URL, name = `erp_test_${randomUUID().replaceAll('-', '')}`, owner = new Pool({ connectionString: original, connectionTimeoutMillis: 5000 });
let pool, app, created = false;
try {
  await owner.query(`CREATE DATABASE "${name}"`); created = true; const url = new URL(original); url.pathname = '/' + name; process.env.DATABASE_URL = url.toString();
  process.env.MFA_ENCRYPTION_KEY = randomBytes(32).toString('hex'); process.env.ADMIN_SETUP_TOKEN = randomBytes(32).toString('hex');
  pool = new Pool({ connectionString: url.toString() }); await migrate(pool);
  const actor = async (label, role) => {
    const id = randomUUID(), token = randomBytes(32).toString('hex');
    await pool.query("INSERT INTO erp_users(id,email,password_hash,role,mfa_secret) VALUES($1,$2,'load-fixture',$3,$4)", [id, `${label}@load.invalid`, role, encryptSecret('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', id)]);
    await pool.query("INSERT INTO erp_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 hour')", [digest(token), id]);
    return { id, token };
  };
  const reps = []; for (let i = 0; i < volumes.representatives; i++) reps.push(await actor(`rep${i}`, 'sales_representative'));
  const manager = await actor('manager', 'sales_manager'), steward = await actor('steward', 'customer_data_steward');
  const owners = reps.map(r => r.id), uuid = (kind, n) => `overlay(overlay(md5('${kind}'||${n}) placing '4' from 13) placing '8' from 17)::uuid`; // deterministic, version-4 shaped
  await pool.query(`INSERT INTO erp_crm_contacts(id,display_name,email,created_by,updated_by) SELECT ${uuid('c', 'n')},'Synthetic contact '||n,'c'||n||'@load.invalid',$1,$1 FROM generate_series(1,${volumes.contacts}) n`, [manager.id]);
  await pool.query(`INSERT INTO erp_crm_leads(id,display_name,owner_id,next_action,business_need,identity_confirmed,status,qualified_at,status_reason,created_by,updated_by)
    SELECT ${uuid('l', 'n')},'Synthetic prospect '||n,($1::uuid[])[1+n%${volumes.representatives}],'Follow up','Synthetic need',n%6<>0,CASE WHEN n%6=0 THEN 'DISQUALIFIED' WHEN n%3=0 THEN 'NEW' ELSE 'QUALIFIED' END,
      CASE WHEN n%6<>0 AND n%3<>0 THEN now() END,CASE WHEN n%6=0 THEN 'Not a fit' END,$2,$2 FROM generate_series(1,${volumes.leads}) n`, [owners, manager.id]);
  await pool.query(`INSERT INTO erp_crm_lead_contacts(lead_id,contact_id,added_by) SELECT ${uuid('l', 'n')},${uuid('c', 'n')},$1 FROM generate_series(1,${volumes.leads}) n`, [manager.id]);
  await pool.query(`WITH q AS (SELECT id,owner_id,row_number() OVER (ORDER BY id) AS r,count(*) OVER () AS total FROM erp_crm_leads WHERE status='QUALIFIED')
    INSERT INTO erp_crm_opportunities(id,description,lead_id,owner_id,expected_close_date,estimated_value,created_by,updated_by)
    SELECT ${uuid('o', 'n')},'Synthetic opportunity '||n,q.id,q.owner_id,current_date+(n%90)-30,(n%500)*100,$1,$1 FROM generate_series(1,${volumes.opportunities}) n JOIN q ON q.r=1+n%q.total`, [manager.id]);
  await pool.query(`INSERT INTO erp_crm_activities(id,type,subject,lead_id,assignee_id,due_date,created_by,updated_by)
    SELECT ${uuid('a', 'n')},'TASK','Synthetic follow-up '||n,l.id,l.owner_id,current_date+(n%60)-30,$1,$1 FROM generate_series(1,${volumes.activities}) n JOIN erp_crm_leads l ON l.id=${uuid('l', `(1+n%${volumes.leads})`)}`, [manager.id]);
  await pool.query('ANALYZE');
  const sample = (await pool.query('SELECT id,owner_id FROM erp_crm_leads ORDER BY id LIMIT 200')).rows;
  app = await require('../apps/server/dist/bootstrap.js').createApplication(); await app.listen(0, '127.0.0.1'); const base = await app.getUrl();

  const timings = new Map(), failures = []; let writes = 0;
  async function request(label, person, path, method = 'GET', body, key) {
    const start = performance.now();
    try {
      const response = await fetch(base + '/api/v1' + path, { method, signal: AbortSignal.timeout(20000), headers: { Authorization: 'Bearer ' + person.token, 'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
      await response.arrayBuffer(); if (!response.ok) failures.push(`${label} ${response.status}`);
    } catch { failures.push(`${label} network`); }
    timings.set(label, [...(timings.get(label) || []), performance.now() - start]);
  }
  const operations = [
    (n, rep) => request('lead list (own)', rep, `/crm/leads?page=${1 + n % 3}`),
    n => request('lead search (all)', manager, `/crm/leads?search=prospect%20${n % 300}`),
    n => { const lead = sample[n % sample.length]; return request('lead detail', manager, `/crm/leads/${lead.id}`); },
    n => request('contact search (all)', steward, `/crm/contacts?search=contact%20${n % 500}`),
    (n, rep) => request('open opportunities (own)', rep, '/crm/opportunities?stage=OPEN'),
    () => request('overdue activities (all)', manager, '/crm/activities?view=OVERDUE'),
    () => request('pipeline report (all)', manager, '/crm/pipeline'),
    (n, rep) => request('pipeline report (own)', rep, '/crm/pipeline'),
    () => request('duplicate review queue', steward, '/crm/duplicates'),
    async (n, rep) => {
      const key = randomUUID(), body = { displayName: `Load created ${n}`, nextAction: 'Follow up', contact: { newContact: { displayName: `Load contact ${n}` } } };
      writes++; await request('create lead', rep, '/crm/leads', 'POST', body, key); await request('create lead retry', rep, '/crm/leads', 'POST', body, key);
    }
  ];
  let next = 0; const started = performance.now();
  await Promise.all(Array.from({ length: concurrency }, async () => { while (next < count) { const n = next++; await operations[n % operations.length](n, reps[Math.floor(n / operations.length) % reps.length]); } }));
  const seconds = (performance.now() - started) / 1000;
  const stats = values => { values.sort((a, b) => a - b); const at = p => Math.round(values[Math.min(values.length - 1, Math.ceil(values.length * p) - 1)]); return { requests: values.length, p50Ms: at(.5), p95Ms: at(.95), maxMs: at(1) }; };
  const perOperation = Object.fromEntries([...timings].map(([label, values]) => [label, stats(values)]));
  const totals = (await pool.query("SELECT (SELECT count(*) FROM erp_crm_leads)::int AS leads,(SELECT count(*) FROM erp_journals)::int+(SELECT count(*) FROM erp_stock_entries)::int+(SELECT count(*) FROM erp_trade_invoices)::int AS finance,(SELECT count(*) FROM erp_customers)::int AS customers")).rows[0];
  const retryProtectionPassed = totals.leads === volumes.leads + writes, noFinanceEffect = totals.finance === 0 && totals.customers === 0;
  const httpRequests = [...timings.values()].reduce((sum, values) => sum + values.length, 0);
  const report = { generatedAt: new Date().toISOString(), scope: 'Disposable local database with assumed synthetic CRM volumes. Not an agreed workload or production sizing result.', volumes, concurrency, operations: count, httpRequests, seconds: +seconds.toFixed(2), requestsPerSecond: +(httpRequests / seconds).toFixed(2), p95BudgetMs: budget, perOperation, failures: failures.length, failureKinds: [...new Set(failures)], retryProtectionPassed, noFinanceEffect, passed: !failures.length && retryProtectionPassed && noFinanceEffect && Object.values(perOperation).every(o => o.p95Ms <= budget) };
  mkdirSync(new URL('../.local/', import.meta.url), { recursive: true }); writeFileSync(new URL('../.local/crm-load-report.json', import.meta.url), JSON.stringify(report, null, 2)); console.log(JSON.stringify(report, null, 2)); if (!report.passed) process.exitCode = 1;
} catch (error) {
  console.error(`CRM load test failed${error.code ? ' (' + error.code + ')' : ''}. Check PostgreSQL and CREATE DATABASE permission.`); process.exitCode = 1;
} finally { await app?.close(); await pool?.end(); if (created) await owner.query(`DROP DATABASE "${name}" WITH (FORCE)`); await owner.end(); process.env.DATABASE_URL = original; }
