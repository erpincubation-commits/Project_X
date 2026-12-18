import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { rolePermissions, type User, type Permission, type Role, type SupplierInput, type SupplierUpdateInput, type SupplierQualificationInput, type SupplierQualificationDecision, type SupplierQualification, type ItemInput, type ItemUpdateInput, type ProcurementQuery, type PurchaseRequestInput, type PurchaseRequestUpdateInput, type SubmitRequestInput, type DecideRequestInput, type PurchaseRequest, type PurchaseRequestLine, type Supplier, type Item, type RecordHistory, type SupplierQuoteInput, type SupplierQuote, type WithdrawQuoteInput, type RecommendQuoteInput, type QuoteRecommendation, type ApprovalWorkloadRow, type ApprovalWorkload, type RequestAuthorityUpdate, type RequestAuthorityDecision, type RequestAuthorityPolicy, type ApproverAbsence, type ApproverAbsenceInput } from '@erp/contracts';
import { DatabaseService } from '../database/database.service';
import { AuthService, publicUser } from '../auth/auth.service';
import { findSupplierDuplicates, reviewSupplierDuplicates } from './supplier-duplicates';

type MasterKind = 'supplier' | 'item';
type HistoryKind = MasterKind | 'purchase_request';
const commonMaster = 'id,code,name,active,version,created_at AS "createdAt",updated_at AS "updatedAt"';
const supplierColumns = commonMaster + `,contact_email AS "contactEmail",phone,payment_terms_days AS "paymentTermsDays",coalesce((SELECT CASE WHEN q.valid_until<current_date THEN 'EXPIRED' ELSE q.status END FROM erp_supplier_qualifications q WHERE q.supplier_id=erp_suppliers.id),'NOT_RECORDED') AS "qualificationStatus",(SELECT q.valid_until::text FROM erp_supplier_qualifications q WHERE q.supplier_id=erp_suppliers.id) AS "qualificationValidUntil"`;
const itemColumns = commonMaster + ',description,unit,item_kind AS "itemKind",service_expense_account_id AS "serviceExpenseAccountId"';
const requestColumns = `r.id,r.number,r.title,r.justification,r.currency,r.needed_by::text AS "neededBy",r.supplier_id AS "supplierId",r.supplier_code AS "supplierCode",r.supplier_name AS "supplierName",r.supplier_version AS "supplierVersion",
  r.requester_id AS "requesterId",u.email AS "requesterEmail",r.approver_id AS "approverId",a.email AS "approverEmail",r.status,r.submitted_at AS "submittedAt",r.decided_at AS "decidedAt",r.decision_reason AS "decisionReason",r.version,r.created_at AS "createdAt",r.updated_at AS "updatedAt"`;
const requestJoins = 'erp_purchase_requests r JOIN erp_users u ON u.id=r.requester_id LEFT JOIN erp_users a ON a.id=r.approver_id';
const lineColumns = 'id,item_id AS "itemId",item_code AS "itemCode",item_name AS "itemName",item_version AS "itemVersion",unit,item_kind AS "itemKind",service_expense_account_id AS "serviceExpenseAccountId",quantity::text,estimated_unit_price::text AS "estimatedUnitPrice",(quantity*estimated_unit_price)::text AS "estimatedTotal"';

