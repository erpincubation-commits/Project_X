const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { Pool } = require('pg');
require('../dist/config.js');
const { migrate } = require('../dist/database/migrate.js');
const { digest, encryptSecret } = require('../dist/auth/crypto.js');

test('authority policy changes require an independent administrator and retain immutable decisions', async () => {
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
    const path='/procurement/request-authority';let policy=await ok(path,'GET',undefined,'admin');const proposal={action:'limit',version:policy.version,approverId:people.approver.id,limitInr:'100',reason:'Approved matrix update'};assert.equal((await call(path,'POST',proposal,'identity')).status,403);
    const proposalKey=randomUUID(),created=await Promise.all([1,2].map(()=>ok(path,'POST',proposal,'admin',proposalKey)));assert.deepEqual(created[0],created[1]);policy=created[0];const id=policy.pending.id;assert.equal(policy.approvers.find(a=>a.id===people.approver.id).limitInr,null);assert.equal(policy.version,1);assert.equal((await call(path,'POST',proposal,'secondAdmin')).status,409);
    const decisionPath=path+'/'+id+'/decision',decision={version:policy.version,decision:'APPROVED',reason:'Independent policy review'};assert.equal((await call(decisionPath,'POST',decision,'admin')).status,403);await assert.rejects(()=>pool.query("UPDATE erp_request_authority_proposals SET status='APPROVED',decided_by=$2,decision_reason='Self approval',decided_at=now() WHERE id=$1",[id,people.admin.id]),/check constraint/);assert.equal((await call(decisionPath,'POST',decision,'buyer')).status,403);assert.equal((await call(decisionPath,'POST',{...decision,version:2},'secondAdmin')).status,409);
    const decisionKey=randomUUID(),decisions=await Promise.all([1,2].map(()=>ok(decisionPath,'POST',decision,'secondAdmin',decisionKey)));assert.deepEqual(decisions[0],decisions[1]);policy=decisions[0];assert.equal(policy.pending,null);assert.equal(policy.version,2);assert.equal(policy.approvers.find(a=>a.id===people.approver.id).limitInr,'100.00');assert.equal((await call(decisionPath,'POST',decision,'secondAdmin')).status,409);await assert.rejects(()=>pool.query("UPDATE erp_request_authority_proposals SET decision_reason='altered' WHERE id=$1",[id]),/immutable/);await assert.rejects(()=>pool.query('DELETE FROM erp_request_authority_proposals WHERE id=$1',[id]),/retained/);
    policy=await ok(path,'POST',{action:'mode',version:policy.version,enabled:true,reason:'Propose enabling'},'admin');assert.equal(policy.enabled,false);const rejection={version:policy.version,decision:'REJECTED',reason:'Policy not ready'};policy=await ok(path+'/'+policy.pending.id+'/decision','POST',rejection,'secondAdmin');assert.equal(policy.enabled,false);assert.equal(policy.version,2);
    policy=await ok(path,'POST',{action:'mode',version:policy.version,enabled:true,reason:'Second proposal'},'admin');const cancelPath=path+'/'+policy.pending.id+'/decision';assert.equal((await call(cancelPath,'POST',{version:policy.version,decision:'CANCELLED',reason:'Cancel proposal'},'secondAdmin')).status,403);policy=await ok(cancelPath,'POST',{version:policy.version,decision:'CANCELLED',reason:'Cancel proposal'},'admin');assert.equal(policy.pending,null);assert.equal(policy.enabled,false);
    policy=await ok(path,'POST',{action:'mode',version:policy.version,enabled:true,reason:'Review race'},'admin');const racePath=path+'/'+policy.pending.id+'/decision',races=await Promise.all(['APPROVED','REJECTED'].map(decision=>call(racePath,'POST',{version:policy.version,decision,reason:'Concurrent review'},'secondAdmin')));assert.deepEqual(races.map(r=>r.status).sort(),[201,409]);policy=races.find(r=>r.status===201).data;assert.equal(policy.pending,null);
    const staleVersion=policy.version;policy=await ok(path,'POST',{action:'limit',version:staleVersion,approverId:people.second.id,limitInr:'250',reason:'New approver limit'},'admin');await pool.query("UPDATE erp_users SET role='reader' WHERE id=$1",[people.second.id]);const staleApproverPath=path+'/'+policy.pending.id+'/decision';assert.equal((await call(staleApproverPath,'POST',{version:staleVersion,decision:'APPROVED',reason:'Role changed'},'secondAdmin')).status,409);policy=await ok(staleApproverPath,'POST',{version:staleVersion,decision:'REJECTED',reason:'Role changed'},'secondAdmin');assert.equal(policy.pending,null);
    assert.equal((await pool.query("SELECT count(*) FROM erp_audit_events WHERE action='request.authority.proposed'")).rows[0].count,'5');
  } finally {if(app)await app.close();await pool.end();process.env.DATABASE_URL=originalUrl;await owner.query(`DROP SCHEMA "${schema}" CASCADE`);await owner.end();}
});
