const {test}=require('node:test');
const assert=require('node:assert/strict');
const {ProcurementService}=require('../dist/procurement/procurement.service.js');

function serviceFor(currentRole){
 const client={query:async sql=>{
  if(sql.startsWith('SELECT id,email,role,active FROM erp_users'))return {rows:[{id:'user',email:'reviewer@example.test',role:currentRole,active:true}]};
  if(sql.startsWith('SELECT operation,payload='))return {rows:[]};
  if(sql.startsWith('SELECT active FROM erp_suppliers'))return {rows:[]};
  if(sql.startsWith('SELECT pg_advisory_xact_lock'))return {rows:[]};
  throw new Error('Unexpected query: '+sql);
 }};
 return new ProcurementService({transaction:fn=>fn(client)},{});
}
const input={version:1,approve:true,note:'Evidence reviewed'};
test('supplier qualification review rechecks the locked current admin role',async()=>{
 const staleAdmin={id:'user',email:'reviewer@example.test',role:'admin',permissions:['users.manage']};
 await assert.rejects(serviceFor('identity_admin').decideSupplierQualification(staleAdmin,'supplier',input,'key'),e=>e.getStatus()===403);
 const staleIdentityAdmin={...staleAdmin,role:'identity_admin'};
 await assert.rejects(serviceFor('admin').decideSupplierQualification(staleIdentityAdmin,'supplier',input,'key'),e=>e.getStatus()===404);
});