@Injectable()
export class ProcurementService {
  constructor(private readonly database: DatabaseService, private readonly auth: AuthService) {}
  private async read<T>(work: (client: PoolClient) => Promise<T>) {
    return this.database.transaction(async client => { await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY'); return work(client); });
  }

  private async actor(client: PoolClient, user: User, permission: Permission) {
    const account = (await client.query<{ id: string; email: string; role: Role; active: boolean }>('SELECT id,email,role,active FROM erp_users WHERE id=$1 FOR SHARE', [user.id])).rows[0];
    if (!account?.active || !rolePermissions[account.role]?.includes(permission)) throw new ForbiddenException('Your access changed. Sign in again.');
    return publicUser(account);
  }
  private async write<T>(user: User, key: string, operation: string, payload: unknown, permission: Permission, work: (client: PoolClient, current: User) => Promise<T>): Promise<T> {
    try {
      return await this.database.transaction(async client => {
        const current = await this.actor(client, user, permission);
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`procurement:${user.id}:${key}`]);
        const previous = (await client.query<{ operation: string; matches: boolean; response: T }>('SELECT operation,payload=$3::jsonb AS matches,response FROM erp_operations WHERE actor_id=$1 AND request_id=$2', [user.id, key, JSON.stringify(payload)])).rows[0];
        if (previous) {
          if (previous.operation !== operation || !previous.matches) throw new ConflictException('This retry key was used for a different operation. Refresh the record before making a new change.');
          return previous.response;
        }
        const result = await work(client, current);
        await client.query('INSERT INTO erp_operations(actor_id,request_id,operation,payload,response) VALUES($1,$2,$3,$4,$5)', [user.id,key,operation,JSON.stringify(payload),JSON.stringify(result)]);
        // Ensure first and retried responses have the same JSON representation (including timestamps).
        return JSON.parse(JSON.stringify(result)) as T;
      });
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw new ConflictException('This code or record version already exists. Refresh and try again.');
      if (['40P01','40001'].includes((error as { code?: string }).code || '')) throw new ConflictException('Another user changed related data. Refresh and retry with the same operation key.');
      throw error;
    }
  }
  private async history(client: PoolClient, user: User, kind: HistoryKind, record: { id: string; version: number }, action: string, context?:unknown) {
    await client.query('INSERT INTO erp_record_history(entity_type,entity_id,version,action,actor_id,snapshot) VALUES($1,$2,$3,$4,$5,$6)', [kind,record.id,record.version,action,user.id,JSON.stringify(context===undefined?record:{...record,context})]);
    await this.auth.audit(client,user.id,`${kind}.${action}`,record.id,{ version: record.version },kind);
  }
  private table(kind: MasterKind) { return kind === 'supplier' ? 'erp_suppliers' : 'erp_items'; }
  private columns(kind: MasterKind) { return kind === 'supplier' ? supplierColumns : itemColumns; }
  private async qualification(client:PoolClient,id:string) {
    const supplier=await client.query('SELECT 1 FROM erp_suppliers WHERE id=$1',[id]);
    if(!supplier.rowCount)throw new NotFoundException('Supplier not found.');
    return (await client.query<SupplierQualification>(`SELECT q.supplier_id AS "supplierId",q.registration_reference AS "registrationReference",q.evidence_reference AS "evidenceReference",q.valid_until::text AS "validUntil",q.status,coalesce(q.valid_until<current_date,false) AS expired,q.review_note AS "reviewNote",s.email AS "submittedByEmail",q.submitted_at AS "submittedAt",r.email AS "reviewedByEmail",q.reviewed_at AS "reviewedAt",q.version FROM erp_supplier_qualifications q JOIN erp_users s ON s.id=q.submitted_by LEFT JOIN erp_users r ON r.id=q.reviewed_by WHERE q.supplier_id=$1`,[id])).rows[0]||null;
  }
  async getSupplierQualification(id:string) {return this.read(async client=>{const supplier=(await client.query<Supplier>(`SELECT ${supplierColumns} FROM erp_suppliers WHERE id=$1`,[id])).rows[0];if(!supplier)throw new NotFoundException('Supplier not found.');return {supplier,qualification:await this.qualification(client,id)};});}
  async supplierQualificationHistory(id:string) {return this.read(async client=>{
    if(!(await client.query('SELECT 1 FROM erp_suppliers WHERE id=$1',[id])).rowCount)throw new NotFoundException('Supplier not found.');
    const entries=(await client.query<RecordHistory>(`SELECT h.id::text,h.version,h.action,h.actor_id AS "actorId",u.email AS "actorEmail",h.occurred_at AS "occurredAt",h.snapshot FROM erp_supplier_qualification_history h JOIN erp_users u ON u.id=h.actor_id WHERE h.supplier_id=$1 ORDER BY h.version DESC LIMIT 201`,[id])).rows;
    return {entries:entries.slice(0,200),truncated:entries.length>200};
  });}
  async submitSupplierQualification(user:User,id:string,input:SupplierQualificationInput,key:string) {
    return this.write(user,key,`supplier.qualification.submit:${id}`,input,'masters.manage',async client=>{
      const supplier=(await client.query('SELECT active FROM erp_suppliers WHERE id=$1 FOR UPDATE',[id])).rows[0];
      if(!supplier)throw new NotFoundException('Supplier not found.');
      if(!supplier.active)throw new ConflictException('Activate the supplier before submitting qualification.');
      if((await client.query<{expired:boolean}>('SELECT $1::date<current_date AS expired',[input.validUntil])).rows[0].expired)throw new ConflictException('The qualification expiry date has passed.');
      const previous=(await client.query<{version:number;status:string;expired:boolean}>('SELECT version,status,valid_until<current_date AS expired FROM erp_supplier_qualifications WHERE supplier_id=$1 FOR UPDATE',[id])).rows[0];
      if(previous?.status==='PENDING'&&!previous.expired)throw new ConflictException('A qualification is already awaiting review.');
      await client.query(`INSERT INTO erp_supplier_qualifications(supplier_id,registration_reference,evidence_reference,valid_until,status,submitted_by) VALUES($1,$2,$3,$4,'PENDING',$5) ON CONFLICT(supplier_id) DO UPDATE SET registration_reference=$2,evidence_reference=$3,valid_until=$4,status='PENDING',review_note=NULL,submitted_by=$5,submitted_at=now(),reviewed_by=NULL,reviewed_at=NULL,version=erp_supplier_qualifications.version+1`,[id,input.registrationReference,input.evidenceReference,input.validUntil,user.id]);
      const record=await this.qualification(client,id);
      await client.query('INSERT INTO erp_supplier_qualification_history(supplier_id,version,action,actor_id,snapshot) VALUES($1,$2,$3,$4,$5)',[id,record!.version,'SUBMITTED',user.id,JSON.stringify(record)]);
      await this.auth.audit(client,user.id,'supplier.qualification.submitted',id,{version:record!.version},'supplier');
      return record;
    });
  }
  async decideSupplierQualification(user:User,id:string,input:SupplierQualificationDecision,key:string) {
    return this.write(user,key,`supplier.qualification.decide:${id}`,input,'users.manage',async (client,current)=>{
      if(current.role!=='admin')throw new ForbiddenException('Only an administrator can review supplier qualification.');
      const supplier=(await client.query<{active:boolean}>('SELECT active FROM erp_suppliers WHERE id=$1 FOR UPDATE',[id])).rows[0];
      if(!supplier)throw new NotFoundException('Supplier not found.');
      const row=(await client.query<{version:number;status:string;submitted_by:string;expired:boolean}>('SELECT version,status,submitted_by,valid_until<current_date AS expired FROM erp_supplier_qualifications WHERE supplier_id=$1 FOR UPDATE',[id])).rows[0];
      if(!row)throw new NotFoundException('Supplier qualification not found.');
      if(row.status!=='PENDING'||row.version!==input.version)throw new ConflictException('This qualification changed. Refresh before reviewing.');
      if(row.submitted_by===user.id)throw new ForbiddenException('A different administrator must review this qualification.');
      if(input.approve&&!supplier.active)throw new ConflictException('Activate the supplier before approving qualification.');
      if(input.approve&&row.expired)throw new ConflictException('Expired qualification cannot be approved.');
      const status=input.approve?'APPROVED':'REJECTED';
      await client.query('UPDATE erp_supplier_qualifications SET status=$2,review_note=$3,reviewed_by=$4,reviewed_at=now(),version=version+1 WHERE supplier_id=$1',[id,status,input.note,user.id]);
      const record=await this.qualification(client,id);
      await client.query('INSERT INTO erp_supplier_qualification_history(supplier_id,version,action,actor_id,snapshot) VALUES($1,$2,$3,$4,$5)',[id,record!.version,status,user.id,JSON.stringify(record)]);
      await this.auth.audit(client,user.id,`supplier.qualification.${status.toLowerCase()}`,id,{version:record!.version},'supplier');
      return record;
    });
  }
  async findSupplierDuplicates(query:{name:string;excludeId?:string;contactEmail?:string;phone?:string}) {
    return this.read(client=>findSupplierDuplicates(client,query,query.excludeId));
  }
  private visibleSupplier(record: Supplier, user: User) {
    if (user.permissions.includes('masters.history')) return record;
    const { contactEmail, phone, qualificationStatus, qualificationValidUntil, ...publicFields } = record;
    return publicFields;
  }
  async listMasters(kind: MasterKind, user: User, query: ProcurementQuery & {contactStatus?:'ALL'|'MISSING_ANY'|'MISSING_BOTH';qualificationStatus?:'ALL'|'NOT_RECORDED'|'PENDING'|'APPROVED'|'REJECTED'|'EXPIRED'|'EXPIRING_30_DAYS'}) {
    if(kind==='supplier'&&query.contactStatus&&query.contactStatus!=='ALL'&&!user.permissions.includes('masters.history'))throw new ForbiddenException('Supplier contact quality is unavailable to your account.');
    if(kind==='supplier'&&query.qualificationStatus&&query.qualificationStatus!=='ALL'&&!user.permissions.includes('masters.history'))throw new ForbiddenException('Supplier qualification is unavailable to your account.');
    const values = [query.search, query.activeOnly === 'true', (query.page-1)*20];
    // strpos treats user input literally instead of interpreting SQL wildcard characters.
    let filter = 'WHERE ($1=\'\' OR strpos(lower(code || \' \' || name),lower($1))>0) AND (NOT $2 OR active)';
    if(kind==='supplier'&&query.contactStatus==='MISSING_ANY')filter+=" AND (btrim(contact_email)='' OR btrim(phone)='')";
    if(kind==='supplier'&&query.contactStatus==='MISSING_BOTH')filter+=" AND (btrim(contact_email)='' AND btrim(phone)='')";
    if(kind==='supplier'&&query.qualificationStatus==='NOT_RECORDED')filter+=' AND NOT EXISTS (SELECT 1 FROM erp_supplier_qualifications q WHERE q.supplier_id=erp_suppliers.id)';
    if(kind==='supplier'&&query.qualificationStatus==='EXPIRING_30_DAYS')filter+=" AND EXISTS (SELECT 1 FROM erp_supplier_qualifications q WHERE q.supplier_id=erp_suppliers.id AND q.status='APPROVED' AND q.valid_until BETWEEN current_date AND current_date+30)";
    if(kind==='supplier'&&query.qualificationStatus==='EXPIRED')filter+=' AND EXISTS (SELECT 1 FROM erp_supplier_qualifications q WHERE q.supplier_id=erp_suppliers.id AND q.valid_until<current_date)';
    if(kind==='supplier'&&['PENDING','APPROVED','REJECTED'].includes(query.qualificationStatus||''))filter+=` AND EXISTS (SELECT 1 FROM erp_supplier_qualifications q WHERE q.supplier_id=erp_suppliers.id AND q.status='${query.qualificationStatus}' AND q.valid_until>=current_date)`;
    const rows = await this.database.pool.query(`SELECT ${this.columns(kind)} FROM ${this.table(kind)} ${filter} ORDER BY code LIMIT 20 OFFSET $3`,values);
    const count = await this.database.pool.query(`SELECT count(*) FROM ${this.table(kind)} ${filter}`, values.slice(0,2));
    return { items: kind === 'supplier' ? rows.rows.map(row => this.visibleSupplier(row,user)) : rows.rows, total: Number(count.rows[0].count), page: query.page, pageSize: 20 };
  }
  async createMaster(kind: MasterKind, user: User, input: SupplierInput | ItemInput, key: string) {
    return this.write(user,key,`${kind}.create`,input,'masters.manage',async (client,current) => {
      const id = randomUUID();
      let duplicateReview: {reference:string;matchCount:number;matchedCodes:string[];matchReasons:{code:string;reasons:string[]}[]}|undefined;
      if (kind === 'supplier') {
        const value = input as SupplierInput;
        const matches=await reviewSupplierDuplicates(client,value);
        if(matches.total)duplicateReview={reference:value.duplicateReviewRef,matchCount:matches.total,matchedCodes:matches.matches.map(match=>match.code),matchReasons:matches.matches.map(match=>({code:match.code,reasons:match.reasons||[]}))};
        await client.query('INSERT INTO erp_suppliers(id,code,name,contact_email,phone,payment_terms_days,active,created_by,updated_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$8)',[id,value.code,value.name,value.contactEmail,value.phone,value.paymentTermsDays,value.active,user.id]);
      } else {
        const value = input as ItemInput;
        if(value.itemKind==='SERVICE'&&!current.permissions.includes('books.read'))throw new ForbiddenException('An administrator must configure service expense accounts.');
        if(value.serviceExpenseAccountId&&!(await client.query("SELECT 1 FROM erp_accounts WHERE id=$1 AND active AND type='EXPENSE' AND control IS NULL FOR SHARE",[value.serviceExpenseAccountId])).rowCount)throw new ConflictException('Choose an active non-control expense account.');
        await client.query('INSERT INTO erp_items(id,code,name,description,unit,active,created_by,updated_by,item_kind,service_expense_account_id) VALUES($1,$2,$3,$4,$5,$6,$7,$7,$8,$9)',[id,value.code,value.name,value.description,value.unit,value.active,user.id,value.itemKind,value.serviceExpenseAccountId]);
      }
      const record = (await client.query<Supplier | Item>(`SELECT ${this.columns(kind)} FROM ${this.table(kind)} WHERE id=$1`,[id])).rows[0];
      await this.history(client,user,kind,record,'created',duplicateReview?{duplicateReview}:undefined);
      if(duplicateReview)await this.auth.audit(client,user.id,'supplier.duplicate_review',id,duplicateReview,'supplier');
      return record;
    });
  }
  async updateMaster(kind: MasterKind, user: User, id: string, input: SupplierUpdateInput | ItemUpdateInput, key: string) {
    return this.write(user,key,`${kind}.update:${id}`,input,'masters.manage',async (client,current) => {
      const before = (await client.query(`SELECT version${kind==='supplier'?',privacy_restricted,name,contact_email,phone,active':''} FROM ${this.table(kind)} WHERE id=$1 FOR UPDATE`,[id])).rows[0];
      if (!before) throw new NotFoundException('Record not found.');
      if (input.active && before.privacy_restricted) throw new ConflictException('Release the supplier privacy restriction before reactivating it.');
      if (before.version !== input.version) throw new ConflictException('This record was changed by another user. Refresh it before editing.');
      let duplicateReview: {reference:string;matchCount:number;matchedCodes:string[];matchReasons:{code:string;reasons:string[]}[]}|undefined;
      let deactivation: {reason:string;reviewConfirmed:true}|undefined;
      if (kind === 'supplier') {
        const value = input as SupplierUpdateInput;
        const identityChanged=value.name!==before.name||value.contactEmail!==before.contact_email||value.phone!==before.phone;
        if(identityChanged&&(await client.query("SELECT 1 FROM erp_supplier_qualifications WHERE supplier_id=$1 AND status='PENDING'",[id])).rowCount)throw new ConflictException('A qualification is awaiting review. Ask an independent administrator to reject it before changing the supplier name or contact details, then submit updated evidence.');
        if(before.active&&!value.active){if(value.deactivationReason.trim().length<3||!value.deactivationReviewConfirmed)throw new ConflictException('Enter a deactivation reason and confirm the supplier activity review.');deactivation={reason:value.deactivationReason,reviewConfirmed:true};}
        if(value.name!==before.name||value.contactEmail!==before.contact_email||value.phone!==before.phone||(value.active&&!before.active)){
          const matches=await reviewSupplierDuplicates(client,value,id);
          if(matches.total)duplicateReview={reference:value.duplicateReviewRef,matchCount:matches.total,matchedCodes:matches.matches.map(match=>match.code),matchReasons:matches.matches.map(match=>({code:match.code,reasons:match.reasons||[]}))};
        }
        await client.query('UPDATE erp_suppliers SET name=$2,contact_email=$3,phone=$4,payment_terms_days=$5,active=$6,version=version+1,updated_at=now(),updated_by=$7 WHERE id=$1',[id,value.name,value.contactEmail,value.phone,value.paymentTermsDays,value.active,user.id]);
        if(identityChanged){
          const reopened=await client.query("UPDATE erp_supplier_qualifications SET status='PENDING',review_note=NULL,submitted_by=$2,submitted_at=now(),reviewed_by=NULL,reviewed_at=NULL,version=version+1 WHERE supplier_id=$1 AND status='APPROVED' RETURNING version",[id,user.id]);
          if(reopened.rowCount){const record=await this.qualification(client,id);await client.query('INSERT INTO erp_supplier_qualification_history(supplier_id,version,action,actor_id,snapshot) VALUES($1,$2,$3,$4,$5)',[id,record!.version,'SUBMITTED',user.id,JSON.stringify({...record,reason:value.name!==before.name?'supplier_name_changed':'supplier_contact_changed',previousSupplierName:before.name,currentSupplierName:value.name})]);await this.auth.audit(client,user.id,'supplier.qualification.change_review_required',id,{version:record!.version,nameChanged:value.name!==before.name,contactChanged:value.contactEmail!==before.contact_email||value.phone!==before.phone},'supplier');}
        }
      } else {
        const value = input as ItemUpdateInput;
        const existing = (await client.query('SELECT unit,item_kind,service_expense_account_id FROM erp_items WHERE id=$1',[id])).rows[0];
        if(existing.item_kind!==value.itemKind)throw new ConflictException('Item type cannot be changed. Create a separate item.');
        if(value.itemKind==='SERVICE'&&value.serviceExpenseAccountId!==existing.service_expense_account_id&&!current.permissions.includes('books.read'))throw new ForbiddenException('An administrator must configure service expense accounts.');
        if(value.serviceExpenseAccountId&&!(await client.query("SELECT 1 FROM erp_accounts WHERE id=$1 AND active AND type='EXPENSE' AND control IS NULL FOR SHARE",[value.serviceExpenseAccountId])).rowCount)throw new ConflictException('Choose an active non-control expense account.');
        if(existing.unit!==value.unit && ((await client.query('SELECT 1 FROM erp_stock_entries WHERE item_id=$1 LIMIT 1',[id])).rowCount || (await client.query('SELECT 1 FROM erp_order_lines WHERE item_id=$1 LIMIT 1',[id])).rowCount)) throw new ConflictException('The unit cannot change after stock movements exist. Create a new item for another unit.');
        if(!value.active && (await client.query('SELECT 1 FROM erp_stock_balances WHERE item_id=$1 AND quantity>0 LIMIT 1',[id])).rowCount) throw new ConflictException('Consume or transfer out stock before deactivating this item.');
        await client.query('UPDATE erp_items SET name=$2,description=$3,unit=$4,active=$5,version=version+1,updated_at=now(),updated_by=$6,service_expense_account_id=$7 WHERE id=$1',[id,value.name,value.description,value.unit,value.active,user.id,value.serviceExpenseAccountId]);
      }
      const record = (await client.query<Supplier | Item>(`SELECT ${this.columns(kind)} FROM ${this.table(kind)} WHERE id=$1`,[id])).rows[0];
      await this.history(client,user,kind,record,'updated',duplicateReview||deactivation?{...(duplicateReview?{duplicateReview}:{}),...(deactivation?{deactivation}:{})}:undefined);
      if(duplicateReview)await this.auth.audit(client,user.id,'supplier.duplicate_review',id,duplicateReview,'supplier');
      if(deactivation)await this.auth.audit(client,user.id,'supplier.deactivated',id,deactivation,'supplier');
      return record;
    });
  }
  private scope(user: User) { return user.permissions.includes('requests.read.all') ? '($1::uuid IS NOT NULL)' : '(r.requester_id=$1 OR r.approver_id=$1)'; }
  private async request(client: Pick<PoolClient,'query'>, id: string, user?: User): Promise<PurchaseRequest> {
    const record = (await client.query<PurchaseRequest>(`SELECT ${requestColumns} FROM ${requestJoins} WHERE r.id=$2 AND ${user ? this.scope(user) : '($1::uuid IS NULL)'}`,[user?.id || null,id])).rows[0];
    if (!record) throw new NotFoundException('Purchase request not found or unavailable to your account.');
    record.lines = (await client.query<PurchaseRequestLine>(`SELECT ${lineColumns} FROM erp_purchase_request_lines WHERE request_id=$1 ORDER BY line_no`,[id])).rows;
    record.estimatedTotal = (await client.query<{ total: string }>('SELECT coalesce(sum(quantity*estimated_unit_price),0)::text AS total FROM erp_purchase_request_lines WHERE request_id=$1',[id])).rows[0].total;
    return record;
  }
  async getRequest(user: User, id: string) { return this.read(client=>this.request(client,id,user)); }
  private async quote(client: PoolClient,id:string):Promise<SupplierQuote> {
    const row=(await client.query<SupplierQuote>(`SELECT q.id,q.request_id AS "requestId",q.request_version AS "requestVersion",q.supplier_id AS "supplierId",q.supplier_code AS "supplierCode",q.supplier_name AS "supplierName",q.reference,q.valid_until::text AS "validUntil",coalesce(q.valid_until<current_date,false) AS expired,w.withdrawn_at AS "withdrawnAt",u.email AS "withdrawnByEmail",w.reason AS "withdrawalReason",q.currency,q.created_at AS "createdAt" FROM erp_supplier_quotes q LEFT JOIN erp_supplier_quote_withdrawals w ON w.quote_id=q.id LEFT JOIN erp_users u ON u.id=w.withdrawn_by WHERE q.id=$1`,[id])).rows[0];
    if(!row) throw new NotFoundException('Quotation not found.');
    row.lines=(await client.query('SELECT request_line_id AS "requestLineId",item_code AS "itemCode",item_name AS "itemName",unit,quantity::text,unit_price::text AS "unitPrice" FROM erp_supplier_quote_lines WHERE quote_id=$1 ORDER BY item_code,request_line_id',[id])).rows;
    row.total=(await client.query<{total:string}>('SELECT coalesce(sum(quantity*unit_price),0)::text AS total FROM erp_supplier_quote_lines WHERE quote_id=$1',[id])).rows[0].total;
    return row;
  }
  async listQuotes(requestId:string) {
    return this.read(async client=>{const rows=await client.query('SELECT id FROM erp_supplier_quotes WHERE request_id=$1 ORDER BY created_at DESC,id DESC LIMIT 100',[requestId]);return Promise.all(rows.rows.map(row=>this.quote(client,row.id)));});
  }
  async listQuoteRecommendations(requestId:string):Promise<QuoteRecommendation[]> {
    return this.read(async client=>(await client.query<QuoteRecommendation>(`SELECT r.id,r.request_id AS "requestId",r.quote_id AS "quoteId",q.supplier_code AS "supplierCode",q.supplier_name AS "supplierName",q.reference,r.reason,u.email AS "recommendedByEmail",r.recommended_at AS "recommendedAt",coalesce(q.valid_until<current_date,false) AS expired,w.withdrawn_at AS "withdrawnAt",s.active AS "supplierActive" FROM erp_quote_recommendations r JOIN erp_supplier_quotes q ON q.id=r.quote_id JOIN erp_users u ON u.id=r.recommended_by JOIN erp_suppliers s ON s.id=q.supplier_id LEFT JOIN erp_supplier_quote_withdrawals w ON w.quote_id=q.id WHERE r.request_id=$1 ORDER BY r.sequence DESC LIMIT 100`,[requestId])).rows);
  }
  async recommendQuote(user:User,id:string,input:RecommendQuoteInput,key:string) {
    return this.write(user,key,`quote.recommend:${id}`,input,'orders.manage',async client=>{
      const initial=(await client.query('SELECT request_id FROM erp_supplier_quotes WHERE id=$1',[id])).rows[0];
      if(!initial)throw new NotFoundException('Quotation not found.');
      const request=await this.lockRequest(client,user,initial.request_id,input.requestVersion);
      if(request.status!=='APPROVED')throw new ConflictException('Only approved requests can be recommended for sourcing.');
      const quote=(await client.query(`SELECT q.id,q.request_id,q.request_version,q.supplier_id,coalesce(q.valid_until<current_date,false) AS expired FROM erp_supplier_quotes q WHERE q.id=$1 FOR UPDATE`,[id])).rows[0];
      if(!quote||quote.request_id!==request.id)throw new ConflictException('Quotation changed. Refresh and retry.');
      if(quote.request_version!==request.version)throw new ConflictException('Quotation does not match the current request version.');
      if(quote.expired||(await client.query('SELECT 1 FROM erp_supplier_quote_withdrawals WHERE quote_id=$1',[id])).rowCount)throw new ConflictException('Choose an unexpired, active quotation.');
      if(!(await client.query('SELECT 1 FROM erp_suppliers WHERE id=$1 AND active FOR SHARE',[quote.supplier_id])).rowCount)throw new ConflictException('Choose a quotation from an active supplier.');
      if((await client.query('SELECT 1 FROM erp_purchase_orders WHERE request_id=$1',[request.id])).rowCount)throw new ConflictException('This request already has an order.');
      const recommendationId=randomUUID();
      await client.query('INSERT INTO erp_quote_recommendations(id,request_id,quote_id,reason,recommended_by) VALUES($1,$2,$3,$4,$5)',[recommendationId,request.id,id,input.reason,user.id]);
      await this.auth.audit(client,user.id,'supplier_quote.recommended',id,{requestId:request.id,recommendationId},'supplier_quote');
      return (await client.query<QuoteRecommendation>(`SELECT r.id,r.request_id AS "requestId",r.quote_id AS "quoteId",q.supplier_code AS "supplierCode",q.supplier_name AS "supplierName",q.reference,r.reason,u.email AS "recommendedByEmail",r.recommended_at AS "recommendedAt",coalesce(q.valid_until<current_date,false) AS expired,w.withdrawn_at AS "withdrawnAt",s.active AS "supplierActive" FROM erp_quote_recommendations r JOIN erp_supplier_quotes q ON q.id=r.quote_id JOIN erp_users u ON u.id=r.recommended_by JOIN erp_suppliers s ON s.id=q.supplier_id LEFT JOIN erp_supplier_quote_withdrawals w ON w.quote_id=q.id WHERE r.id=$1`,[recommendationId])).rows[0];
    });
  }
  async createQuote(user:User,input:SupplierQuoteInput,key:string) {
    return this.write(user,key,'quote.create',input,'orders.manage',async client=>{
      const request=await this.lockRequest(client,user,input.requestId,input.requestVersion);
      if(request.status!=='APPROVED') throw new ConflictException('Select an approved purchase request.');
      const supplier=(await client.query('SELECT id,code,name,active FROM erp_suppliers WHERE id=$1 FOR SHARE',[input.supplierId])).rows[0];
      if(!supplier?.active) throw new ConflictException('Select an active supplier.');
      if(input.lines.length!==request.lines.length || request.lines.some(line=>!input.lines.some(value=>value.requestLineId===line.id))) throw new ConflictException('Provide a price for every request line.');
      const id=randomUUID();
      await client.query('INSERT INTO erp_supplier_quotes(id,request_id,request_version,supplier_id,supplier_code,supplier_name,reference,valid_until,currency,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',[id,request.id,request.version,supplier.id,supplier.code,supplier.name,input.reference,input.validUntil,request.currency,user.id]);
      for(const line of request.lines) await client.query('INSERT INTO erp_supplier_quote_lines(quote_id,request_line_id,item_code,item_name,unit,quantity,unit_price) VALUES($1,$2,$3,$4,$5,$6,$7)',[id,line.id,line.itemCode,line.itemName,line.unit,line.quantity,input.lines.find(value=>value.requestLineId===line.id)!.unitPrice]);
      const record=await this.quote(client,id);await this.auth.audit(client,user.id,'supplier_quote.created',id,{requestId:request.id},'supplier_quote');return record;
    });
  }
  async withdrawQuote(user:User,id:string,input:WithdrawQuoteInput,key:string) {
    return this.write(user,key,`quote.withdraw:${id}`,input,'orders.manage',async client=>{
      const quote=(await client.query('SELECT id,request_id FROM erp_supplier_quotes WHERE id=$1 FOR UPDATE',[id])).rows[0];
      if(!quote) throw new NotFoundException('Quotation not found.');
      if((await client.query('SELECT 1 FROM erp_supplier_quote_withdrawals WHERE quote_id=$1',[id])).rowCount) throw new ConflictException('This quotation has already been withdrawn.');
      await client.query('INSERT INTO erp_supplier_quote_withdrawals(quote_id,reason,withdrawn_by) VALUES($1,$2,$3)',[id,input.reason,user.id]);
      await this.auth.audit(client,user.id,'supplier_quote.withdrawn',id,{requestId:quote.request_id},'supplier_quote');
      return this.quote(client,id);
    });
  }
  async requestOverview(user: User) {
    const result=await this.database.pool.query(`SELECT count(*)::int AS total,
      count(*) FILTER (WHERE r.status='DRAFT')::int AS draft,
      count(*) FILTER (WHERE r.status='SUBMITTED')::int AS submitted,
      count(*) FILTER (WHERE r.status='APPROVED')::int AS approved,
      count(*) FILTER (WHERE r.status='REJECTED')::int AS rejected,
      count(*) FILTER (WHERE r.status='SUBMITTED' AND r.approver_id=$1)::int AS "assignedToMe"
      FROM erp_purchase_requests r WHERE ${this.scope(user)}`,[user.id]);
    return result.rows[0];
  }
  async approvalCycles(query:{from:string;to:string;page:number}){
    return this.completedApprovalCycles(query);
  }
  async approvalHolding(query:{from:string;to:string;page:number}){
    return this.read(async c=>{
      const source=`WITH events AS (
        SELECT id,entity_id,version,action,occurred_at,snapshot,
          lead(occurred_at) OVER w AS ended_at,lead(action) OVER w AS end_action
        FROM erp_record_history WHERE entity_type='purchase_request' AND action IN ('submitted','reassigned','approval_handoff','approved','rejected','withdrawn')
        WINDOW w AS (PARTITION BY entity_id ORDER BY version)
      ), intervals AS (
        SELECT * FROM events WHERE action IN ('submitted','reassigned','approval_handoff') AND ended_at IS NOT NULL
          AND (ended_at AT TIME ZONE 'UTC')>=$1::date AND (ended_at AT TIME ZONE 'UTC')<($2::date+1)
      )`;
      const total=Number((await c.query(`${source} SELECT count(*) FROM intervals`,[query.from,query.to])).rows[0].count);
      const items=(await c.query(`${source} SELECT id::text AS "historyId",snapshot->>'number' AS number,snapshot->>'approverEmail' AS "approverEmail",occurred_at AS "startedAt",ended_at AS "endedAt",end_action AS "endAction",round((extract(epoch FROM ended_at-occurred_at)/3600)::numeric,2)::text AS "elapsedHours" FROM intervals ORDER BY ended_at DESC,id DESC LIMIT 20 OFFSET $3`,[query.from,query.to,(query.page-1)*20])).rows;
      return {...query,items,total,pageSize:20};
    });
  }
  private async completedApprovalCycles(query:{from:string;to:string;page:number}){
    return this.read(async c=>{
      const filter="entity_type='purchase_request' AND action IN ('approved','rejected') AND snapshot->>'submittedAt' IS NOT NULL AND snapshot->>'decidedAt' IS NOT NULL AND ((snapshot->>'decidedAt')::timestamptz AT TIME ZONE 'UTC')>=$1::date AND ((snapshot->>'decidedAt')::timestamptz AT TIME ZONE 'UTC')<($2::date+1)";
      const total=Number((await c.query(`SELECT count(*) FROM erp_record_history WHERE ${filter}`,[query.from,query.to])).rows[0].count);
      const items=(await c.query(`SELECT id::text AS "historyId",entity_id AS "requestId",snapshot->>'number' AS number,version,CASE WHEN action='approved' THEN 'APPROVED' ELSE 'REJECTED' END AS decision,snapshot->>'approverEmail' AS "approverEmail",snapshot->>'submittedAt' AS "submittedAt",snapshot->>'decidedAt' AS "decidedAt",round((extract(epoch FROM ((snapshot->>'decidedAt')::timestamptz-(snapshot->>'submittedAt')::timestamptz))/3600)::numeric,2)::text AS "elapsedHours" FROM erp_record_history WHERE ${filter} ORDER BY (snapshot->>'decidedAt')::timestamptz DESC,id DESC LIMIT 20 OFFSET $3`,[query.from,query.to,(query.page-1)*20])).rows;
      return {...query,items,total,pageSize:20};
    });
  }
  async approvalWorkload(query:{page:number}):Promise<ApprovalWorkload> {
    return this.read(async client=> {
      const activity=`WITH activity AS (
        SELECT approver_id,
          count(*) FILTER (WHERE status='SUBMITTED')::int AS pending,
          count(*) FILTER (WHERE status='SUBMITTED' AND submitted_at<=now()-interval '24 hours')::int AS "pending24Hours",
          count(*) FILTER (WHERE status='SUBMITTED' AND submitted_at<=now()-interval '72 hours')::int AS "pending72Hours",
          min(submitted_at) FILTER (WHERE status='SUBMITTED') AS "oldestPendingAt",
          count(*) FILTER (WHERE status IN ('APPROVED','REJECTED') AND decided_at>=now()-interval '30 days')::int AS "decided30Days",
          round(avg(extract(epoch from decided_at-submitted_at)/3600) FILTER (WHERE status IN ('APPROVED','REJECTED') AND decided_at>=now()-interval '30 days'),1)::text AS "averageDecisionHours"
        FROM erp_purchase_requests
        WHERE approver_id IS NOT NULL AND (status='SUBMITTED' OR (status IN ('APPROVED','REJECTED') AND decided_at>=now()-interval '30 days'))
        GROUP BY approver_id
      )`;
      const from=`FROM activity a JOIN erp_users u ON u.id=a.approver_id`;
      const count=await client.query<{total:number}>(`${activity} SELECT count(*)::int AS total ${from}`);
      const rows=await client.query<ApprovalWorkloadRow>(`${activity} SELECT u.id AS "approverId",u.email AS "approverEmail",u.active,a.pending,a."pending24Hours",a."pending72Hours",a."oldestPendingAt",a."decided30Days",a."averageDecisionHours" ${from} ORDER BY a.pending DESC,a."pending72Hours" DESC,u.email,u.id LIMIT 20 OFFSET $1`,[(query.page-1)*20]);
      const asOf=await client.query<{asOf:string}>('SELECT now() AS "asOf"');
      return {items:rows.rows,total:count.rows[0].total,page:query.page,pageSize:20,asOf:asOf.rows[0].asOf};
    });
  }
  async listRequests(user: User, query: ProcurementQuery) {
    // Only use the latest retained assignment event. If it does not name the current
    // assignee, the age is unknown; never silently use an older assignment.
    const assignment=`(SELECT CASE WHEN h.snapshot->>'approverId'=r.approver_id::text THEN h.occurred_at ELSE NULL END FROM erp_record_history h WHERE h.entity_type='purchase_request' AND h.entity_id=r.id AND h.action IN ('submitted','reassigned','approval_handoff') ORDER BY h.version DESC LIMIT 1)`;
    const filter = `WHERE ${this.scope(user)} AND ($2='ALL' OR r.status=$2) AND ($3='' OR strpos(lower(r.number || ' ' || r.title),lower($3))>0) AND (NOT $4::boolean OR (r.status='SUBMITTED' AND r.approver_id=$1)) AND ($5::int=0 OR (r.status='SUBMITTED' AND r.submitted_at<=now()-($5::int * interval '1 hour'))) AND ($6::int=0 OR (r.status='SUBMITTED' AND ${assignment}<=now()-($6::int * interval '1 hour')))`;
    const values = [user.id,query.status,query.search,query.assignedOnly==='true',query.pendingHours,query.assignmentHours,(query.page-1)*20];
    return this.read(async client=> {
      const ordering=query.assignedOnly==='true'?'r.submitted_at ASC,r.id ASC':'r.created_at DESC,r.id DESC';
      const rows = await client.query<{id:string;assignmentStartedAt:string|null}>(`SELECT r.id,CASE WHEN r.status='SUBMITTED' THEN ${assignment} ELSE NULL END AS "assignmentStartedAt" FROM ${requestJoins} ${filter} ORDER BY ${ordering} LIMIT 20 OFFSET $7`,values);
      const count = await client.query(`SELECT count(*) FROM ${requestJoins} ${filter}`,values.slice(0,6));
      const items = await Promise.all(rows.rows.map(async row=>({...await this.request(client,row.id,user),assignmentStartedAt:row.assignmentStartedAt})));
      return { items, total:Number(count.rows[0].count), page:query.page, pageSize:20 };
    });
  }
  private async authorityPolicy(client:PoolClient):Promise<RequestAuthorityPolicy>{const policy=(await client.query<{enabled:boolean;version:number}>('SELECT enabled,version FROM erp_request_authority_policy WHERE id=1')).rows[0];const approvers=(await client.query(`SELECT u.id,u.email,u.active,l.limit_inr::text AS "limitInr" FROM erp_users u LEFT JOIN erp_request_approver_limits l ON l.user_id=u.id WHERE u.role='business_approver' ORDER BY u.email,u.id`)).rows;const pending=(await client.query(`SELECT p.id,p.policy_version AS "policyVersion",p.payload,p.proposed_by AS "proposedBy",u.email AS "proposedByEmail",p.proposed_at AS "proposedAt" FROM erp_request_authority_proposals p JOIN erp_users u ON u.id=p.proposed_by WHERE p.status='PENDING'`)).rows[0]??null;return {...policy,approvers,pending};}
  async getRequestAuthority(user:User){if(user.role!=='admin')throw new ForbiddenException('Only an administrator may view request authority settings.');return this.read(client=>this.authorityPolicy(client));}
  async updateRequestAuthority(user:User,input:RequestAuthorityUpdate,key:string){return this.write(user,key,'request.authority.propose',input,'users.manage',async(client,current)=>{
   if(current.role!=='admin')throw new ForbiddenException('Only an administrator may propose request authority changes.');const policy=(await client.query<{enabled:boolean;version:number}>('SELECT enabled,version FROM erp_request_authority_policy WHERE id=1 FOR UPDATE')).rows[0];if(policy.version!==input.version)throw new ConflictException('Authority settings changed. Refresh before proposing.');
   if((await client.query("SELECT 1 FROM erp_request_authority_proposals WHERE status='PENDING'")).rowCount)throw new ConflictException('An authority change is already awaiting review.');
   if(input.action==='mode'&&input.enabled===policy.enabled)throw new ConflictException('Choose a different enforcement setting.');
   if(input.action==='limit'){const approver=(await client.query('SELECT role FROM erp_users WHERE id=$1 FOR SHARE',[input.approverId])).rows[0];if(approver?.role!=='business_approver')throw new ConflictException('Choose a business approver.');}
   const proposalId=randomUUID();await client.query('INSERT INTO erp_request_authority_proposals(id,policy_version,payload,proposed_by) VALUES($1,$2,$3,$4)',[proposalId,policy.version,JSON.stringify(input),user.id]);await this.auth.audit(client,user.id,'request.authority.proposed',proposalId,{change:input},'procurement_policy');return this.authorityPolicy(client);
  });}
  async decideRequestAuthority(user:User,id:string,input:RequestAuthorityDecision,key:string){return this.write(user,key,`request.authority.decide:${id}`,input,'users.manage',async(client,current)=>{
   if(current.role!=='admin')throw new ForbiddenException('Only an administrator may review request authority changes.');const policy=(await client.query<{enabled:boolean;version:number}>('SELECT enabled,version FROM erp_request_authority_policy WHERE id=1 FOR UPDATE')).rows[0];
   const proposal=(await client.query<{policy_version:number;payload:RequestAuthorityUpdate;proposed_by:string;status:string}>('SELECT policy_version,payload,proposed_by,status FROM erp_request_authority_proposals WHERE id=$1 FOR UPDATE',[id])).rows[0];if(!proposal)throw new NotFoundException('Authority proposal not found.');if(proposal.status!=='PENDING'||proposal.policy_version!==input.version||policy.version!==input.version)throw new ConflictException('Authority proposal or policy changed. Refresh before reviewing.');
   if(input.decision==='CANCELLED'){if(proposal.proposed_by!==user.id)throw new ForbiddenException('Only the proposing administrator may cancel this proposal.');}else if(proposal.proposed_by===user.id)throw new ForbiddenException('A different administrator must review this proposal.');
   let previous:unknown=null;if(input.decision==='APPROVED'){const change=proposal.payload;if(change.action==='mode'){previous=policy.enabled;if(policy.enabled===change.enabled)throw new ConflictException('Authority enforcement already has that setting.');await client.query('UPDATE erp_request_authority_policy SET enabled=$1,version=version+1 WHERE id=1',[change.enabled]);}else{const approver=(await client.query('SELECT role FROM erp_users WHERE id=$1 FOR SHARE',[change.approverId])).rows[0];if(approver?.role!=='business_approver')throw new ConflictException('The proposed account is no longer a business approver. Reject or cancel this proposal.');previous=(await client.query('SELECT limit_inr::text AS value FROM erp_request_approver_limits WHERE user_id=$1',[change.approverId])).rows[0]?.value??null;if(change.limitInr===null)await client.query('DELETE FROM erp_request_approver_limits WHERE user_id=$1',[change.approverId]);else await client.query('INSERT INTO erp_request_approver_limits(user_id,limit_inr) VALUES($1,$2) ON CONFLICT(user_id) DO UPDATE SET limit_inr=EXCLUDED.limit_inr',[change.approverId,change.limitInr]);await client.query('UPDATE erp_request_authority_policy SET version=version+1 WHERE id=1');}}
   await client.query('UPDATE erp_request_authority_proposals SET status=$2,decided_by=$3,decision_reason=$4,decided_at=now() WHERE id=$1',[id,input.decision,user.id,input.reason]);await this.auth.audit(client,user.id,`request.authority.${input.decision.toLowerCase()}`,id,{proposedBy:proposal.proposed_by,change:proposal.payload,previous,reason:input.reason},'procurement_policy');return this.authorityPolicy(client);
  });}
  private async checkRequestAuthority(client:PoolClient,record:PurchaseRequest,approverId:string){const policy=(await client.query<{enabled:boolean}>('SELECT enabled FROM erp_request_authority_policy WHERE id=1 FOR SHARE')).rows[0];if(!policy.enabled)return;if(record.currency!=='INR')throw new ConflictException('Authority limits apply to INR requests only. Use the approved process for other currencies.');const eligible=(await client.query('SELECT 1 FROM erp_request_approver_limits WHERE user_id=$1 AND limit_inr >= $2::numeric',[approverId,record.estimatedTotal])).rowCount;if(!eligible)throw new ConflictException('The selected approver has no authority limit covering this request.');}
  private async unavailable(client:PoolClient,approverId:string){return Boolean((await client.query("SELECT 1 FROM erp_approver_absences WHERE approver_id=$1 AND status='ACTIVE' AND starts_at<=clock_timestamp() AND ends_at>clock_timestamp() LIMIT 1",[approverId])).rowCount);}
  private async checkAvailability(client:PoolClient,approverId:string){if(await this.unavailable(client,approverId))throw new ConflictException('The selected approver has a recorded absence. Refresh and choose another approver.');}
  private async absence(client:PoolClient,id:string):Promise<ApproverAbsence>{const row=(await client.query<ApproverAbsence>('SELECT id,approver_id AS "approverId",starts_at AS "startsAt",ends_at AS "endsAt",status,version,created_at AS "createdAt",cancelled_at AS "cancelledAt" FROM erp_approver_absences WHERE id=$1',[id])).rows[0];if(!row)throw new NotFoundException('Absence not found.');return row;}
  async listApproverAbsences(user:User){return this.read(async client=>(await client.query<ApproverAbsence>(`SELECT id,approver_id AS "approverId",starts_at AS "startsAt",ends_at AS "endsAt",status,version,created_at AS "createdAt",cancelled_at AS "cancelledAt" FROM erp_approver_absences WHERE approver_id=$1 ORDER BY (status='ACTIVE' AND ends_at>clock_timestamp()) DESC,CASE WHEN status='ACTIVE' AND ends_at>clock_timestamp() THEN starts_at END ASC,created_at DESC,id DESC LIMIT 100`,[user.id])).rows);}
  async createApproverAbsence(user:User,input:ApproverAbsenceInput,key:string){return this.write(user,key,'approver.absence.create',input,'requests.decide',async(client,current)=>{
   if(current.role!=='business_approver')throw new ForbiddenException('Only business approvers may record their availability.');await client.query('SELECT id FROM erp_users WHERE id=$1 FOR UPDATE',[user.id]);
   const valid=(await client.query('SELECT $1::timestamptz < $2::timestamptz AND $2::timestamptz > clock_timestamp() AND ($2::timestamptz - $1::timestamptz) <= interval \'90 days\' AS valid',[input.startsAt,input.endsAt])).rows[0].valid;if(!valid)throw new ConflictException('Choose an ending time in the future, after the start and within 90 days of the start.');
   if(Number((await client.query("SELECT count(*) FROM erp_approver_absences WHERE approver_id=$1 AND status='ACTIVE' AND ends_at>clock_timestamp()",[user.id])).rows[0].count)>=100)throw new ConflictException('Cancel an upcoming absence before recording more than 100 active periods.');
   if((await client.query("SELECT 1 FROM erp_approver_absences WHERE approver_id=$1 AND status='ACTIVE' AND starts_at < $3::timestamptz AND ends_at > $2::timestamptz",[user.id,input.startsAt,input.endsAt])).rowCount)throw new ConflictException('This absence overlaps an existing active period.');
   const id=randomUUID();await client.query('INSERT INTO erp_approver_absences(id,approver_id,starts_at,ends_at) VALUES($1,$2,$3,$4)',[id,user.id,input.startsAt,input.endsAt]);const row=await this.absence(client,id);await this.auth.audit(client,user.id,'approver.absence.created',id,{startsAt:row.startsAt,endsAt:row.endsAt},'approver_absence');return row;
  });}
  async cancelApproverAbsence(user:User,id:string,input:{version:number},key:string){return this.write(user,key,`approver.absence.cancel:${id}`,input,'requests.decide',async(client,current)=>{
   if(current.role!=='business_approver')throw new ForbiddenException('Only business approvers may update their availability.');await client.query('SELECT id FROM erp_users WHERE id=$1 FOR UPDATE',[user.id]);const row=await this.absence(client,id);if(row.approverId!==user.id)throw new NotFoundException('Absence not found.');if(row.status!=='ACTIVE'||row.version!==input.version)throw new ConflictException('This absence changed. Refresh before cancelling.');await client.query("UPDATE erp_approver_absences SET status='CANCELLED',version=version+1,cancelled_at=now() WHERE id=$1",[id]);const result=await this.absence(client,id);await this.auth.audit(client,user.id,'approver.absence.cancelled',id,{version:result.version},'approver_absence');return result;
  });}
  async approvers(user: User) {
    return (await this.database.pool.query("SELECT u.id,u.email FROM erp_users u WHERE u.active AND u.role='business_approver' AND u.id<>$1 AND NOT EXISTS(SELECT 1 FROM erp_approver_absences a WHERE a.approver_id=u.id AND a.status='ACTIVE' AND a.starts_at<=clock_timestamp() AND a.ends_at>clock_timestamp()) ORDER BY u.email",[user.id])).rows;
  }
  private async references(client: PoolClient, input: PurchaseRequestInput) {
    const supplier = input.supplierId ? (await client.query<Supplier>(`SELECT ${supplierColumns} FROM erp_suppliers WHERE id=$1 FOR SHARE`,[input.supplierId])).rows[0] : null;
    if (input.supplierId && !supplier?.active) throw new ConflictException('Select an active supplier.');
    const items = (await client.query<Item>(`SELECT ${itemColumns} FROM erp_items WHERE id=ANY($1::uuid[]) ORDER BY id FOR SHARE`,[input.lines.map(line=>line.itemId)])).rows;
    if (items.length !== input.lines.length || items.some(item=>!item.active)) throw new ConflictException('Every line must reference an active item.');
    return { supplier, items };
  }
  private async saveLines(client: PoolClient,id: string,input: PurchaseRequestInput,items: Item[]) {
    await client.query('DELETE FROM erp_purchase_request_lines WHERE request_id=$1',[id]);
    for (let index=0;index<input.lines.length;index++) {
      const line=input.lines[index], item=items.find(value=>value.id===line.itemId)!;
      await client.query('INSERT INTO erp_purchase_request_lines(id,request_id,line_no,item_id,item_code,item_name,item_version,unit,quantity,estimated_unit_price,item_kind,service_expense_account_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',[randomUUID(),id,index+1,item.id,item.code,item.name,item.version,item.unit,line.quantity,line.estimatedUnitPrice,item.itemKind,item.serviceExpenseAccountId]);
    }
  }
  async createRequest(user: User,input: PurchaseRequestInput,key: string) {
    return this.write(user,key,'request.create',input,'requests.create',async client=> {
      const {supplier,items}=await this.references(client,input), id=randomUUID();
      await client.query('INSERT INTO erp_purchase_requests(id,title,justification,currency,needed_by,supplier_id,supplier_code,supplier_name,supplier_version,requester_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',[id,input.title,input.justification,input.currency,input.neededBy,supplier?.id || null,supplier?.code || null,supplier?.name || null,supplier?.version || null,user.id]);
      await this.saveLines(client,id,input,items);
      const record=await this.request(client,id); await this.history(client,user,'purchase_request',record,'created'); return record;
    });
  }
  private async lockRequest(client: PoolClient,user: User,id: string,version: number) {
    const found = (await client.query(`SELECT r.id FROM erp_purchase_requests r WHERE r.id=$2 AND ${this.scope(user)} FOR UPDATE`,[user.id,id])).rowCount;
    if (!found) throw new NotFoundException('Purchase request not found or unavailable to your account.');
    const record=await this.request(client,id);
    if (record.version!==version) throw new ConflictException('This request has changed. Refresh it and review the latest version.');
    return record;
  }
  async updateRequest(user: User,id: string,input: PurchaseRequestUpdateInput,key: string) {
    return this.write(user,key,`request.update:${id}`,input,'requests.create',async (client,current)=> {
      const before=await this.lockRequest(client,current,id,input.version);
      if (before.requesterId!==user.id) throw new ForbiddenException('Only the requester may edit this request.');
      if (!['DRAFT','REJECTED'].includes(before.status)) throw new ConflictException('Only drafts or rejected requests can be revised.');
      const {supplier,items}=await this.references(client,input);
      await client.query("UPDATE erp_purchase_requests SET title=$2,justification=$3,currency=$4,needed_by=$5,supplier_id=$6,supplier_code=$7,supplier_name=$8,supplier_version=$9,status='DRAFT',approver_id=NULL,submitted_at=NULL,decided_at=NULL,decision_reason=NULL,version=version+1,updated_at=now() WHERE id=$1",[id,input.title,input.justification,input.currency,input.neededBy,supplier?.id || null,supplier?.code || null,supplier?.name || null,supplier?.version || null]);
      await this.saveLines(client,id,input,items);
      const record=await this.request(client,id); await this.history(client,user,'purchase_request',record,before.status==='REJECTED'?'revised':'updated'); return record;
    });
  }
  private async checkActiveReferences(client: PoolClient,record: PurchaseRequest,checkVersions: boolean) {
    if (record.supplierId) {
      const supplier=(await client.query('SELECT active,version FROM erp_suppliers WHERE id=$1 FOR SHARE',[record.supplierId])).rows[0];
      if (!supplier?.active || (checkVersions && supplier.version!==record.supplierVersion)) throw new ConflictException('The supplier changed or is inactive. Revise the draft with current master data before submitting.');
    }
    const items=(await client.query<{id:string;active:boolean;version:number}>('SELECT id,active,version FROM erp_items WHERE id=ANY($1::uuid[]) ORDER BY id FOR SHARE',[record.lines.map(line=>line.itemId)])).rows;
    if (!record.lines.length || record.lines.some(line=> { const item=items.find(value=>value.id===line.itemId); return !item?.active || (checkVersions && item.version!==line.itemVersion); })) throw new ConflictException('An item changed or is inactive. Revise the draft with current master data before submitting.');
  }
  async submit(user: User,id: string,input: SubmitRequestInput,key: string) {
    return this.write(user,key,`request.submit:${id}`,input,'requests.create',async (client,current)=> {
      const before=await this.lockRequest(client,current,id,input.version);
      if (before.requesterId!==user.id) throw new ForbiddenException('Only the requester may submit this request.');
      if (before.status!=='DRAFT') throw new ConflictException('Only a draft can be submitted.');
      if (input.approverId===before.requesterId) throw new ForbiddenException('Choose an independent approver. You cannot approve your own request.');
      const approver=(await client.query<{active:boolean;role:Role}>('SELECT active,role FROM erp_users WHERE id=$1 FOR SHARE',[input.approverId])).rows[0];
      if (!approver?.active || !rolePermissions[approver.role].includes('requests.decide')) throw new ConflictException('Select an active business approver.');
      await this.checkAvailability(client,input.approverId);
      await this.checkRequestAuthority(client,before,input.approverId);
      await this.checkActiveReferences(client,before,true);
      await client.query("UPDATE erp_purchase_requests SET status='SUBMITTED',approver_id=$2,submitted_at=now(),version=version+1,updated_at=now() WHERE id=$1",[id,input.approverId]);
      const record=await this.request(client,id); await this.history(client,user,'purchase_request',record,'submitted'); return record;
    });
  }
  async submitAutomatically(user:User,id:string,input:{version:number},key:string){
    return this.write(user,key,`request.auto-submit:${id}`,input,'requests.create',async(client,current)=>{
      const before=await this.lockRequest(client,current,id,input.version);
      if(before.requesterId!==user.id)throw new ForbiddenException('Only the requester may submit this request.');
      if(before.status!=='DRAFT')throw new ConflictException('Only a draft can be submitted.');
      const policy=(await client.query<{enabled:boolean;version:number}>('SELECT enabled,version FROM erp_request_authority_policy WHERE id=1 FOR SHARE')).rows[0];
      if(!policy.enabled)throw new ConflictException('Automatic assignment requires enabled purchase request authority limits.');
      if(before.currency!=='INR')throw new ConflictException('Automatic assignment supports INR requests only.');
      const candidate=(await client.query<{id:string}>(`SELECT u.id FROM erp_users u JOIN erp_request_approver_limits l ON l.user_id=u.id WHERE u.active AND u.role='business_approver' AND u.id<>$1 AND l.limit_inr >= $2::numeric AND NOT EXISTS(SELECT 1 FROM erp_approver_absences a WHERE a.approver_id=u.id AND a.status='ACTIVE' AND a.starts_at<=clock_timestamp() AND a.ends_at>clock_timestamp()) ORDER BY l.limit_inr,u.email,u.id LIMIT 1 FOR SHARE OF u`,[before.requesterId,before.estimatedTotal])).rows[0];
      if(!candidate)throw new ConflictException('No active independent approver has sufficient configured authority.');
      await this.checkAvailability(client,candidate.id);
      await this.checkActiveReferences(client,before,true);
      await client.query("UPDATE erp_purchase_requests SET status='SUBMITTED',approver_id=$2,submitted_at=now(),version=version+1,updated_at=now() WHERE id=$1",[id,candidate.id]);
      const record=await this.request(client,id);await this.history(client,user,'purchase_request',record,'submitted',{automaticAssignment:true,selection:'lowest_sufficient_limit',authorityPolicyVersion:policy.version});return record;
    });
  }
  async withdraw(user: User,id: string,input: {version:number},key: string) {
    return this.write(user,key,`request.withdraw:${id}`,input,'requests.create',async (client,current)=> {
      const before=await this.lockRequest(client,current,id,input.version);
      if (before.requesterId!==user.id) throw new ForbiddenException('Only the requester may withdraw this request.');
      if (before.status!=='SUBMITTED') throw new ConflictException('Only a submitted request can be withdrawn.');
      await client.query("UPDATE erp_purchase_requests SET status='DRAFT',approver_id=NULL,submitted_at=NULL,version=version+1,updated_at=now() WHERE id=$1",[id]);
      const record=await this.request(client,id); await this.history(client,user,'purchase_request',record,'withdrawn'); return record;
    });
  }
  async reassign(user: User,id: string,input: SubmitRequestInput,key: string) {
    return this.write(user,key,`request.reassign:${id}`,input,'requests.create',async (client,current)=> {
      const before=await this.lockRequest(client,current,id,input.version);
      if (before.requesterId!==user.id) throw new ForbiddenException('Only the requester may reassign this request.');
      if (before.status!=='SUBMITTED') throw new ConflictException('Only a submitted request can be reassigned.');
      if (input.approverId===before.requesterId) throw new ForbiddenException('Choose an independent approver.');
      if (input.approverId===before.approverId) throw new ConflictException('Choose a different approver.');
      const approver=(await client.query<{active:boolean;role:Role}>('SELECT active,role FROM erp_users WHERE id=$1 FOR SHARE',[input.approverId])).rows[0];
      if (!approver?.active || !rolePermissions[approver.role].includes('requests.decide')) throw new ConflictException('Select an active business approver.');
      await this.checkAvailability(client,input.approverId);
      await this.checkRequestAuthority(client,before,input.approverId);
      await client.query('UPDATE erp_purchase_requests SET approver_id=$2,version=version+1,updated_at=now() WHERE id=$1',[id,input.approverId]);
      const record=await this.request(client,id); await this.history(client,user,'purchase_request',record,'reassigned'); return record;
    });
  }
  async escalate(user:User,id:string,input:{version:number;approverId:string;reason:string;confirmed:true},key:string){
    return this.write(user,key,`request.escalate:${id}`,input,'orders.manage',async (client,current)=>{
      const before=await this.lockRequest(client,current,id,input.version);
      if(before.status!=='SUBMITTED'||!before.approverId)throw new ConflictException('Only an assigned submitted request can be escalated.');
      if(user.id===before.requesterId||user.id===before.approverId||input.approverId===before.requesterId||input.approverId===user.id)throw new ForbiddenException('Choose an independent escalation reviewer and approver.');
      if(input.approverId===before.approverId)throw new ConflictException('Choose a different approver.');
      const next=(await client.query<{active:boolean;role:Role}>('SELECT active,role FROM erp_users WHERE id=$1 FOR SHARE',[input.approverId])).rows[0];
      if(!next?.active||!rolePermissions[next.role].includes('requests.decide'))throw new ConflictException('Select an active business approver.');
      await this.checkAvailability(client,input.approverId);await this.checkRequestAuthority(client,before,input.approverId);
      await client.query('UPDATE erp_purchase_requests SET approver_id=$2,version=version+1,updated_at=now() WHERE id=$1',[id,input.approverId]);
      const record=await this.request(client,id);await this.history(client,user,'purchase_request',record,'reassigned',{reason:input.reason,previousApproverId:before.approverId,escalation:true,policyReviewConfirmed:true});await this.auth.audit(client,user.id,'purchase_request.escalated',id,{reason:input.reason,previousApproverId:before.approverId,approverId:input.approverId,policyReviewConfirmed:true},'purchase_request');return record;
    });
  }
  async recoverApprover(user:User,id:string,input:{version:number;approverId:string;reason:string},key:string) {
    return this.write(user,key,`request.recover-approver:${id}`,input,'orders.manage',async (client,current)=>{
      const before=await this.lockRequest(client,current,id,input.version);
      if(before.status!=='SUBMITTED'||!before.approverId)throw new ConflictException('Only an assigned submitted request can be recovered.');
      const previous=(await client.query<{active:boolean;role:Role}>('SELECT active,role FROM erp_users WHERE id=$1 FOR SHARE',[before.approverId])).rows[0];
      if(previous?.active&&rolePermissions[previous.role].includes('requests.decide')&&!(await this.unavailable(client,before.approverId)))throw new ConflictException('The current approver remains active and available; use requester reassignment or approver handoff.');
      if(input.approverId===before.requesterId||input.approverId===user.id)throw new ForbiddenException('Choose an independent approver.');
      if(input.approverId===before.approverId)throw new ConflictException('Choose a different approver.');
      const next=(await client.query<{active:boolean;role:Role}>('SELECT active,role FROM erp_users WHERE id=$1 FOR SHARE',[input.approverId])).rows[0];
      if(!next?.active||!rolePermissions[next.role].includes('requests.decide'))throw new ConflictException('Select an active business approver.');
      await this.checkAvailability(client,input.approverId);
      await this.checkRequestAuthority(client,before,input.approverId);
      await client.query('UPDATE erp_purchase_requests SET approver_id=$2,version=version+1,updated_at=now() WHERE id=$1',[id,input.approverId]);
      const record=await this.request(client,id);await this.history(client,user,'purchase_request',record,'reassigned',{reason:input.reason,previousApproverId:before.approverId,recovery:true});return record;
    });
  }
  async handoff(user:User,id:string,input:{version:number;approverId:string;reason:string},key:string) {
    return this.write(user,key,`request.handoff:${id}`,input,'requests.decide',async (client,current)=>{
      const before=await this.lockRequest(client,current,id,input.version);
      if(before.status!=='SUBMITTED')throw new ConflictException('Only a submitted request can be handed off.');
      if(before.approverId!==user.id)throw new ForbiddenException('Only the assigned approver may hand off this request.');
      if(input.approverId===before.requesterId)throw new ForbiddenException('Choose an approver independent of the requester.');
      if(input.approverId===user.id)throw new ConflictException('Choose a different approver.');
      const next=(await client.query<{active:boolean;role:Role}>('SELECT active,role FROM erp_users WHERE id=$1 FOR SHARE',[input.approverId])).rows[0];
      if(!next?.active||!rolePermissions[next.role].includes('requests.decide'))throw new ConflictException('Select an active business approver.');
      await this.checkAvailability(client,input.approverId);
      await this.checkRequestAuthority(client,before,input.approverId);
      await client.query('UPDATE erp_purchase_requests SET approver_id=$2,version=version+1,updated_at=now() WHERE id=$1',[id,input.approverId]);
      const record=await this.request(client,id);await this.history(client,user,'purchase_request',record,'approval_handoff',{reason:input.reason,previousApproverId:user.id});return record;
    });
  }
  async decide(user: User,id: string,input: DecideRequestInput,key: string) {
    return this.write(user,key,`request.decide:${id}`,input,'requests.decide',async (client,current)=> {
      const before=await this.lockRequest(client,current,id,input.version);
      if (before.requesterId===user.id) throw new ForbiddenException('You cannot decide your own purchase request.');
      if (before.approverId!==user.id) throw new ForbiddenException('Only the assigned approver may decide this request.');
      if (before.status!=='SUBMITTED') throw new ConflictException('Only a submitted request can be approved or rejected.');
      if (input.decision==='APPROVED') {await this.checkRequestAuthority(client,before,user.id);await this.checkActiveReferences(client,before,false);}
      await client.query('UPDATE erp_purchase_requests SET status=$2,decision_reason=$3,decided_at=now(),version=version+1,updated_at=now() WHERE id=$1',[id,input.decision,input.reason]);
      const record=await this.request(client,id); await this.history(client,user,'purchase_request',record,input.decision==='APPROVED'?'approved':'rejected'); return record;
    });
  }
  async recordHistory(user: User,kind: HistoryKind,id: string): Promise<RecordHistory[]> {
    if (kind==='purchase_request') await this.request(this.database.pool,id,user);
    else if (!user.permissions.includes('masters.history')) throw new ForbiddenException('You do not have access to master record history.');
    return (await this.database.pool.query<RecordHistory>('SELECT h.id::text,h.version,h.action,h.actor_id AS "actorId",u.email AS "actorEmail",h.occurred_at AS "occurredAt",h.snapshot FROM erp_record_history h JOIN erp_users u ON u.id=h.actor_id WHERE h.entity_type=$1 AND h.entity_id=$2 ORDER BY h.id DESC LIMIT 200',[kind,id])).rows;
  }
}
