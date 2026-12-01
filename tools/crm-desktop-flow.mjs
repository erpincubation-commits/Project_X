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
}
