import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { z } from 'zod';
import {
  crmConvertInput, crmConversionRequestInput, crmConversionApproveInput, crmConversionRejectInput,
  type User, type CrmLead, type CrmConversionContext, type CrmConversionRequest, type CrmDuplicateDecision, type CrmPage
} from '@erp/contracts';
import { AuthService } from '../auth/auth.service';
import { CrmService } from './crm.service';

type Query = Pick<PoolClient, 'query'>;
const PAGE_SIZE = 20;
const requestColumns = `r.id,r.lead_id AS "leadId",l.number AS "leadNumber",l.display_name AS "leadName",r.customer_code AS "customerCode",r.customer_name AS "customerName",r.rationale,r.state,
  ru.email AS "requestedByEmail",r.requested_at AS "requestedAt",du.email AS "decidedByEmail",r.decided_at AS "decidedAt",r.decision_note AS "decisionNote",(r.state='PENDING' AND l.version<>r.lead_version) AS stale`;
const requestFrom = 'erp_crm_conversion_requests r JOIN erp_crm_leads l ON l.id=r.lead_id JOIN erp_users ru ON ru.id=r.requested_by LEFT JOIN erp_users du ON du.id=r.decided_by';

/**
 * CRM-09. Conversion links a Qualified lead to exactly one customer, atomically with the lead's state, history and audit.
 * - Linking an existing customer and creating a new one are separate grants; conversion never confers customer-create authority.
 *   Without it, a user submits a request that a holder of customers.create reviews (a different person from the requester).
 * - A current customer-data-steward duplicate review is required, and the chosen path must match its decision.
 * - Nothing here creates a quotation, order, invoice, stock movement or journal.
 */
@Injectable()
export class CrmConversionsService {
  constructor(private readonly crm: CrmService, private readonly auth: AuthService) {}

