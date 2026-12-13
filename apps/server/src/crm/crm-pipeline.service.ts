import { BadRequestException, Injectable } from '@nestjs/common';
import type { PoolClient, QueryResultRow } from 'pg';
import type { z } from 'zod';
import { crmPipelineQuery, crmLeadStatuses, type User, type CrmPipeline, type CrmPipelineGroup, type CrmLeadStatus } from '@erp/contracts';
import { settings } from '../config';
import { CrmService } from './crm.service';

type Row = { count: string; value: string; with_value: string };
const group = (row: Row | undefined): CrmPipelineGroup => ({ count: Number(row?.count ?? 0), value: row?.value ?? '0', withValue: Number(row?.with_value ?? 0) });
const sums = 'count(*) AS count,coalesce(sum(o.estimated_value),0)::text AS value,count(o.estimated_value) AS with_value';
const rate = (part: number, whole: number) => whole ? Math.round(part / whole * 10000) / 10000 : null;

/**
 * CRM-11. One read-only, repeatable-read snapshot per request, so every figure in a report is consistent with the others.
 * Definitions (see the CRM-01 decision record):
 * - Dates and "today" use BUSINESS_TIMEZONE. The period applies to closing dates (Won/Lost, completed/cancelled work) and lead creation dates.
 * - Open metrics are as of now. Estimated values are INR forecasts over opportunities that carry an estimate (withValue says how many).
 * - Win rate = Won / (Won + Lost closed in the period), by count. Lead conversion rate = Converted / created in the period, by the lead's current status.
 * - Overdue = Open and due before today. Open past expected close = Open and expected close date before today.
 * Every query is restricted to records the caller can already read; the numbers disclose nothing a drill-through list would not show.
 */
@Injectable()
export class CrmPipelineService {
  constructor(private readonly crm: CrmService) {}

