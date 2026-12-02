import { ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { z } from 'zod';
import {
  crmActivityCreateInput, crmActivityUpdateInput, crmActivityCompleteInput, crmActivityReassignInput, crmActivityQuery, crmReasonInput,
  type User, type CrmActivity, type CrmActivityPage
} from '@erp/contracts';
import { settings } from '../config';
import { CrmService, crmOwnerRoles } from './crm.service';

type Query = Pick<PoolClient, 'query'>;
const ownerRoleSql = `('${crmOwnerRoles.join("','")}')`;
const PAGE_SIZE = 20;
/** Overdue means: still Open and due before today's date in the business timezone (parameter $tz). */
const columns = (tz: number) => `a.id,a.number,a.type,a.subject,a.notes,a.lead_id AS "leadId",l.number AS "leadNumber",a.opportunity_id AS "opportunityId",o.number AS "opportunityNumber",
  coalesce(l.display_name,o.description) AS "linkedName",a.assignee_id AS "assigneeId",u.email AS "assigneeEmail",(u.active AND u.role IN ${ownerRoleSql}) AS "assigneeEligible",
  a.due_date::text AS "dueDate",a.state,(a.state='OPEN' AND a.due_date<(now() AT TIME ZONE $${tz})::date) AS overdue,a.close_note AS "closeNote",a.closed_at AS "closedAt",a.version,a.created_at AS "createdAt",a.updated_at AS "updatedAt"`;
const from = 'erp_crm_activities a JOIN erp_users u ON u.id=a.assignee_id LEFT JOIN erp_crm_leads l ON l.id=a.lead_id LEFT JOIN erp_crm_opportunities o ON o.id=a.opportunity_id';

/**
 * CRM-08. Follow-ups are internal records only: nothing is sent, scheduled in a calendar or emailed.
 * Visible to the assignee, to the owner of the linked lead/opportunity and to managers; changed only by the assignee or a manager.
 */
@Injectable()
export class CrmActivitiesService {
  constructor(private readonly crm: CrmService) {}
  private get tz() { return settings().businessTimezone; }
  private scope(user: User, param: number) {
    return user.permissions.includes('crm.activities.read.all') ? `($${param}::uuid IS NOT NULL)` : `(a.assignee_id=$${param} OR l.owner_id=$${param} OR o.owner_id=$${param})`;
  }
  private async load(client: Query, id: string) { return (await client.query<CrmActivity>(`SELECT ${columns(2)} FROM ${from} WHERE a.id=$1`, [id, this.tz])).rows[0]; }
  private async visible(client: Query, user: User, id: string) { return (await client.query<CrmActivity>(`SELECT ${columns(3)} FROM ${from} WHERE a.id=$2 AND ${this.scope(user, 1)}`, [user.id, id, this.tz])).rows[0] || null; }
  private async lock(client: Query, user: User, id: string, version: number, change: 'modify' | 'assign' = 'modify') {
    const row = (await client.query<{ assignee_id: string; state: CrmActivity['state']; version: number; lead_owner: string | null; opp_owner: string | null }>(
      `SELECT a.assignee_id,a.state,a.version,l.owner_id AS lead_owner,o.owner_id AS opp_owner FROM erp_crm_activities a LEFT JOIN erp_crm_leads l ON l.id=a.lead_id LEFT JOIN erp_crm_opportunities o ON o.id=a.opportunity_id WHERE a.id=$1 FOR UPDATE OF a`, [id])).rows[0];
    const all = user.permissions.includes('crm.activities.read.all');
    if (!row || !(all || row.assignee_id === user.id || row.lead_owner === user.id || row.opp_owner === user.id)) return this.crm.hidden(user, 'crm_activity', id);
    if (change === 'modify' && !(all || row.assignee_id === user.id)) throw new ForbiddenException('Only the assignee or a sales manager can change this activity.');
    if (row.version !== version) throw new ConflictException('This activity was changed by another user. Refresh it before making a change.');
    return row;
  }
  private async finish(client: Query, user: User, id: string, action: string, context?: unknown) {
    const record = await this.load(client, id);
    await this.crm.history(client, user, 'crm_activity', id, record.version, action, context === undefined ? record : { ...record, context });
    return record;
  }

  async list(user: User, query: z.output<typeof crmActivityQuery>): Promise<CrmActivityPage> {
    const timezone = this.tz;
    return this.crm.read(async client => {
      const today = (await client.query<{ today: string }>('SELECT (now() AT TIME ZONE $1)::date::text AS today', [timezone])).rows[0].today;
      const filter = `${this.scope(user, 1)} AND ($3='' OR strpos(lower(a.number || ' ' || a.subject),lower($3))>0) AND (NOT $5 OR a.assignee_id=$1) AND (CASE $4
        WHEN 'UPCOMING' THEN a.state='OPEN' AND a.due_date>=(now() AT TIME ZONE $2)::date WHEN 'OVERDUE' THEN a.state='OPEN' AND a.due_date<(now() AT TIME ZONE $2)::date
        WHEN 'COMPLETED' THEN a.state='COMPLETED' WHEN 'CANCELLED' THEN a.state='CANCELLED' ELSE true END)
        AND ($6::uuid IS NULL OR a.assignee_id=$6) AND ($7::date IS NULL OR (a.closed_at AT TIME ZONE $2)::date>=$7::date) AND ($8::date IS NULL OR (a.closed_at AT TIME ZONE $2)::date<=$8::date)`;
      const values = [user.id, timezone, query.search, query.view, query.mine === 'true', query.assigneeId ?? null, query.closedFrom ?? null, query.closedTo ?? null];
      const items = (await client.query<CrmActivity>(`SELECT ${columns(2)} FROM ${from} WHERE ${filter} ORDER BY a.due_date,a.id LIMIT ${PAGE_SIZE} OFFSET $9`, [...values, (query.page - 1) * PAGE_SIZE])).rows;
      const total = Number((await client.query<{ count: string }>(`SELECT count(*) FROM ${from} WHERE ${filter}`, values)).rows[0].count);
      return { items, total, page: query.page, pageSize: PAGE_SIZE, today, timezone };
    });
  }
  async get(user: User, id: string) { return (await this.crm.read(client => this.visible(client, user, id))) || this.crm.hidden(user, 'crm_activity', id); }
  async history(user: User, id: string) {
    const rows = await this.crm.read(async client => (await this.visible(client, user, id)) ? this.crm.historyRows(client, 'crm_activity', id) : null);
    return rows || this.crm.hidden(user, 'crm_activity', id);
  }

  async create(user: User, input: z.output<typeof crmActivityCreateInput>, key: string) {
    return this.crm.write(user, key, 'crm.activity.create', input, 'crm.activities.manage', async (client, current) => {
      const assigneeId = input.assigneeId ?? current.id;
      if (assigneeId !== current.id && !current.permissions.includes('crm.leads.assign')) throw new ForbiddenException('You can create activities only for yourself. Ask a sales manager to assign another user.');
      await this.crm.eligibleOwner(client, assigneeId);
      let leadId: string | null = null, opportunityId: string | null = null;
      if ('leadId' in input.link) {
        const lead = (await client.query<{ owner_id: string; status: string }>('SELECT owner_id,status FROM erp_crm_leads WHERE id=$1 FOR SHARE', [input.link.leadId])).rows[0];
        if (!lead || !(current.permissions.includes('crm.leads.read.all') || lead.owner_id === current.id)) return this.crm.hidden(current, 'crm_lead', input.link.leadId);
        if (lead.status === 'DISQUALIFIED') throw new ConflictException('A disqualified lead cannot have new activities. A sales manager can reopen it first.');
        leadId = input.link.leadId;
      } else {
        const opportunity = (await client.query<{ owner_id: string; stage: string }>('SELECT owner_id,stage FROM erp_crm_opportunities WHERE id=$1 FOR SHARE', [input.link.opportunityId])).rows[0];
        if (!opportunity || !(current.permissions.includes('crm.opportunities.read.all') || opportunity.owner_id === current.id)) return this.crm.hidden(current, 'crm_opportunity', input.link.opportunityId);
        if (opportunity.stage !== 'OPEN') throw new ConflictException('Only an Open opportunity can have new activities. A sales manager can reopen it first.');
        opportunityId = input.link.opportunityId;
      }
      const id = randomUUID();
      await client.query('INSERT INTO erp_crm_activities(id,type,subject,notes,lead_id,opportunity_id,assignee_id,due_date,created_by,updated_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$9)',
        [id, input.type, input.subject, input.notes, leadId, opportunityId, assigneeId, input.dueDate, current.id]);
      return this.finish(client, current, id, 'created');
    });
  }
  async update(user: User, id: string, input: z.output<typeof crmActivityUpdateInput>, key: string) {
    return this.crm.write(user, key, `crm.activity.update:${id}`, input, 'crm.activities.manage', async (client, current) => {
      const row = await this.lock(client, current, id, input.version);
      if (row.state !== 'OPEN') throw new ConflictException('Only an Open activity can be edited.');
      await client.query('UPDATE erp_crm_activities SET type=$2,subject=$3,notes=$4,due_date=$5,version=version+1,updated_by=$6,updated_at=now() WHERE id=$1', [id, input.type, input.subject, input.notes, input.dueDate, current.id]);
      return this.finish(client, current, id, 'updated');
    });
  }
  async complete(user: User, id: string, input: z.output<typeof crmActivityCompleteInput>, key: string) {
    return this.crm.write(user, key, `crm.activity.complete:${id}`, input, 'crm.activities.manage', async (client, current) => {
      const row = await this.lock(client, current, id, input.version);
      if (row.state !== 'OPEN') throw new ConflictException('Only an Open activity can be completed.');
      await client.query("UPDATE erp_crm_activities SET state='COMPLETED',close_note=$2,closed_at=now(),closed_by=$3,version=version+1,updated_by=$3,updated_at=now() WHERE id=$1", [id, input.note, current.id]);
      return this.finish(client, current, id, 'completed');
    });
  }
  async cancel(user: User, id: string, input: z.output<typeof crmReasonInput>, key: string) {
    return this.crm.write(user, key, `crm.activity.cancel:${id}`, input, 'crm.activities.manage', async (client, current) => {
      const row = await this.lock(client, current, id, input.version);
      if (row.state !== 'OPEN') throw new ConflictException('Only an Open activity can be cancelled.');
      await client.query("UPDATE erp_crm_activities SET state='CANCELLED',close_note=$2,closed_at=now(),closed_by=$3,version=version+1,updated_by=$3,updated_at=now() WHERE id=$1", [id, input.reason, current.id]);
      return this.finish(client, current, id, 'cancelled');
    });
  }
  async reassign(user: User, id: string, input: z.output<typeof crmActivityReassignInput>, key: string) {
    return this.crm.write(user, key, `crm.activity.reassign:${id}`, input, 'crm.leads.assign', async (client, current) => {
      const row = await this.lock(client, current, id, input.version, 'assign');
      if (row.state !== 'OPEN') throw new ConflictException('Only an Open activity can be reassigned.');
      if (row.assignee_id === input.assigneeId) throw new ConflictException('This user is already assigned. Choose a different assignee.');
      await this.crm.eligibleOwner(client, input.assigneeId);
      await client.query('UPDATE erp_crm_activities SET assignee_id=$2,version=version+1,updated_by=$3,updated_at=now() WHERE id=$1', [id, input.assigneeId, current.id]);
      return this.finish(client, current, id, 'reassigned', { fromAssigneeId: row.assignee_id, toAssigneeId: input.assigneeId, reason: input.reason });
    });
  }
}
