import { ConflictException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { SupplierDuplicateResult } from '@erp/contracts';

type Candidate = { name:string; contactEmail?:string; phone?:string; duplicateReviewRef?:string };

export function supplierCandidatesOverlap(left:Candidate,right:Candidate) {
  const name=(value:string)=>value.trim().replace(/\s+/g,' ').toLocaleLowerCase('en');
  const email=(value?:string)=>(value||'').trim().toLocaleLowerCase('en');
  const phone=(value?:string)=>(value||'').replace(/[^0-9]/g,'');
  const compact=(value:string)=>/^[\x20-\x7e]+$/.test(value)?value.toLowerCase().replace(/[^a-z0-9]/g,''):'';
  const leftCompact=compact(left.name),rightCompact=compact(right.name);
  return name(left.name)===name(right.name)
    || (leftCompact.length>=4&&leftCompact===rightCompact)
    || (!!email(left.contactEmail) && email(left.contactEmail)===email(right.contactEmail))
    || (phone(left.phone).length>=7 && phone(left.phone)===phone(right.phone));
}

export async function findSupplierDuplicates(client:PoolClient,candidate:Candidate,excludeId?:string):Promise<SupplierDuplicateResult> {
  // Compact comparison is deliberately restricted to printable ASCII and at least four
  // letters/digits; other names retain the existing case/space equality check.
  const exact="lower(regexp_replace(btrim(name),'[[:space:]]+',' ','g'))=lower(regexp_replace(btrim($1::text),'[[:space:]]+',' ','g'))";
  const compact="((name COLLATE \"C\") !~ '[^ -~]' AND ($1::text COLLATE \"C\") !~ '[^ -~]' AND length(regexp_replace(lower($1::text COLLATE \"C\"),'[^a-z0-9]','','g'))>=4 AND regexp_replace(lower(name COLLATE \"C\"),'[^a-z0-9]','','g')=regexp_replace(lower($1::text COLLATE \"C\"),'[^a-z0-9]','','g'))";
  const email="($3::text<>'' AND lower(btrim(contact_email))=lower(btrim($3::text)))";
  const phone="(length(regexp_replace($4::text,'[^0-9]','','g'))>=7 AND regexp_replace(phone,'[^0-9]','','g')=regexp_replace($4::text,'[^0-9]','','g'))";
  const where=`(${exact} OR ${compact} OR ${email} OR ${phone}) AND ($2::uuid IS NULL OR id<>$2::uuid)`;
  const values=[candidate.name,excludeId||null,candidate.contactEmail||'',candidate.phone||''];
  const rows=await client.query<{code:string;name:string;active:boolean;nameExact:boolean;nameCompact:boolean;emailMatch:boolean;phoneMatch:boolean}>(`SELECT code,name,active,${exact} AS "nameExact",${compact} AS "nameCompact",${email} AS "emailMatch",${phone} AS "phoneMatch" FROM erp_suppliers WHERE ${where} ORDER BY code LIMIT 20`,values);
  const count=await client.query<{count:string}>(`SELECT count(*) FROM erp_suppliers WHERE ${where}`,values);
  return {total:Number(count.rows[0].count),matches:rows.rows.map(row=>({code:row.code,name:row.name,active:row.active,reasons:[...(row.nameExact?['NAME' as const]:row.nameCompact?['NORMALIZED_NAME' as const]:[]),...(row.emailMatch?['EMAIL' as const]:[]),...(row.phoneMatch?['PHONE' as const]:[])]}))};
}

// All application supplier creates and identity edits, including imports, use this lock.
// It serializes the check with subsequent inserts/updates in the same transaction.
export async function reviewSupplierDuplicates(client:PoolClient,candidate:Candidate,excludeId?:string) {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended('erp_supplier_duplicate_review',0))");
  const result=await findSupplierDuplicates(client,candidate,excludeId);
  if(result.total && !candidate.duplicateReviewRef) throw new ConflictException('Possible duplicate supplier. Review matches and provide a duplicate review reference before saving.');
  return result;
}
