const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { Pool } = require('pg');
require('../dist/config.js');
const { migrate } = require('../dist/database/migrate.js');
const { digest, encryptSecret } = require('../dist/auth/crypto.js');

test('automatic request assignment uses active independent approvers with sufficient configured authority', async () => {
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
    const path='/procurement/request-authority',supplier=await ok('/procurement/suppliers','POST',{code:'SUP',name:'Routing supplier'},'buyer'),item=await ok('/procurement/items','POST',{code:'ITEM',name:'Routing item',unit:'EA'},'buyer');const input={title:'Route request',justification:'Test automatic routing',currency:'INR',supplierId:supplier.id,lines:[{itemId:item.id,quantity:'2.5',estimatedUnitPrice:'40'}]};
    let policy=await ok(path,'GET',undefined,'admin'),request=await ok('/procurement/requests','POST',input,'requester');const auto='/procurement/requests/'+request.id+'/auto-submit';assert.equal((await call(auto,'POST',{version:request.version},'requester')).status,409);assert.equal((await call(auto,'POST',{version:request.version,approverId:people.second.id},'requester')).status,400);assert.equal((await call(auto,'POST',{version:request.version},'buyer')).status,403);
    policy=await applyAuthority({action:'mode',version:policy.version,enabled:true,reason:'Activate authority rules'});assert.equal((await call(auto,'POST',{version:request.version},'requester')).status,409);
    for(const [who,limit] of [['approver','99.99'],['second','100'],['third','100']])policy=await applyAuthority({action:'limit',version:policy.version,approverId:people[who].id,limitInr:limit,reason:'Approved routing authority'});
    assert.equal((await call(auto,'POST',{version:request.version+1},'requester')).status,409);const key=randomUUID(),retries=await Promise.all([1,2].map(()=>ok(auto,'POST',{version:request.version},'requester',key)));assert.deepEqual(retries[0],retries[1]);request=retries[0];assert.equal(request.status,'SUBMITTED');assert.equal(request.approverId,people.second.id);const history=await ok('/procurement/history/purchase_request/'+request.id,'GET',undefined,'requester');assert.ok(history.some(h=>h.action==='submitted'&&h.snapshot.context.automaticAssignment===true&&h.snapshot.context.authorityPolicyVersion===policy.version));
    let self=await ok('/procurement/requests','POST',{...input,title:'Self exclusion'},'second');self=await ok('/procurement/requests/'+self.id+'/auto-submit','POST',{version:self.version},'second');assert.equal(self.approverId,people.third.id);
    await pool.query('UPDATE erp_users SET active=false WHERE id=$1',[people.second.id]);let absent=await ok('/procurement/requests','POST',{...input,title:'Inactive excluded'},'requester');absent=await ok('/procurement/requests/'+absent.id+'/auto-submit','POST',{version:absent.version},'requester');assert.equal(absent.approverId,people.third.id);
    const foreign=await ok('/procurement/requests','POST',{...input,currency:'USD',title:'Other currency'},'requester');assert.equal((await call('/procurement/requests/'+foreign.id+'/auto-submit','POST',{version:foreign.version},'requester')).status,409);const tooLarge=await ok('/procurement/requests','POST',{...input,title:'No sufficient limit',lines:[{itemId:item.id,quantity:'1',estimatedUnitPrice:'100.0001'}]},'requester');assert.equal((await call('/procurement/requests/'+tooLarge.id+'/auto-submit','POST',{version:tooLarge.version},'requester')).status,409);assert.equal((await ok('/procurement/requests/'+tooLarge.id,'GET',undefined,'requester')).status,'DRAFT');
    const raced=await ok('/procurement/requests','POST',{...input,title:'Concurrent submit'},'requester');const operations=await Promise.all([call('/procurement/requests/'+raced.id+'/auto-submit','POST',{version:raced.version},'requester'),call('/procurement/requests/'+raced.id+'/submit','POST',{version:raced.version,approverId:people.third.id},'requester')]);assert.deepEqual(operations.map(r=>r.status).sort(),[201,409]);
  } finally {if(app)await app.close();await pool.end();process.env.DATABASE_URL=originalUrl;await owner.query(`DROP SCHEMA "${schema}" CASCADE`);await owner.end();}
});
