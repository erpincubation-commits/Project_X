import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { z } from 'zod';
import {
  crmOpportunityCreateInput, crmOpportunityUpdateInput, crmWinInput, crmLoseInput, crmOpportunityQuery, crmReasonInput, crmTransferInput,
  type User, type CrmOpportunity, type CrmPage
} from '@erp/contracts';
import { DatabaseService } from '../database/database.service';
import { settings } from '../config';
import { CrmService, crmOwnerRoles } from './crm.service';

type Query = Pick<PoolClient, 'query'>;
const ownerRoleSql = `('${crmOwnerRoles.join("','")}')`;
const PAGE_SIZE = 20;
const columns = `o.id,o.number,o.description,o.lead_id AS "leadId",l.number AS "leadNumber",l.display_name AS "leadName",o.customer_code AS "customerCode",cu.name AS "customerName",
  o.owner_id AS "ownerId",u.email AS "ownerEmail",(u.active AND u.role IN ${ownerRoleSql}) AS "ownerEligible",o.expected_close_date::text AS "expectedCloseDate",
  o.estimated_value::text AS "estimatedValue",o.currency,o.stage,o.outcome_reason AS "outcomeReason",o.outcome_note AS "outcomeNote",(SELECT json_build_object('id',h.id,'number',h.number,'state',h.state) FROM erp_crm_handoffs h WHERE h.opportunity_id=o.id AND h.state IN ('PENDING','ACKNOWLEDGED') LIMIT 1) AS handoff,o.version,o.created_at AS "createdAt",o.updated_at AS "updatedAt"`;
const from = 'erp_crm_opportunities o JOIN erp_users u ON u.id=o.owner_id LEFT JOIN erp_crm_leads l ON l.id=o.lead_id LEFT JOIN erp_customers cu ON cu.code=o.customer_code';

/**
 * CRM-07. Opportunities are forecasts only: no stage change creates a quotation, order, invoice, journal or stock movement.
 * Scope follows the opportunity's owner (or the read-all grant); hidden and missing records look identical.
 */
@Injectable()
export class CrmOpportunitiesService {
  constructor(private readonly crm: CrmService, private readonly database: DatabaseService) {}

