const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { Pool } = require('pg');
require('../dist/config.js');
const { migrate } = require('../dist/database/migrate.js');
const { digest, encryptSecret } = require('../dist/auth/crypto.js');

test('request approval authority enforces approved INR limits across assignment, handoff, recovery and decision', async () => {
  process.env.MFA_ENCRYPTION_KEY='6'.repeat(64);
  const originalUrl=process.env.DATABASE_URL, owner=new Pool({connectionString:originalUrl});
  const schema=`erp_test_${randomUUID().replaceAll('-','')}`;
  await owner.query(`CREATE SCHEMA "${schema}"`);
  const url=new URL(originalUrl);url.searchParams.set('options',`-c search_path=${schema}`);process.env.DATABASE_URL=url.toString();
  const pool=new Pool({connectionString:url.toString()});let app;
  try {
    await migrate(pool);await migrate(pool);
    const people={};
    for(const [name,role] of Object.entries({admin:'admin',secondAdmin:'admin',buyer:'purchasing',requester:'requester',other:'requester',approver:'business_approver',second:'business_approver',third:'business_approver',auditor:'auditor',identity:'identity_admin',reader:'reader'})) {
      const id=randomUUID(),token=randomBytes(32).toString('hex');
      await pool.query('INSERT INTO erp_users(id,email,password_hash,role,mfa_secret) VALUES($1,$2,$3,$4,$5)',[id,`${name}@test.example`,'test-fixture-not-a-password-hash',role,encryptSecret('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',id)]);
      await pool.query("INSERT INTO erp_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '8 hours')",[digest(token),id]);people[name]={id,token};
    }
    app=await require('../dist/bootstrap.js').createApplication();await app.listen(0,'127.0.0.1');const base=await app.getUrl();
    async function call(path,method='GET',body,actor='requester',key=randomUUID()) {
      const response=await fetch(base+'/api/v1'+path,{method,headers:{'Content-Type':'application/json',Authorization:`Bearer ${people[actor].token}`,...(key?{'Idempotency-Key':key}:{})},...(body?{body:JSON.stringify(body)}:{})});
      return {status:response.status,data:await response.json()};
    }
    async function ok(path,method,body,actor,key){const r=await call(path,method,body,actor,key);assert.ok(r.status===200||r.status===201,`${path}: ${r.status} ${JSON.stringify(r.data)}`);return r.data;}
    async function applyAuthority(input){const proposed=await ok('/procurement/request-authority','POST',input,'admin');return ok('/procurement/request-authority/'+proposed.pending.id+'/decision','POST',{version:input.version,decision:'APPROVED',reason:'Independent review'},'secondAdmin');}
    const path='/procurement/request-authority';assert.equal((await call(path,'GET',undefined,'buyer')).status,403);assert.equal((await call(path,'GET',undefined,'identity')).status,403);let policy=await ok(path,'GET',undefined,'admin');assert.equal(policy.enabled,false);assert.equal(policy.approvers.find(a=>a.id===people.approver.id).limitInr,null);
    const supplier=(await ok('/procurement/suppliers','POST',{code:'SUP',name:'Authority supplier'},'buyer')),item=(await ok('/procurement/items','POST',{code:'ITEM',name:'Authority item',unit:'EA'},'buyer'));const input={title:'Authority test',justification:'Test approved limit',currency:'INR',supplierId:supplier.id,lines:[{itemId:item.id,quantity:'2.5',estimatedUnitPrice:'40'}]};let request=await ok('/procurement/requests','POST',input,'requester');assert.equal(Number(request.estimatedTotal),100);
    const legacy=await ok('/procurement/requests','POST',{...input,title:'Before enforcement'},'requester');let pending=await ok('/procurement/requests/'+legacy.id+'/submit','POST',{version:legacy.version,approverId:people.approver.id},'requester');
    assert.equal((await call(path,'POST',{action:'limit',version:policy.version,approverId:people.approver.id,limitInr:'99.99',reason:'Approved authority'},'buyer')).status,403);
    const first={action:'limit',version:policy.version,approverId:people.approver.id,limitInr:'99.99',reason:'Approved authority'},key=randomUUID(),retries=await Promise.all([1,2].map(()=>ok(path,'POST',first,'admin',key)));assert.deepEqual(retries[0],retries[1]);policy=retries[0];assert.equal(policy.approvers.find(a=>a.id===people.approver.id).limitInr,null);assert.equal((await call(path+'/'+policy.pending.id+'/decision','POST',{version:policy.version,decision:'APPROVED',reason:'Self approval'},'admin')).status,403);policy=await ok(path+'/'+policy.pending.id+'/decision','POST',{version:policy.version,decision:'APPROVED',reason:'Independent review'},'secondAdmin');assert.equal((await call(path,'POST',first,'admin')).status,409);
    policy=await applyAuthority({action:'limit',version:policy.version,approverId:people.second.id,limitInr:'100',reason:'Approved authority'});policy=await applyAuthority({action:'mode',version:policy.version,enabled:true,reason:'Authority policy activated'});
    assert.equal((await call('/procurement/requests/'+request.id+'/submit','POST',{version:request.version,approverId:people.approver.id},'requester')).status,409);assert.equal((await call('/procurement/requests/'+request.id+'/submit','POST',{version:request.version,approverId:people.third.id},'requester')).status,409);const fractional=await ok('/procurement/requests','POST',{...input,title:'Fractional precision',lines:[{itemId:item.id,quantity:'1',estimatedUnitPrice:'100.0001'}]},'requester');assert.equal((await call('/procurement/requests/'+fractional.id+'/submit','POST',{version:fractional.version,approverId:people.second.id},'requester')).status,409);assert.equal((await call('/procurement/requests/'+pending.id+'/decide','POST',{version:pending.version,decision:'APPROVED',reason:''},'approver')).status,409);pending=await ok('/procurement/requests/'+pending.id+'/decide','POST',{version:pending.version,decision:'REJECTED',reason:'Outside authority'},'approver');assert.equal(pending.status,'REJECTED');
    request=await ok('/procurement/requests/'+request.id+'/submit','POST',{version:request.version,approverId:people.second.id},'requester');assert.equal((await call('/procurement/requests/'+request.id+'/reassign','POST',{version:request.version,approverId:people.approver.id},'requester')).status,409);assert.equal((await call('/procurement/requests/'+request.id+'/handoff','POST',{version:request.version,approverId:people.approver.id,reason:'Covering leave'},'second')).status,409);
    assert.equal((await call('/procurement/requests/'+request.id+'/escalate','POST',{version:request.version,approverId:people.approver.id,reason:'Insufficient authority',confirmed:true},'buyer')).status,409);
    const foreign=await ok('/procurement/requests','POST',{...input,currency:'USD',title:'Other currency'},'requester');assert.equal((await call('/procurement/requests/'+foreign.id+'/submit','POST',{version:foreign.version,approverId:people.second.id},'requester')).status,409);
    await pool.query('UPDATE erp_users SET active=false WHERE id=$1',[people.second.id]);assert.equal((await call('/procurement/requests/'+request.id+'/recover-approver','POST',{version:request.version,approverId:people.approver.id,reason:'Approver unavailable'},'buyer')).status,409);
    policy=await applyAuthority({action:'limit',version:policy.version,approverId:people.approver.id,limitInr:'100',reason:'Authority increased'});request=await ok('/procurement/requests/'+request.id+'/recover-approver','POST',{version:request.version,approverId:people.approver.id,reason:'Approver unavailable'},'buyer');request=await ok('/procurement/requests/'+request.id+'/decide','POST',{version:request.version,decision:'APPROVED',reason:''},'approver');assert.equal(request.status,'APPROVED');
    assert.equal((await pool.query("SELECT count(*) FROM erp_audit_events WHERE action='request.authority.approved'")).rows[0].count,'4');const concurrent={action:'mode',version:policy.version,enabled:false,reason:'Return to previous process'},races=await Promise.all(['admin','secondAdmin'].map(actor=>call(path,'POST',concurrent,actor)));assert.deepEqual(races.map(r=>r.status).sort(),[201,409]);policy=races.find(r=>r.status===201).data;assert.equal(policy.enabled,true);const reviewer=policy.pending.proposedBy===people.admin.id?'secondAdmin':'admin';policy=await ok(path+'/'+policy.pending.id+'/decision','POST',{version:policy.version,decision:'APPROVED',reason:'Independent review'},reviewer);assert.equal(policy.enabled,false);
  } finally {if(app)await app.close();await pool.end();process.env.DATABASE_URL=originalUrl;await owner.query(`DROP SCHEMA "${schema}" CASCADE`);await owner.end();}
});
