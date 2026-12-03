import { ConflictException, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { z } from 'zod';
import {
  crmHandoffCreateInput, crmHandoffAcknowledgeInput, crmHandoffQuery, crmReasonInput,
  type User, type CrmHandoff, type CrmHandoffCheck, type CrmHandoffPayload, type CrmPage
} from '@erp/contracts';
import { AuthService } from '../auth/auth.service';
import { CrmService } from './crm.service';

type Query = Pick<PoolClient, 'query'>;
const PAGE_SIZE = 20;
const columns = `h.id,h.number,h.state,h.opportunity_id AS "opportunityId",o.number AS "opportunityNumber",h.lead_id AS "leadId",h.customer_code AS "customerCode",cu.name AS "customerName",
  CASE WHEN rl.privacy_restricted THEN 'Restricted' ELSE h.next_action END AS "nextAction",
  jsonb_set(CASE WHEN rl.privacy_restricted THEN jsonb_set(jsonb_set(h.payload,'{nextAction}','"Restricted"'),'{opportunity,description}','"Restricted"') ELSE h.payload END,'{contacts}',
    coalesce((SELECT jsonb_agg(x) FROM jsonb_array_elements(h.payload->'contacts') x WHERE NOT EXISTS (SELECT 1 FROM erp_crm_contacts rc WHERE rc.id=(x->>'id')::uuid AND rc.privacy_restricted)),'[]'::jsonb)) AS payload,h.receiver_label AS receiver,su.email AS "senderEmail",h.sent_at AS "sentAt",au.email AS "acknowledgedByEmail",h.acknowledged_at AS "acknowledgedAt",h.ack_note AS "ackNote",
  wu.email AS "withdrawnByEmail",h.withdrawn_at AS "withdrawnAt",h.withdraw_reason AS "withdrawReason",h.version,h.created_at AS "createdAt",h.updated_at AS "updatedAt"`;
const from = `erp_crm_handoffs h JOIN erp_crm_opportunities o ON o.id=h.opportunity_id JOIN erp_customers cu ON cu.code=h.customer_code JOIN erp_users su ON su.id=h.sent_by
  LEFT JOIN erp_crm_leads rl ON rl.id=h.lead_id LEFT JOIN erp_users au ON au.id=h.acknowledged_by LEFT JOIN erp_users wu ON wu.id=h.withdrawn_by`;

/**
 * CRM-10. A handoff freezes a minimal, access-filtered snapshot of a Won opportunity and its customer for a later Sales workflow.
 * Until a Sales module exists the receiving responsibility is a manual process: a manager other than the sender acknowledges it.
 * It is never an order, invoice, cash receipt or revenue, and it changes no customer, ledger or stock record.
 */
@Injectable()
export class CrmHandoffsService {
  constructor(private readonly crm: CrmService, private readonly auth: AuthService) {}

  private scope(user: User, param: number) {
    return user.permissions.includes('crm.handoffs.read.all') ? `($${param}::uuid IS NOT NULL)` : `(h.sent_by=$${param} OR o.owner_id=$${param})`;
  }
  private async load(client: Query, id: string) { return (await client.query<CrmHandoff>(`SELECT ${columns} FROM ${from} WHERE h.id=$1`, [id])).rows[0]; }
  private async visible(client: Query, user: User, id: string) { return (await client.query<CrmHandoff>(`SELECT ${columns} FROM ${from} WHERE h.id=$2 AND ${this.scope(user, 1)}`, [user.id, id])).rows[0] || null; }

  /** Eligibility and the frozen payload preview for one opportunity. Hidden opportunities look missing. */
  private async prepare(client: Query, user: User, id: string, lock: boolean) {
    const opp = (await client.query<{
      id: string; number: string; description: string; owner_id: string; stage: string; version: number; lead_id: string | null; direct_code: string | null; lead_code: string | null; lead_number: string | null;
      expected_close_date: string; estimated_value: string | null; outcome_reason: string | null; owner_email: string
    }>(`SELECT o.id,o.number,o.description,o.owner_id,o.stage,o.version,o.lead_id,o.customer_code AS direct_code,l.customer_code AS lead_code,l.number AS lead_number,
        o.expected_close_date::text,o.estimated_value::text,o.outcome_reason,u.email AS owner_email
        FROM erp_crm_opportunities o JOIN erp_users u ON u.id=o.owner_id LEFT JOIN erp_crm_leads l ON l.id=o.lead_id WHERE o.id=$1${lock ? ' FOR UPDATE OF o' : ''}`, [id])).rows[0];
    if (!opp || !(user.permissions.includes('crm.opportunities.read.all') || opp.owner_id === user.id)) return this.crm.hidden(user, 'crm_opportunity', id);
    const blockers: string[] = [];
    if (opp.stage !== 'WON') blockers.push('Only a Won opportunity can be handed off.');
    if (opp.lead_id && (await client.query('SELECT 1 FROM erp_crm_leads WHERE id=$1 AND privacy_restricted', [opp.lead_id])).rowCount) blockers.push('The linked lead is under a privacy restriction.');
    const customerCode = opp.direct_code ?? opp.lead_code;
    if (!customerCode) blockers.push('The linked lead has not been converted to a customer yet. Convert the lead first.');
    const existing = (await client.query<{ id: string; number: string; state: string }>("SELECT id,number,state FROM erp_crm_handoffs WHERE opportunity_id=$1 AND state IN ('PENDING','ACKNOWLEDGED')", [id])).rows[0] ?? null;
    if (existing) blockers.push(`Already handed off as ${existing.number} (${existing.state.toLowerCase()}).`);
    let preview: CrmHandoffCheck['preview'] = null;
    if (customerCode && opp.stage === 'WON') {
      const customer = (await client.query<{ code: string; name: string }>(`SELECT code,name FROM erp_customers WHERE code=$1${lock ? ' FOR SHARE' : ''}`, [customerCode])).rows[0];
      if (!customer) blockers.push('The customer no longer exists.');
      else {
        const contacts = opp.lead_id ? (await client.query<{ id: string; displayName: string; jobTitle: string }>('SELECT c.id,c.display_name AS "displayName",c.job_title AS "jobTitle" FROM erp_crm_lead_contacts lc JOIN erp_crm_contacts c ON c.id=lc.contact_id WHERE lc.lead_id=$1 AND c.active ORDER BY c.display_name,c.id', [opp.lead_id])).rows : [];
        preview = {
          source: { opportunityId: opp.id, opportunityNumber: opp.number, leadId: opp.lead_id, leadNumber: opp.lead_number, customerCode },
          customer, contacts,
          opportunity: { description: opp.description, expectedCloseDate: opp.expected_close_date, estimatedValue: opp.estimated_value, currency: 'INR', outcomeReason: opp.outcome_reason, ownerEmail: opp.owner_email }
        };
      }
    }
    return { opp, blockers, preview, existing, customerCode };
  }

  async check(user: User, id: string): Promise<CrmHandoffCheck> {
    const { blockers, preview, existing } = await this.crm.read(client => this.prepare(client, user, id, false));
    return { blockers, preview, existing };
  }

  async create(user: User, input: z.output<typeof crmHandoffCreateInput>, key: string) {
    return this.crm.write(user, key, `crm.handoff.create:${input.opportunityId}`, input, 'crm.handoffs.manage', async (client, current) => {
      const { opp, blockers, preview, customerCode } = await this.prepare(client, current, input.opportunityId, true);
      if (opp.version !== input.version) throw new ConflictException('This opportunity changed after you reviewed it. Refresh it and review the handoff again.');
      if (blockers.length || !preview || !customerCode) throw new ConflictException(blockers[0] ?? 'This opportunity cannot be handed off.');
      const payload: CrmHandoffPayload = { ...preview, nextAction: input.nextAction };
      const id = randomUUID();
      await client.query('INSERT INTO erp_crm_handoffs(id,opportunity_id,opportunity_version,lead_id,customer_code,next_action,payload,sent_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
        [id, opp.id, opp.version, opp.lead_id, customerCode, input.nextAction, JSON.stringify(payload), current.id]);
      const handoff = await this.load(client, id);
      await this.crm.history(client, current, 'crm_handoff', id, handoff.version, 'sent', handoff);
      return handoff;
    });
  }

  async list(user: User, query: z.output<typeof crmHandoffQuery>): Promise<CrmPage<CrmHandoff>> {
    return this.crm.read(async client => {
      const filter = `${this.scope(user, 1)} AND ($2='ALL' OR h.state=$2) AND ($3='' OR strpos(lower(h.number || ' ' || h.customer_code || ' ' || o.number),lower($3))>0)`;
      const values = [user.id, query.state, query.search];
      const items = (await client.query<CrmHandoff>(`SELECT ${columns} FROM ${from} WHERE ${filter} ORDER BY h.sent_at DESC,h.id LIMIT ${PAGE_SIZE} OFFSET $4`, [...values, (query.page - 1) * PAGE_SIZE])).rows;
      const total = Number((await client.query<{ count: string }>(`SELECT count(*) FROM ${from} WHERE ${filter}`, values)).rows[0].count);
      return { items, total, page: query.page, pageSize: PAGE_SIZE };
    });
  }
  async get(user: User, id: string) { return (await this.crm.read(client => this.visible(client, user, id))) || this.crm.hidden(user, 'crm_handoff', id); }
  async history(user: User, id: string) {
    const rows = await this.crm.read(async client => (await this.visible(client, user, id)) ? this.crm.historyRows(client, 'crm_handoff', id) : null);
    return rows || this.crm.hidden(user, 'crm_handoff', id);
  }

  private async lock(client: Query, user: User, id: string, version: number) {
    const row = (await client.query<{ sent_by: string; owner_id: string; state: CrmHandoff['state']; version: number }>(
      'SELECT h.sent_by,o.owner_id,h.state,h.version FROM erp_crm_handoffs h JOIN erp_crm_opportunities o ON o.id=h.opportunity_id WHERE h.id=$1 FOR UPDATE OF h', [id])).rows[0];
    if (!row || !(user.permissions.includes('crm.handoffs.read.all') || row.sent_by === user.id || row.owner_id === user.id)) return this.crm.hidden(user, 'crm_handoff', id);
    if (row.version !== version) throw new ConflictException('This handoff was changed by another user. Refresh it before making a change.');
    return row;
  }
  async acknowledge(user: User, id: string, input: z.output<typeof crmHandoffAcknowledgeInput>, key: string) {
    return this.crm.write(user, key, `crm.handoff.acknowledge:${id}`, input, 'crm.handoffs.acknowledge', async (client, current) => {
      const row = await this.lock(client, current, id, input.version);
      if (row.state !== 'PENDING') throw new ConflictException('Only a Pending handoff can be acknowledged.');
      if (row.sent_by === current.id) throw new ConflictException('The sender cannot acknowledge their own handoff. Another manager must receive it.');
      await client.query("UPDATE erp_crm_handoffs SET state='ACKNOWLEDGED',acknowledged_by=$2,acknowledged_at=now(),ack_note=$3,version=version+1,updated_at=now() WHERE id=$1", [id, current.id, input.note]);
      const handoff = await this.load(client, id);
      await this.crm.history(client, current, 'crm_handoff', id, handoff.version, 'acknowledged', handoff);
      return handoff;
    });
  }
  async withdraw(user: User, id: string, input: z.output<typeof crmReasonInput>, key: string) {
    return this.crm.write(user, key, `crm.handoff.withdraw:${id}`, input, 'crm.handoffs.manage', async (client, current) => {
      const row = await this.lock(client, current, id, input.version);
      if (row.state !== 'PENDING') throw new ConflictException('Only a Pending handoff can be withdrawn. An acknowledged handoff has been received.');
      if (!(current.permissions.includes('crm.handoffs.read.all') || row.sent_by === current.id)) throw new ConflictException('Only the sender or a sales manager can withdraw this handoff.');
      await client.query("UPDATE erp_crm_handoffs SET state='WITHDRAWN',withdrawn_by=$2,withdrawn_at=now(),withdraw_reason=$3,version=version+1,updated_at=now() WHERE id=$1", [id, current.id, input.reason]);
      const handoff = await this.load(client, id);
      await this.crm.history(client, current, 'crm_handoff', id, handoff.version, 'withdrawn', handoff);
      return handoff;
    });
  }
}