  private scope(user: User, param: number) { return user.permissions.includes('crm.opportunities.read.all') ? `($${param}::uuid IS NOT NULL)` : `(o.owner_id=$${param})`; }
  private async load(client: Query, id: string) { return (await client.query<CrmOpportunity>(`SELECT ${columns} FROM ${from} WHERE o.id=$1`, [id])).rows[0]; }
  private async visible(client: Query, user: User, id: string) { return (await client.query<CrmOpportunity>(`SELECT ${columns} FROM ${from} WHERE o.id=$2 AND ${this.scope(user, 1)}`, [user.id, id])).rows[0] || null; }
  /** Lock the row, then require scope and the caller's version. */
  private async lock(client: Query, user: User, id: string, version: number) {
    const row = (await client.query<{ owner_id: string; stage: CrmOpportunity['stage']; version: number }>('SELECT owner_id,stage,version FROM erp_crm_opportunities WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!row || !(user.permissions.includes('crm.opportunities.read.all') || row.owner_id === user.id)) return this.crm.hidden(user, 'crm_opportunity', id);
    if (row.version !== version) throw new ConflictException('This opportunity was changed by another user. Refresh it before making a change.');
    return row;
  }
  private async finish(client: Query, user: User, id: string, action: string, context?: unknown) {
    const record = await this.load(client, id);
    await this.crm.history(client, user, 'crm_opportunity', id, record.version, action, context === undefined ? record : { ...record, context });
    return record;
  }

  async list(user: User, query: z.output<typeof crmOpportunityQuery>): Promise<CrmPage<CrmOpportunity>> {
    return this.crm.read(async client => {
      const filter = `${this.scope(user, 1)} AND ($2='' OR strpos(lower(o.number || ' ' || o.description),lower($2))>0) AND ($3='ALL' OR o.stage=$3)
        AND ($4::uuid IS NULL OR o.owner_id=$4) AND (NOT $5 OR (o.stage='OPEN' AND o.expected_close_date<(now() AT TIME ZONE $6)::date))
        AND ($7::date IS NULL OR (o.closed_at AT TIME ZONE $6)::date>=$7::date) AND ($8::date IS NULL OR (o.closed_at AT TIME ZONE $6)::date<=$8::date)`;
      const values = [user.id, query.search, query.stage, query.ownerId ?? null, query.overdueClose === 'true', settings().businessTimezone, query.closedFrom ?? null, query.closedTo ?? null];
      const items = (await client.query<CrmOpportunity>(`SELECT ${columns} FROM ${from} WHERE ${filter} ORDER BY o.expected_close_date,o.id LIMIT ${PAGE_SIZE} OFFSET $9`, [...values, (query.page - 1) * PAGE_SIZE])).rows;
      const total = Number((await client.query<{ count: string }>(`SELECT count(*) FROM erp_crm_opportunities o WHERE ${filter}`, values)).rows[0].count);
      return { items, total, page: query.page, pageSize: PAGE_SIZE };
    });
  }
  async get(user: User, id: string) {
    const record = await this.crm.read(client => this.visible(client, user, id));
    return record || this.crm.hidden(user, 'crm_opportunity', id);
  }
  async history(user: User, id: string) {
    const rows = await this.crm.read(async client => (await this.visible(client, user, id)) ? this.crm.historyRows(client, 'crm_opportunity', id) : null);
    return rows || this.crm.hidden(user, 'crm_opportunity', id);
  }

  async create(user: User, input: z.output<typeof crmOpportunityCreateInput>, key: string) {
    return this.crm.write(user, key, 'crm.opportunity.create', input, 'crm.opportunities.manage', async (client, current) => {
      const ownerId = input.ownerId ?? current.id;
      if (ownerId !== current.id && !current.permissions.includes('crm.leads.assign')) throw new ForbiddenException('You can create opportunities only for yourself. Ask a sales manager to assign another owner.');
      await this.crm.eligibleOwner(client, ownerId);
      if (!(await client.query('SELECT $1::date>=current_date AS ok', [input.expectedCloseDate])).rows[0].ok) throw new ConflictException('The expected close date cannot be in the past.');
      let leadId: string | null = null, customerCode: string | null = null;
      if ('leadId' in input.link) {
        const lead = (await client.query<{ owner_id: string; status: string }>('SELECT owner_id,status FROM erp_crm_leads WHERE id=$1 FOR SHARE', [input.link.leadId])).rows[0];
        if (!lead || !(current.permissions.includes('crm.leads.read.all') || lead.owner_id === current.id)) return this.crm.hidden(current, 'crm_lead', input.link.leadId);
        if (lead.status !== 'QUALIFIED') throw new ConflictException('Only a Qualified lead can have an opportunity. Qualify the lead first.');
        leadId = input.link.leadId;
      } else {
        if (!current.permissions.includes('crm.opportunities.customer')) throw new ForbiddenException('Your account cannot create opportunities for existing customers.');
        if (!(await client.query('SELECT 1 FROM erp_customers WHERE code=$1 FOR SHARE', [input.link.customerCode])).rowCount) throw new NotFoundException('Customer not found. Check the customer code.');
        customerCode = input.link.customerCode;
      }
      const id = randomUUID();
      await client.query('INSERT INTO erp_crm_opportunities(id,description,lead_id,customer_code,owner_id,expected_close_date,estimated_value,created_by,updated_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$8)',
        [id, input.description, leadId, customerCode, ownerId, input.expectedCloseDate, input.estimatedValue, current.id]);
      return this.finish(client, current, id, 'created');
    });
  }
  async update(user: User, id: string, input: z.output<typeof crmOpportunityUpdateInput>, key: string) {
    return this.crm.write(user, key, `crm.opportunity.update:${id}`, input, 'crm.opportunities.manage', async (client, current) => {
      const row = await this.lock(client, current, id, input.version);
      if (row.stage !== 'OPEN') throw new ConflictException('Only an Open opportunity can be edited. A sales manager can reopen it first.');
      await client.query('UPDATE erp_crm_opportunities SET description=$2,expected_close_date=$3,estimated_value=$4,version=version+1,updated_by=$5,updated_at=now() WHERE id=$1',
        [id, input.description, input.expectedCloseDate, input.estimatedValue, current.id]);
      return this.finish(client, current, id, 'updated');
    });
  }
  private async close(user: User, id: string, stage: 'WON' | 'LOST', input: { version: number; reason: string; note: string }, key: string) {
    return this.crm.write(user, key, `crm.opportunity.${stage.toLowerCase()}:${id}`, input, 'crm.opportunities.manage', async (client, current) => {
      const row = await this.lock(client, current, id, input.version);
      if (row.stage !== 'OPEN') throw new ConflictException('Only an Open opportunity can be marked Won or Lost.');
      await client.query('UPDATE erp_crm_opportunities SET stage=$2,outcome_reason=$3,outcome_note=$4,closed_at=now(),version=version+1,updated_by=$5,updated_at=now() WHERE id=$1', [id, stage, input.reason, input.note, current.id]);
      return this.finish(client, current, id, stage === 'WON' ? 'won' : 'lost');
    });
  }
  win(user: User, id: string, input: z.output<typeof crmWinInput>, key: string) { return this.close(user, id, 'WON', input, key); }
  lose(user: User, id: string, input: z.output<typeof crmLoseInput>, key: string) { return this.close(user, id, 'LOST', input, key); }
  async reopen(user: User, id: string, input: z.output<typeof crmReasonInput>, key: string) {
    return this.crm.write(user, key, `crm.opportunity.reopen:${id}`, input, 'crm.opportunities.reopen', async (client, current) => {
      const row = await this.lock(client, current, id, input.version);
      if (row.stage === 'OPEN') throw new ConflictException('This opportunity is already Open.');
      if ((await client.query("SELECT 1 FROM erp_crm_handoffs WHERE opportunity_id=$1 AND state IN ('PENDING','ACKNOWLEDGED') LIMIT 1", [id])).rowCount) throw new ConflictException('This opportunity has an active Sales handoff. Withdraw a pending handoff first; an acknowledged handoff cannot be undone here.');
      await this.crm.eligibleOwner(client, row.owner_id).catch(() => { throw new ConflictException('The opportunity owner is no longer an active sales user. Transfer it before reopening.'); });
      await client.query("UPDATE erp_crm_opportunities SET stage='OPEN',outcome_reason=NULL,outcome_note='',closed_at=NULL,version=version+1,updated_by=$2,updated_at=now() WHERE id=$1", [id, current.id]);
      return this.finish(client, current, id, 'reopened', { reason: input.reason, previousStage: row.stage });
    });
  }
  async transfer(user: User, id: string, input: z.output<typeof crmTransferInput>, key: string) {
    return this.crm.write(user, key, `crm.opportunity.transfer:${id}`, input, 'crm.leads.assign', async (client, current) => {
      const row = await this.lock(client, current, id, input.version);
      if (row.stage !== 'OPEN') throw new ConflictException('Only an Open opportunity can be transferred. Reopen it first.');
      if (row.owner_id === input.ownerId) throw new ConflictException('This user already owns the opportunity. Choose a different owner.');
      await this.crm.eligibleOwner(client, input.ownerId);
      await client.query('UPDATE erp_crm_opportunities SET owner_id=$2,version=version+1,updated_by=$3,updated_at=now() WHERE id=$1', [id, input.ownerId, current.id]);
      await this.crm.moveOpenActivities(client, current, { opportunityIds: [id] }, row.owner_id, input.ownerId, input.reason, 'opportunity_transfer');
      return this.finish(client, current, id, 'transferred', { fromOwnerId: row.owner_id, toOwnerId: input.ownerId, reason: input.reason });
    });
  }
}