  async report(user: User, query: z.output<typeof crmPipelineQuery>): Promise<CrmPipeline> {
    const timezone = settings().businessTimezone;
    const oppScope = user.permissions.includes('crm.opportunities.read.all') ? 'true' : 'o.owner_id=:user';
    const leadScope = user.permissions.includes('crm.leads.read.all') ? 'true' : 'l.owner_id=:user';
    const actScope = user.permissions.includes('crm.activities.read.all') ? 'true' : '(a.assignee_id=:user OR l.owner_id=:user OR o.owner_id=:user)';
    return this.crm.read(async (client: PoolClient) => {
      const { today, now } = (await client.query<{ today: string; now: string }>('SELECT (now() AT TIME ZONE $1)::date::text AS today,now()::text AS now', [timezone])).rows[0];
      const from = query.from ?? (query.to && query.to < today.slice(0, 8) + '01' ? query.to.slice(0, 8) + '01' : today.slice(0, 8) + '01'), to = query.to ?? today;
      if (from > to) throw new BadRequestException('The start date must not be after the end date.');
      // Named placeholders bind only the parameters each query uses.
      const vars: Record<string, string> = { user: user.id, today, from, to, tz: timezone };
      const q = <T extends QueryResultRow>(sql: string) => {
        const order: string[] = [];
        const text = sql.replace(/(?<!:):(user|today|from|to|tz)\b/g, (_match, name: string) => { let i = order.indexOf(name); if (i < 0) { order.push(name); i = order.length - 1; } return `$${i + 1}`; });
        return client.query<T>(text, order.map(name => vars[name]));
      };
      const one = async (sql: string) => (await q<Row>(sql)).rows[0];
      const inPeriod = (column: string) => `(${column} AT TIME ZONE :tz)::date BETWEEN :from::date AND :to::date`;

      const open = group(await one(`SELECT ${sums} FROM erp_crm_opportunities o WHERE ${oppScope} AND o.stage='OPEN'`));
      const openPastExpectedClose = group(await one(`SELECT ${sums} FROM erp_crm_opportunities o WHERE ${oppScope} AND o.stage='OPEN' AND o.expected_close_date<:today::date`));
      const byMonth = (await q<Row & { month: string }>(`SELECT to_char(o.expected_close_date,'YYYY-MM') AS month,${sums} FROM erp_crm_opportunities o WHERE ${oppScope} AND o.stage='OPEN' GROUP BY 1 ORDER BY 1 LIMIT 36`)).rows;
      const byOwner = (await q<Row & { owner_id: string; email: string }>(`SELECT o.owner_id,u.email,${sums} FROM erp_crm_opportunities o JOIN erp_users u ON u.id=o.owner_id WHERE ${oppScope} AND o.stage='OPEN' GROUP BY o.owner_id,u.email ORDER BY sum(o.estimated_value) DESC NULLS LAST,u.email LIMIT 50`)).rows;
      const closedRows = (await q<Row & { stage: string }>(`SELECT o.stage,${sums} FROM erp_crm_opportunities o WHERE ${oppScope} AND o.stage IN ('WON','LOST') AND ${inPeriod('o.closed_at')} GROUP BY o.stage`)).rows;
      const reasons = (await q<{ stage: string; reason: string; count: string }>(`SELECT o.stage,o.outcome_reason AS reason,count(*) AS count FROM erp_crm_opportunities o WHERE ${oppScope} AND o.stage IN ('WON','LOST') AND ${inPeriod('o.closed_at')} GROUP BY 1,2 ORDER BY 3 DESC,2`)).rows;
      const won = group(closedRows.find(r => r.stage === 'WON')), lost = group(closedRows.find(r => r.stage === 'LOST'));

      const status = (await q<{ status: CrmLeadStatus; count: string }>(`SELECT l.status,count(*) AS count FROM erp_crm_leads l WHERE ${leadScope} GROUP BY l.status`)).rows;
      const created = (await q<{ status: CrmLeadStatus; count: string }>(`SELECT l.status,count(*) AS count FROM erp_crm_leads l WHERE ${leadScope} AND ${inPeriod('l.created_at')} GROUP BY l.status`)).rows;
      const byStatus = Object.fromEntries(crmLeadStatuses.map(s => [s, Number(status.find(r => r.status === s)?.count ?? 0)])) as Record<CrmLeadStatus, number>;
      const createdTotal = created.reduce((n, r) => n + Number(r.count), 0), convertedOfCreated = Number(created.find(r => r.status === 'CONVERTED')?.count ?? 0);

      const act = (await q<{ open: string; overdue: string; next7: string; completed: string; cancelled: string }>(
        `SELECT count(*) FILTER (WHERE a.state='OPEN') AS open,count(*) FILTER (WHERE a.state='OPEN' AND a.due_date<:today::date) AS overdue,
           count(*) FILTER (WHERE a.state='OPEN' AND a.due_date BETWEEN :today::date AND :today::date+7) AS next7,
           count(*) FILTER (WHERE a.state='COMPLETED' AND ${inPeriod('a.closed_at')}) AS completed,count(*) FILTER (WHERE a.state='CANCELLED' AND ${inPeriod('a.closed_at')}) AS cancelled
         FROM erp_crm_activities a LEFT JOIN erp_crm_leads l ON l.id=a.lead_id LEFT JOIN erp_crm_opportunities o ON o.id=a.opportunity_id WHERE ${actScope}`)).rows[0];
      const overdueBy = (await q<{ assignee_id: string; email: string; count: string }>(
        `SELECT a.assignee_id,u.email,count(*) AS count FROM erp_crm_activities a JOIN erp_users u ON u.id=a.assignee_id LEFT JOIN erp_crm_leads l ON l.id=a.lead_id LEFT JOIN erp_crm_opportunities o ON o.id=a.opportunity_id
         WHERE ${actScope} AND a.state='OPEN' AND a.due_date<:today::date GROUP BY a.assignee_id,u.email ORDER BY count(*) DESC,u.email LIMIT 20`)).rows;

      return {
        asOf: new Date(now).toISOString(), today, timezone, currency: 'INR', period: { from, to },
        open, openPastExpectedClose,
        openByCloseMonth: byMonth.map(r => ({ month: r.month, ...group(r) })),
        openByOwner: byOwner.map(r => ({ ownerId: r.owner_id, ownerEmail: r.email, ...group(r) })),
        closed: {
          won, lost, winRate: rate(won.count, won.count + lost.count),
          winReasons: reasons.filter(r => r.stage === 'WON').map(r => ({ reason: r.reason, count: Number(r.count) })),
          lossReasons: reasons.filter(r => r.stage === 'LOST').map(r => ({ reason: r.reason, count: Number(r.count) }))
        },
        leads: { byStatus, createdInPeriod: createdTotal, convertedOfCreated, disqualifiedOfCreated: Number(created.find(r => r.status === 'DISQUALIFIED')?.count ?? 0), conversionRate: rate(convertedOfCreated, createdTotal) },
        activities: { open: Number(act.open), overdue: Number(act.overdue), dueNext7Days: Number(act.next7), completedInPeriod: Number(act.completed), cancelledInPeriod: Number(act.cancelled), overdueByAssignee: overdueBy.map(r => ({ assigneeId: r.assignee_id, assigneeEmail: r.email, count: Number(r.count) })) }
      };
    });
  }
}
