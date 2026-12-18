import assert from 'node:assert/strict';
import {resolve} from 'node:path';
export async function booksDesktopFlow({admin,client,pool,root,applications}){
 await admin.getByRole('button',{name:'Accounting & stock',exact:true}).click();
 await admin.getByLabel('I have reviewed the INR posting rules and initial account mappings.',{exact:true}).check();
 await admin.getByRole('button',{name:'Initialise INR books',exact:true}).click();
 await admin.getByRole('heading',{name:'Chart of accounts',exact:true}).waitFor();
 await admin.getByRole('button',{name:'Account security and access',exact:true}).click();
 for(const role of ['accountant','inventory_manager']){
  await admin.getByLabel('New user email',{exact:true}).fill(`${role}@smoke.test`);
  await admin.getByLabel('Initial password',{exact:true}).fill('desktop-test-password');
  await admin.getByLabel('Role',{exact:true}).selectOption(role);
  await admin.getByRole('button',{name:'Create account',exact:true}).click();
  await admin.getByRole('cell',{name:`${role}@smoke.test`,exact:true}).waitFor();
 }
 const accountant=await client('accountant');
 await accountant.getByRole('button',{name:'Purchasing',exact:true}).click();
 await accountant.getByRole('heading',{name:'Supplier register',exact:true}).waitFor();
 assert.equal(await accountant.getByRole('button',{name:'Purchase requests',exact:true}).count(),0);
 await accountant.getByRole('button',{name:'Accounting & stock',exact:true}).click();
 const dates=(await pool.query('SELECT current_date::text AS date,(current_date-1)::text AS bank_date')).rows[0],date=dates.date,bankDate=dates.bank_date,year=bankDate.slice(0,4);
 await accountant.getByLabel('Period name',{exact:true}).fill('Current financial period');
 await accountant.getByLabel('Period start',{exact:true}).fill(`${year}-01-01`);
 await accountant.getByLabel('Period end',{exact:true}).fill(`${year}-12-31`);
 await accountant.getByRole('button',{name:'Create accounting period',exact:true}).click();
 await accountant.getByRole('cell',{name:'Current financial period',exact:true}).waitFor();
 await accountant.getByLabel('Account code',{exact:true}).fill('6000');
 await accountant.getByLabel('Account name',{exact:true}).fill('Office costs');
 await accountant.getByRole('button',{name:'Save account',exact:true}).click();
 await accountant.getByRole('cell',{name:'Office costs',exact:true}).waitFor();
 await accountant.getByRole('button',{name:'Journals',exact:true}).click();
 await accountant.getByRole('button',{name:'New journal',exact:true}).click();
 await accountant.getByLabel('Journal date',{exact:true}).fill(bankDate);
 await accountant.getByLabel('Journal description',{exact:true}).fill('Initial bank capital');
 await accountant.getByLabel('Cash flow category',{exact:true}).selectOption('FINANCING');
 await accountant.getByLabel('Journal account 1',{exact:true}).selectOption({label:'1110 · Bank'});
 await accountant.getByLabel('Journal account 2',{exact:true}).selectOption({label:'3100 · Opening equity'});
 await accountant.getByLabel('Debit 1',{exact:true}).fill('40');
 await accountant.getByLabel('Credit 2',{exact:true}).fill('40');
 await accountant.getByRole('button',{name:'Save balanced draft',exact:true}).click();
 await accountant.getByRole('heading',{name:'J-1 · DRAFT',exact:true}).waitFor();
 await accountant.getByRole('button',{name:'Post journal',exact:true}).click();
 await accountant.getByRole('heading',{name:'J-1 · POSTED',exact:true}).waitFor();
 const groupAccounts=(await pool.query("SELECT control,id FROM erp_accounts WHERE control IN ('BANK','OPENING')")).rows;const bankAccount=groupAccounts.find(row=>row.control==='BANK').id,openingAccount=groupAccounts.find(row=>row.control==='OPENING').id;const groupedJournals=[];
 for(const description of ['Grouped deposit one','Grouped deposit two']){const posted=await accountant.evaluate(async({date,description,bankAccount,openingAccount})=>{const draft=await window.erp.createJournal({date,description,cashFlowCategory:'FINANCING',lines:[{accountId:bankAccount,debit:'30',credit:'0'},{accountId:openingAccount,debit:'0',credit:'30'}]},crypto.randomUUID());if(!draft.ok)return draft;return window.erp.postJournal(draft.data.id,{version:draft.data.version},crypto.randomUUID());},{date:bankDate,description,bankAccount,openingAccount});assert.ok(posted.ok);groupedJournals.push(posted.data.number);}
 const splitJournal=await accountant.evaluate(async({date,bankAccount,openingAccount})=>{const draft=await window.erp.createJournal({date,description:'Split bank deposit',cashFlowCategory:'FINANCING',lines:[{accountId:bankAccount,debit:'50',credit:'0'},{accountId:openingAccount,debit:'0',credit:'50'}]},crypto.randomUUID());if(!draft.ok)return draft;return window.erp.postJournal(draft.data.id,{version:draft.data.version},crypto.randomUUID());},{date:bankDate,bankAccount,openingAccount});assert.ok(splitJournal.ok);
 await accountant.getByRole('button',{name:'Bank statements',exact:true}).click();
 await accountant.getByRole('button',{name:'New bank statement',exact:true}).click();
 await accountant.getByLabel('Statement start',{exact:true}).fill(bankDate);
 await accountant.getByLabel('Statement end',{exact:true}).fill(bankDate);
 await accountant.getByLabel('Statement closing INR',{exact:true}).fill('150');
 await accountant.getByText('Import statement lines from CSV',{exact:true}).click();
 await accountant.getByLabel('Statement CSV file',{exact:true}).setInputFiles({name:'statement.csv',mimeType:'text/csv',buffer:Buffer.from('date,reference,amount\n'+bankDate+',Capital,40\n'+bankDate+',Combined deposit,60\n'+bankDate+',Split first,20\n'+bankDate+',Split second,30\n')});
 await accountant.getByLabel('Replace unsaved statement lines with this file',{exact:true}).check();
 await accountant.getByRole('button',{name:'Validate and preview statement CSV',exact:true}).click();
 await accountant.getByText('CSV loaded into the unsaved statement. Review every line and balances before saving.',{exact:true}).waitFor();
 assert.equal(await accountant.getByLabel('Statement reference 1',{exact:true}).inputValue(),'Capital');
 await accountant.getByRole('button',{name:'Save bank statement',exact:true}).click();
 await accountant.getByRole('region',{name:'Suggested bank matches',exact:true}).getByText(/Capital/).waitFor();
 assert.ok(await accountant.getByRole('button',{name:'Apply reviewed bank matches',exact:true}).isDisabled());
 await accountant.getByRole('region',{name:'Suggested bank matches',exact:true}).locator('li input[type=checkbox]').first().check();
 await accountant.getByLabel('I checked each selected match against source documents',{exact:true}).check();
 await accountant.getByRole('button',{name:'Apply reviewed bank matches',exact:true}).click();
 const group=accountant.getByRole('region',{name:'Match combined bank entry',exact:true});await group.getByLabel('Combined statement line',{exact:true}).selectOption({label:bankDate+' - Combined deposit - INR 60.00'});for(const number of groupedJournals)await group.getByRole('checkbox',{name:number+' - '+bankDate+' - INR 30.00',exact:true}).check();await group.getByLabel('I compared these entries with the bank statement and source documents',{exact:true}).check();await group.getByRole('button',{name:'Save grouped bank match',exact:true}).click();await accountant.getByText('Grouped: 2 ledger lines',{exact:true}).waitFor();

 const split=accountant.getByRole('region',{name:'Match split bank transactions',exact:true});await split.getByLabel('Ledger entry for split match',{exact:true}).selectOption({label:splitJournal.data.number+' - '+bankDate+' - INR 50.00'});for(const [reference,amount]of [['Split first','20.00'],['Split second','30.00']])await split.getByRole('checkbox',{name:bankDate+' - '+reference+' - INR '+amount,exact:true}).check();await split.getByLabel('I compared these split transactions with the ledger and source documents',{exact:true}).check();await split.getByRole('button',{name:'Save split bank match',exact:true}).click();await accountant.getByText('Split ledger match',{exact:true}).first().waitFor();assert.equal(await accountant.getByText('Split ledger match',{exact:true}).count(),2);
 await accountant.getByRole('button',{name:'Finalise bank reconciliation',exact:true}).click();
 await accountant.locator('.books-record-status').filter({hasText:'FINALISED'}).waitFor();
 const warehouse=await client('inventory_manager');
 await warehouse.getByRole('button',{name:'Warehouses & stock',exact:true}).click();
 for(const [code,name]of [['MAIN','Main warehouse'],['SECOND','Second warehouse']]){
  await warehouse.getByLabel('Warehouse code',{exact:true}).fill(code);
  await warehouse.getByLabel('Warehouse name',{exact:true}).fill(name);
  await warehouse.getByRole('button',{name:'Save warehouse',exact:true}).click();
  await warehouse.getByRole('cell',{name:code,exact:true}).waitFor();
 }
 async function move(kind,quantity,unitCost,source='MAIN',destination){
  await warehouse.getByLabel('Movement type',{exact:true}).selectOption(kind);
  await warehouse.getByLabel('Movement date',{exact:true}).fill(date);
  await warehouse.getByLabel('Stock item',{exact:true}).selectOption({label:'ITEM-SMOKE · Workshop item (EA)'});
  await warehouse.getByLabel('Source warehouse',{exact:true}).selectOption({label:source==='MAIN'?'MAIN · Main warehouse':'SECOND · Second warehouse'});
  if(destination)await warehouse.getByLabel('Destination warehouse',{exact:true}).selectOption({label:'SECOND · Second warehouse'});
  await warehouse.getByLabel(kind==='COUNT'?'Counted quantity':'Movement quantity',{exact:true}).fill(quantity);
  if(unitCost)await warehouse.getByLabel('Incoming unit cost INR',{exact:true}).fill(unitCost);
  await warehouse.getByLabel('Stock movement reason',{exact:true}).fill(`Desktop ${kind.toLowerCase()} evidence`);
  const before=Number((await pool.query('SELECT count(*) FROM erp_stock_movements')).rows[0].count);
  await warehouse.getByRole('button',{name:'Post stock and ledger',exact:true}).click();
  await warehouse.getByRole('button',{name:`History ST-${before+1}`,exact:true}).waitFor();
 }
 await move('OPENING','10','10');await move('INCREASE','10','20');await move('TRANSFER','2',null,'MAIN','SECOND');await move('CONSUME','1',null,'SECOND');await move('COUNT','17','0');
 await accountant.getByRole('button',{name:'Reconciliation',exact:true}).click();
 await accountant.getByText('RECONCILED',{exact:true}).waitFor();
 assert.equal((await accountant.getByText('INR 270.00',{exact:true}).count()),2);
 const accountantApp=applications.find(application=>application.windows().includes(accountant));
 const accountantWindow=await accountantApp.browserWindow(accountant);await accountantWindow.evaluate(window=>window.showInactive());
 await accountant.screenshot({path:resolve(root,'.local/books-reconciliation.png'),fullPage:true});
 assert.equal((await pool.query("SELECT count(*) FROM erp_journals WHERE source='STOCK' AND status='POSTED'")).rows[0].count,'5');
 assert.equal((await pool.query('SELECT sum(value)::text AS value FROM erp_stock_balances')).rows[0].value,'270.00');
 // Close/reopen through the desktop, with a reason and an exact stock tie-out.
 await accountant.getByRole('button',{name:'Chart & periods',exact:true}).click();
 await accountant.getByLabel('Reason for close or reopen',{exact:true}).fill('Reviewed reconciliation');
 await accountant.getByRole('button',{name:'Close Current financial period',exact:true}).click();
 await accountant.getByRole('button',{name:'Reopen Current financial period',exact:true}).waitFor();
 await accountant.getByLabel('Reason for close or reopen',{exact:true}).fill('Authorised adjustment window');
 await accountant.getByRole('button',{name:'Reopen Current financial period',exact:true}).click();
 await accountant.getByRole('button',{name:'Close Current financial period',exact:true}).waitFor();
 console.log('PASS: INR setup, accounts, period close/reopen, balanced journal, bank matching and weighted stock postings reconcile across desktop roles.');
 return {accountant,warehouse};
}
