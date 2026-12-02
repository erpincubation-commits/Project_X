import assert from 'node:assert/strict';
import {verifyAccessibility} from './accessibility.mjs';

// CRM increment 1 desktop flow with synthetic data: a representative creates, qualifies and disqualifies a lead;
// a sales manager reopens it. Existing roles keep no CRM navigation.
export async function crmDesktopFlow({admin,client,pool,root}) {
 assert.equal(await admin.getByRole('button',{name:'CRM',exact:true}).count(),0,'administrators receive no CRM access by default');
 if(await admin.getByLabel('New user email',{exact:true}).count()===0) await admin.getByRole('button',{name:'Account security and access',exact:true}).click();
 for(const role of ['sales_representative','sales_manager']){
  await admin.getByLabel('New user email',{exact:true}).fill(`${role}@smoke.test`);
  await admin.getByLabel('Initial password',{exact:true}).fill('desktop-test-password');
  await admin.getByLabel('Role',{exact:true}).selectOption(role);
  await admin.getByRole('button',{name:'Create account',exact:true}).click();
  await admin.getByRole('cell',{name:`${role}@smoke.test`,exact:true}).waitFor();
 }
 await admin.getByRole('button',{name:'Back to workspace',exact:true}).click();
 const rep=await client('sales_representative');
 await rep.getByRole('heading',{name:'New lead',exact:true}).waitFor();
 await rep.getByLabel('Prospect name',{exact:true}).fill('Example Prospect');
 await rep.getByLabel('Next action',{exact:true}).fill('review requirements');
 await rep.getByLabel('Contact name',{exact:true}).fill('Sam Example');
 await rep.getByRole('button',{name:'Create lead',exact:true}).click();
 await rep.getByText(/^Lead LEAD-\d+ created\.$/).waitFor();
 await verifyAccessibility(rep,'crm-leads',root);
 // Qualification requires a business need.
 await rep.getByLabel('Business need',{exact:true}).fill('Needs a quarterly service plan');
 await rep.getByRole('button',{name:'Save lead',exact:true}).click();
 await rep.getByText('Lead saved.',{exact:true}).waitFor();
 await rep.getByLabel('I have confirmed who this prospect is and that the business need is understood').check();
 await rep.getByRole('button',{name:'Qualify lead',exact:true}).click();
 await rep.getByText('Lead qualified. No customer or opportunity was created.',{exact:true}).waitFor();
 assert.equal((await pool.query("SELECT count(*) FROM erp_customers WHERE name='Example Prospect'")).rows[0].count,'0');
 await rep.getByLabel('Reason',{exact:true}).fill('Budget withdrawn');
 await rep.getByRole('button',{name:'Disqualify lead',exact:true}).click();
 await rep.getByText('Lead disqualified.',{exact:true}).waitFor();
 await rep.getByText('A sales manager can reopen this lead.',{exact:true}).waitFor();
 await rep.getByRole('button',{name:'Contacts',exact:true}).click();
 await rep.getByRole('cell',{name:'Sam Example',exact:true}).waitFor();
 await verifyAccessibility(rep,'crm-contacts',root);

 const manager=await client('sales_manager');
 await manager.getByRole('button',{name:/^Open LEAD-\d+$/}).first().click();
 await manager.getByLabel('Reason for reopening',{exact:true}).fill('Budget restored');
 await manager.getByRole('button',{name:'Reopen lead',exact:true}).click();
 await manager.getByText('Lead reopened as New. It must be qualified again.',{exact:true}).waitFor();
 assert.equal((await pool.query("SELECT status FROM erp_crm_leads WHERE display_name='Example Prospect'")).rows[0].status,'NEW');
 await manager.getByLabel('New owner',{exact:true}).selectOption({label:'sales_manager@smoke.test'});
 await manager.getByLabel('Reason for transfer',{exact:true}).fill('Taking over this prospect');
 await manager.getByRole('button',{name:'Transfer lead',exact:true}).click();
 await manager.getByText('Lead transferred to sales_manager@smoke.test.',{exact:true}).waitFor();
 assert.equal((await pool.query("SELECT u.email FROM erp_crm_leads l JOIN erp_users u ON u.id=l.owner_id WHERE l.display_name='Example Prospect'")).rows[0].email,'sales_manager@smoke.test');
 await verifyAccessibility(manager,'crm-transfer',root);
 // CRM-06: a customer-data steward reviews duplicate candidates; nothing is created or changed in the customer register.
 await pool.query("INSERT INTO erp_customers(code,name) VALUES('CUST-SMOKE-DUP','Example Prospect Ltd')");
 await admin.getByRole('button',{name:'Account security and access',exact:true}).click();
 await admin.getByLabel('New user email',{exact:true}).fill('customer_data_steward@smoke.test');
 await admin.getByLabel('Initial password',{exact:true}).fill('desktop-test-password');
 await admin.getByLabel('Role',{exact:true}).selectOption('customer_data_steward');
 await admin.getByRole('button',{name:'Create account',exact:true}).click();
 await admin.getByRole('cell',{name:'customer_data_steward@smoke.test',exact:true}).waitFor();
 await admin.getByRole('button',{name:'Back to workspace',exact:true}).click();
 const steward=await client('customer_data_steward');
 await steward.getByRole('button',{name:'CRM',exact:true}).click();
 await steward.getByRole('button',{name:'Duplicate review',exact:true}).click();
 await steward.getByRole('button',{name:/^Review LEAD-\d+$/}).first().click();
 await steward.getByRole('cell',{name:'CUST-SMOKE-DUP',exact:true}).waitFor();
 await steward.getByText('Same name',{exact:true}).waitFor();
 await verifyAccessibility(steward,'crm-duplicate-review',root);
 await steward.getByLabel('Link to an existing customer').check();
 await steward.getByLabel('Rationale',{exact:true}).fill('Same organisation by name');
 await steward.getByRole('button',{name:'Record review',exact:true}).click();
 await steward.getByText('Review recorded. No customer was created, linked or changed.',{exact:true}).waitFor();
 assert.equal((await pool.query("SELECT decision||':'||customer_code AS v FROM erp_crm_duplicate_reviews")).rows[0].v,'LINK_EXISTING:CUST-SMOKE-DUP');
 assert.equal((await pool.query("SELECT name FROM erp_customers WHERE code='CUST-SMOKE-DUP'")).rows[0].name,'Example Prospect Ltd');
 // CRM-07: the manager qualifies the lead, creates an opportunity, closes it Won, then reopens it. No finance rows are created.
 const financeRows=async()=>(await pool.query("SELECT (SELECT count(*) FROM erp_journals)+(SELECT count(*) FROM erp_stock_entries)+(SELECT count(*) FROM erp_trade_invoices) AS n")).rows[0].n;
 const financeBefore=await financeRows();
 await manager.bringToFront();
 await manager.getByLabel('I have confirmed who this prospect is and that the business need is understood').check();
 await manager.getByRole('button',{name:'Qualify lead',exact:true}).click();
 await manager.getByText('Lead qualified. No customer or opportunity was created.',{exact:true}).waitFor();
 await manager.getByRole('button',{name:'Opportunities',exact:true}).click();
 await manager.getByRole('heading',{name:'New opportunity',exact:true}).waitFor();
 await manager.getByLabel('Description',{exact:true}).fill('Annual service plan');
 await manager.getByLabel('Expected close date',{exact:true}).fill(new Date(Date.now()+30*86400000).toISOString().slice(0,10));
 await manager.getByLabel('Estimated value, INR (optional)',{exact:true}).fill('1500.50');
 await manager.getByRole('button',{name:'Create opportunity',exact:true}).click();
 await manager.getByText(/^Opportunity OPP-\d+ created\.$/).waitFor();
 await verifyAccessibility(manager,'crm-opportunities',root);
 await manager.getByRole('button',{name:'Close opportunity',exact:true}).click();
 await manager.getByText('Opportunity marked Won. No order, invoice or revenue was created.',{exact:true}).waitFor();
 assert.equal((await pool.query("SELECT stage||':'||outcome_reason||':'||estimated_value AS v FROM erp_crm_opportunities")).rows[0].v,'WON:FIT_VALUE:1500.50');
 await manager.getByLabel('Reason for reopening',{exact:true}).fill('Customer reopened talks');
 await manager.getByRole('button',{name:'Reopen opportunity',exact:true}).click();
 await manager.getByText('Opportunity reopened.',{exact:true}).waitFor();
 assert.equal((await pool.query("SELECT stage FROM erp_crm_opportunities")).rows[0].stage,'OPEN');
 assert.equal(await financeRows(),financeBefore);
 // CRM-08: create, complete and see an overdue follow-up. Activities are internal records with no ledger or stock effect.
 const dayOffset=n=>new Date(Date.now()+n*86400000).toISOString().slice(0,10);
 await manager.getByRole('button',{name:'Activities',exact:true}).click();
 await manager.getByRole('heading',{name:'New activity',exact:true}).waitFor();
 await manager.locator('#act-subject').fill('Send overview');
 await manager.locator('#act-due').fill(dayOffset(3));
 await manager.getByRole('button',{name:'Create activity',exact:true}).click();
 await manager.getByText(/^Activity ACT-\d+ created\.$/).waitFor();
 await verifyAccessibility(manager,'crm-activities',root);
 await manager.getByRole('button',{name:'Complete activity',exact:true}).click();
 await manager.getByText('Activity completed.',{exact:true}).waitFor();
 assert.equal((await pool.query("SELECT state FROM erp_crm_activities WHERE subject='Send overview'")).rows[0].state,'COMPLETED');
 await manager.locator('#act-subject').fill('Chase the quote');
 await manager.locator('#act-due').fill(dayOffset(-3));
 await manager.getByRole('button',{name:'Create activity',exact:true}).click();
 await manager.getByText(/^Activity ACT-\d+ created\.$/).waitFor();
 await manager.getByLabel('Show',{exact:true}).selectOption('OVERDUE');
 await manager.getByRole('button',{name:'Apply filters',exact:true}).click();
 await manager.getByRole('cell',{name:'Chase the quote',exact:true}).waitFor();
 assert.equal(await manager.getByRole('cell',{name:'Send overview',exact:true}).count(),0,'completed work is not in the overdue view');
 assert.equal(await financeRows(),financeBefore);
}
