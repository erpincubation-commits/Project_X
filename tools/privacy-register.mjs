// CRM-13: keep CRM privacy decisions independently of database backups and re-apply them to a restored database.
//   node tools/privacy-register.mjs export <new-file.json>
//   node tools/privacy-register.mjs replay <file.json> [--apply]     (dry run without --apply)
// The register holds record IDs, case states and ticket references, never record content. Store it protected and apart from backups.
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
const require=createRequire(import.meta.url);require('../apps/server/dist/config.js');
const {Pool}=require('pg'),{applyCrmPrivacy,crmSubjectTables}=require('../apps/server/dist/database/crm-privacy.js');
const [mode,file]=process.argv.slice(2),apply=process.argv.includes('--apply');
if(!['export','replay'].includes(mode)||!file){console.error('Usage: privacy-register.mjs export <new-file> | replay <file> [--apply]');process.exit(2);}
const checksum=body=>createHash('sha256').update(JSON.stringify(body)).digest('hex');
const caseFields=['id','subject_type','subject_id','kind','status','verification_ref','resolution_ref','legal_hold','version','created_by','created_at','received_on'];
class Refused extends Error {}
const pool=new Pool({connectionString:process.env.DATABASE_URL,connectionTimeoutMillis:5000});
try {
 const c=await pool.connect();
 try {
  if(mode==='export') {
   await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
   const cases=(await c.query(`SELECT id,subject_type,subject_id,kind,status,verification_ref,resolution_ref,legal_hold,version,created_by,to_jsonb(created_at) AS created_at,received_on::text FROM erp_privacy_cases WHERE subject_type IN ('crm_contact','crm_lead') ORDER BY created_at,id`)).rows;
   const subjects=[];
   for(const [type,table] of Object.entries(crmSubjectTables)) subjects.push(...(await c.query(`SELECT $1::text AS type,id,privacy_restricted AS restricted,privacy_minimised_at IS NOT NULL AS minimised FROM ${table} WHERE id::text IN (SELECT subject_id FROM erp_privacy_cases WHERE subject_type=$1) ORDER BY id`,[type])).rows);
   await c.query('COMMIT');
   const body={format:1,generatedAt:new Date().toISOString(),cases,subjects};
   writeFileSync(file,JSON.stringify({...body,checksum:checksum(body)},null,2),{flag:'wx',mode:0o600});
   console.log(JSON.stringify({exported:{cases:cases.length,subjects:subjects.length}}));
  } else {
   const {checksum:expected,...body}=JSON.parse(readFileSync(file,'utf8'));
   if(body.format!==1||expected!==checksum(body)) throw new Refused('The register file is damaged or has an unknown format.');
   const result={dryRun:!apply,casesRestored:0,restricted:0,minimised:0,absentSubjects:0,restrictedOnlyInRestore:0};
   await c.query('BEGIN');await c.query("SET LOCAL lock_timeout='10s'");
   for(const item of body.cases) {
    if(!(await c.query('SELECT 1 FROM erp_users WHERE id=$1',[item.created_by])).rowCount) throw new Refused('A case officer in the register does not exist in this database. Recover the account first; nothing was changed.');
    result.casesRestored+=(await c.query(`INSERT INTO erp_privacy_cases(${caseFields.join(',')}) VALUES(${caseFields.map((_,i)=>'$'+(i+1)).join(',')})
      ON CONFLICT(id) DO UPDATE SET status=EXCLUDED.status,resolution_ref=EXCLUDED.resolution_ref,legal_hold=EXCLUDED.legal_hold,version=EXCLUDED.version WHERE erp_privacy_cases.version<EXCLUDED.version`,caseFields.map(name=>item[name]))).rowCount;
   }
   for(const subject of body.subjects) {
    const table=crmSubjectTables[subject.type];if(!table) throw new Refused('The register names an unknown subject type.');
    const current=(await c.query(`SELECT privacy_restricted AS restricted,privacy_minimised_at IS NOT NULL AS minimised FROM ${table} WHERE id=$1 FOR UPDATE`,[subject.id])).rows[0];
    if(!current){result.absentSubjects++;continue;}
    const effect=subject.minimised&&!current.minimised?'MINIMISE':subject.restricted&&!current.restricted?'RESTRICT':null;
    // A release recorded after the backup is not replayed automatically: the stricter state is kept for an officer to review.
    if(!subject.restricted&&current.restricted) result.restrictedOnlyInRestore++;
    if(!effect) continue;
    const actor=body.cases.filter(item=>item.subject_type===subject.type&&item.subject_id===subject.id).at(-1)?.created_by;
    if(!actor) throw new Refused('A restricted subject has no case in the register.');
    await applyCrmPrivacy(c,subject.type,subject.id,effect,actor);
    result[effect==='MINIMISE'?'minimised':'restricted']++;
   }
   await c.query("INSERT INTO erp_audit_events(actor_id,action,entity_type,entity_id,changes) VALUES(NULL,'privacy.replayed','privacy','crm-register',$1)",[JSON.stringify(result)]);
   await c.query(apply?'COMMIT':'ROLLBACK');console.log(JSON.stringify(result,null,2));
  }
 }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
}catch(e){console.error(e instanceof Refused?e.message:`Privacy register ${mode} failed${e.code?' ('+String(e.code).replace(/[^A-Z0-9_]/gi,'')+')':''}. Check the file path, database access and schema version.`);process.exitCode=1;}finally{await pool.end();}