  private async lockLead(client: Query, user: User, id: string) {
    const row = (await client.query<{ owner_id: string; status: CrmLead['status']; version: number }>('SELECT owner_id,status,version FROM erp_crm_leads WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!row || !(user.permissions.includes('crm.leads.read.all') || row.owner_id === user.id)) return this.crm.hidden(user, 'crm_lead', id);
    return row;
  }
  private async lockLeadUnscoped(client: Query, id: string) {
    const row = (await client.query<{ owner_id: string; status: CrmLead['status']; version: number }>('SELECT owner_id,status,version FROM erp_crm_leads WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!row) throw new NotFoundException('Lead not found.');
    return row;
  }
  private async requireConvertible(client: Query, lead: { owner_id: string; status: string }) {
    if (lead.status === 'CONVERTED') throw new ConflictException('This lead has already been converted.');
    if (lead.status !== 'QUALIFIED') throw new ConflictException('Only a Qualified lead can be converted.');
    await this.crm.eligibleOwner(client, lead.owner_id).catch(() => { throw new ConflictException('The lead owner is no longer an active sales user. Transfer the lead before converting it.'); });
  }
  /** The conversion path must follow the steward's current duplicate review. */
  private async reviewGate(client: Query, leadId: string, wanted: CrmDuplicateDecision) {
    const { review } = await this.crm.duplicateCase(client, leadId);
    if (!review?.current) throw new ConflictException('A customer-data steward must review this lead for duplicates first. The review is missing or out of date.');
    if (review.decision === 'ESCALATE') throw new ConflictException('The duplicate review is escalated. A steward must decide it before conversion.');
    if (review.decision !== wanted) {
      throw new ConflictException(wanted === 'LINK_EXISTING'
        ? 'The duplicate review concluded that no listed customer is this organisation, so the lead cannot be linked to an existing customer.'
        : 'The duplicate review chose to link this lead to an existing customer. Link it instead of creating a new customer.');
    }
    return review;
  }
  private async insertCustomer(client: Query, actor: User, code: string, name: string, leadId: string, via: string) {
    if ((await client.query('SELECT 1 FROM erp_customers WHERE code=$1', [code])).rowCount) throw new ConflictException('Customer code already exists. Choose another code.');
    await client.query('INSERT INTO erp_customers(code,name) VALUES($1,$2)', [code, name]);
    await this.auth.audit(client, actor.id, 'create', code, { after: { code, name }, via, leadId }, 'customer');
  }
  private async markConverted(client: Query, actor: User, leadId: string, customerCode: string, mode: 'LINK_EXISTING' | 'CREATE_NEW', context: object) {
    await client.query("UPDATE erp_crm_leads SET status='CONVERTED',customer_code=$2,converted_at=now(),converted_by=$3,conversion_mode=$4,version=version+1,updated_by=$3,updated_at=now() WHERE id=$1", [leadId, customerCode, actor.id, mode]);
    const lead = await this.crm.lead(client, leadId);
    await this.crm.history(client, actor, 'crm_lead', leadId, lead.version, 'converted', { ...lead, context: { mode, customerCode, ...context } });
    return lead;
  }
  private async loadRequest(client: Query, id: string) { return (await client.query<CrmConversionRequest>(`SELECT ${requestColumns} FROM ${requestFrom} WHERE r.id=$1`, [id])).rows[0]; }

  async context(user: User, id: string): Promise<CrmConversionContext> {
    const result = await this.crm.read(async client => {
      const row = (await client.query<{ owner_id: string }>('SELECT owner_id FROM erp_crm_leads WHERE id=$1', [id])).rows[0];
      if (!row || !(user.permissions.includes('crm.leads.read.all') || row.owner_id === user.id)) return null;
      const lead = (await client.query<CrmConversionContext['lead'] & { ownerEligible: boolean }>(`SELECT l.id,l.number,l.display_name AS "displayName",l.status,l.version,l.customer_code AS "customerCode",(o.active AND o.role IN ('sales_representative','sales_manager')) AS "ownerEligible" FROM erp_crm_leads l JOIN erp_users o ON o.id=l.owner_id WHERE l.id=$1`, [id])).rows[0];
      const { review } = await this.crm.duplicateCase(client, id);
      const blockers: string[] = [];
      if (lead.status === 'CONVERTED') blockers.push(`Already converted to customer ${lead.customerCode}.`);
      else if (lead.status !== 'QUALIFIED') blockers.push('Only a Qualified lead can be converted.');
      if (lead.status === 'QUALIFIED' && !lead.ownerEligible) blockers.push('The lead owner is no longer an active sales user. Transfer the lead first.');
      if (lead.status === 'QUALIFIED') {
        if (!review?.current) blockers.push('A customer-data steward must review this lead for duplicates (missing or out of date).');
        else if (review.decision === 'ESCALATE') blockers.push('The duplicate review is escalated; a steward must decide it.');
      }
      if (lead.status === 'QUALIFIED' && (await client.query('SELECT 1 FROM erp_crm_leads l WHERE l.id=$1 AND (l.privacy_restricted OR EXISTS (SELECT 1 FROM erp_crm_lead_contacts lc JOIN erp_crm_contacts c ON c.id=lc.contact_id WHERE lc.lead_id=l.id AND c.privacy_restricted))', [id])).rowCount) {
        blockers.push('A privacy restriction applies to this lead or one of its contacts.');
      }
      const decided = !blockers.length && review ? review.decision : null;
      const can = {
        link: decided === 'LINK_EXISTING' && user.permissions.includes('crm.leads.link_customer'),
        create: decided === 'CREATE_NEW' && user.permissions.includes('customers.create'),
        request: decided === 'CREATE_NEW' && user.permissions.includes('crm.leads.convert')
      };
      const customer = can.link && review?.customerCode ? (await client.query<{ code: string; name: string }>('SELECT code,name FROM erp_customers WHERE code=$1', [review.customerCode])).rows[0] ?? null : null;
      const request = (await client.query<CrmConversionRequest>(`SELECT ${requestColumns} FROM ${requestFrom} WHERE r.lead_id=$1 ORDER BY r.requested_at DESC,r.id DESC LIMIT 1`, [id])).rows[0] ?? null;
      const { ownerEligible, ...publicLead } = lead; void ownerEligible;
      return { lead: publicLead, review: review ? { decision: review.decision, current: review.current } : null, blockers, customer, can, request };
    });
    return result || this.crm.hidden(user, 'crm_lead', id);
  }

  async convert(user: User, id: string, input: z.output<typeof crmConvertInput>, key: string) {
    return this.crm.write(user, key, `crm.lead.convert:${id}`, input, 'crm.leads.convert', async (client, current) => {
      const lead = await this.lockLead(client, current, id);
      if (lead.version !== input.version) throw new ConflictException('This lead was changed by another user. Refresh it before converting.');
      await this.requireConvertible(client, lead);
      if (input.mode === 'LINK_EXISTING') {
        if (!current.permissions.includes('crm.leads.link_customer')) throw new ForbiddenException('Your account cannot link leads to existing customers.');
        const review = await this.reviewGate(client, id, 'LINK_EXISTING');
        if (input.customerCode !== review.customerCode) throw new ConflictException(`Choose the customer confirmed by the duplicate review (${review.customerCode}).`);
        if (!(await client.query('SELECT 1 FROM erp_customers WHERE code=$1 FOR SHARE', [input.customerCode])).rowCount) throw new ConflictException('That customer no longer exists. Ask a steward to review the lead again.');
        return this.markConverted(client, current, id, input.customerCode, 'LINK_EXISTING', {});
      }
      if (!current.permissions.includes('customers.create')) throw new ForbiddenException('Your account cannot create customers. Submit a new-customer request for review instead.');
      await this.reviewGate(client, id, 'CREATE_NEW');
      await this.insertCustomer(client, current, input.customerCode, input.name, id, 'crm_conversion');
      return this.markConverted(client, current, id, input.customerCode, 'CREATE_NEW', {});
    });
  }

  async requestNewCustomer(user: User, id: string, input: z.output<typeof crmConversionRequestInput>, key: string) {
    return this.crm.write(user, key, `crm.lead.conversion_request:${id}`, input, 'crm.leads.convert', async (client, current) => {
      const lead = await this.lockLead(client, current, id);
      if (lead.version !== input.version) throw new ConflictException('This lead was changed by another user. Refresh it before requesting a customer.');
      await this.requireConvertible(client, lead);
      await this.reviewGate(client, id, 'CREATE_NEW');
      if ((await client.query('SELECT 1 FROM erp_customers WHERE code=$1', [input.customerCode])).rowCount) throw new ConflictException('Customer code already exists. Choose another code.');
      await client.query("UPDATE erp_crm_conversion_requests SET state='SUPERSEDED' WHERE lead_id=$1 AND state='PENDING'", [id]);
      const requestId = randomUUID();
      await client.query('INSERT INTO erp_crm_conversion_requests(id,lead_id,lead_version,customer_code,customer_name,rationale,requested_by) VALUES($1,$2,$3,$4,$5,$6,$7)', [requestId, id, lead.version, input.customerCode, input.name, input.rationale, current.id]);
      await this.auth.audit(client, current.id, 'crm_lead.conversion_requested', id, { requestId, customerCode: input.customerCode }, 'crm_lead');
      return this.loadRequest(client, requestId);
    });
  }

  async listRequests(user: User, page: number): Promise<CrmPage<CrmConversionRequest>> {
    return this.crm.read(async client => {
      const items = (await client.query<CrmConversionRequest>(`SELECT ${requestColumns} FROM ${requestFrom} WHERE r.state='PENDING' ORDER BY r.requested_at,r.id LIMIT ${PAGE_SIZE} OFFSET $1`, [(page - 1) * PAGE_SIZE])).rows;
      const total = Number((await client.query<{ count: string }>("SELECT count(*) FROM erp_crm_conversion_requests WHERE state='PENDING'")).rows[0].count);
      return { items, total, page, pageSize: PAGE_SIZE };
    });
  }
  private async lockRequest(client: Query, id: string) {
    const row = (await client.query<{ lead_id: string; lead_version: number; customer_code: string; customer_name: string; state: string; requested_by: string }>('SELECT lead_id,lead_version,customer_code,customer_name,state,requested_by FROM erp_crm_conversion_requests WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!row) throw new NotFoundException('Conversion request not found.');
    if (row.state !== 'PENDING') throw new ConflictException('This request has already been decided or replaced. Refresh the list.');
    return row;
  }
  /** Approval is the only way a user without conversion rights gets a customer created, and it uses the reviewer's own authority. */
  async approve(user: User, id: string, input: z.output<typeof crmConversionApproveInput>, key: string) {
    return this.crm.write(user, key, `crm.conversion.approve:${id}`, input, 'customers.create', async (client, current) => {
      const request = await this.lockRequest(client, id);
      if (request.requested_by === current.id) throw new ConflictException('The requester cannot approve their own request.');
      const lead = await this.lockLeadUnscoped(client, request.lead_id);
      if (lead.version !== request.lead_version) throw new ConflictException('The lead changed after the request was made. Ask the requester to submit a new request.');
      await this.requireConvertible(client, lead);
      await this.reviewGate(client, request.lead_id, 'CREATE_NEW');
      await this.insertCustomer(client, current, request.customer_code, request.customer_name, request.lead_id, 'crm_conversion_request');
      await this.markConverted(client, current, request.lead_id, request.customer_code, 'CREATE_NEW', { requestId: id, requestedBy: request.requested_by });
      await client.query("UPDATE erp_crm_conversion_requests SET state='APPROVED',decided_by=$2,decided_at=now(),decision_note=$3 WHERE id=$1", [id, current.id, input.note]);
      return this.loadRequest(client, id);
    });
  }
  async reject(user: User, id: string, input: z.output<typeof crmConversionRejectInput>, key: string) {
    return this.crm.write(user, key, `crm.conversion.reject:${id}`, input, 'customers.create', async (client, current) => {
      await this.lockRequest(client, id);
      await client.query("UPDATE erp_crm_conversion_requests SET state='REJECTED',decided_by=$2,decided_at=now(),decision_note=$3 WHERE id=$1", [id, current.id, input.reason]);
      await this.auth.audit(client, current.id, 'crm_lead.conversion_rejected', id, { reason: 'recorded' }, 'crm_lead');
      return this.loadRequest(client, id);
    });
  }
}
