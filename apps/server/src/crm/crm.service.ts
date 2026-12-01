import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import {
  rolePermissions, crmContactFields, crmLeadContactChoice, crmPartyInput, crmLeadCreateInput, crmLeadUpdateInput, crmLeadAddContactInput, crmLeadRemoveContactInput,
  crmQualifyInput, crmReasonInput, crmTransferInput, crmContactCreateInput, crmContactUpdateInput, crmContactLinkInput, crmLeadQuery, crmContactQuery,
  type Permission, type Role, type User, type CrmLead, type CrmContact, type CrmContactSummary, type CrmOwner, type CrmHistoryEntry, type CrmPage
} from '@erp/contracts';
import { DatabaseService } from '../database/database.service';
import { AuthService, publicUser } from '../auth/auth.service';

type Query = Pick<PoolClient, 'query'>;
type ContactFields = z.output<typeof crmContactFields>;
type ContactChoice = z.output<typeof crmLeadContactChoice>;
type Party = z.output<typeof crmPartyInput>;
type HistoryKind = 'crm_lead' | 'crm_contact';
type LeadRow = { owner_id: string; status: CrmLead['status']; version: number; business_need: string };

/** Roles whose active accounts may own leads (CRM-01 decision, 2 Dec 2026). */
export const crmOwnerRoles: readonly Role[] = ['sales_representative', 'sales_manager'];
const ownerRoleSql = `('${crmOwnerRoles.join("','")}')`;
const PAGE_SIZE = 20;
const leadColumns = `l.id,l.number,l.display_name AS "displayName",l.source,l.owner_id AS "ownerId",o.email AS "ownerEmail",
  (o.active AND o.role IN ${ownerRoleSql}) AS "ownerEligible",l.next_action AS "nextAction",l.next_action_due::text AS "nextActionDue",
  l.business_need AS "businessNeed",l.identity_confirmed AS "identityConfirmed",l.status,l.status_reason AS "statusReason",
  l.qualified_at AS "qualifiedAt",l.version,l.created_at AS "createdAt",l.updated_at AS "updatedAt"`;
const contactColumns = `c.id,c.display_name AS "displayName",c.job_title AS "jobTitle",c.email,c.phone,c.active,c.version,c.created_at AS "createdAt",c.updated_at AS "updatedAt"`;
const notFound = { crm_lead: 'Lead not found or unavailable to your account.', crm_contact: 'Contact not found or unavailable to your account.' };

@Injectable()
export class CrmService {
  constructor(private readonly database: DatabaseService, private readonly auth: AuthService) {}

  // ---- infrastructure -------------------------------------------------------------------------
  private read<T>(work: (client: PoolClient) => Promise<T>) {
    return this.database.transaction(async client => { await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY'); return work(client); });
  }
  /** Re-check the account inside the transaction so role changes and deactivation apply immediately. */
  private async actor(client: PoolClient, user: User, permission: Permission) {
    const account = (await client.query<{ id: string; email: string; role: Role; active: boolean }>('SELECT id,email,role,active FROM erp_users WHERE id=$1 FOR SHARE', [user.id])).rows[0];
    if (!account?.active || !rolePermissions[account.role]?.includes(permission)) throw new ForbiddenException('Your access changed. Sign in again.');
    return publicUser(account);
  }
  private async write<T>(user: User, key: string, operation: string, payload: unknown, permission: Permission, work: (client: PoolClient, current: User) => Promise<T>): Promise<T> {
    try {
      return await this.database.transaction(async client => {
        const current = await this.actor(client, user, permission);
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`crm:${user.id}:${key}`]);
        const previous = (await client.query<{ operation: string; matches: boolean; response: T }>('SELECT operation,payload=$3::jsonb AS matches,response FROM erp_operations WHERE actor_id=$1 AND request_id=$2', [user.id, key, JSON.stringify(payload)])).rows[0];
        if (previous) {
          if (previous.operation !== operation || !previous.matches) throw new ConflictException('This retry key was used for a different change. Refresh the record before making a new change.');
          return previous.response;
        }
        const result = await work(client, current);
        await client.query('INSERT INTO erp_operations(actor_id,request_id,operation,payload,response) VALUES($1,$2,$3,$4,$5)', [user.id, key, operation, JSON.stringify(payload), JSON.stringify(result)]);
        return JSON.parse(JSON.stringify(result)) as T;
      });
    } catch (error) {
      const code = (error as { code?: string }).code || '';
      if (code === '23505') throw new ConflictException('This record or link already exists. Refresh and try again.');
      if (['40P01', '40001'].includes(code)) throw new ConflictException('Another user changed related data. Refresh and retry with the same operation key.');
      throw error;
    }
  }
  private async history(client: Query, user: User, kind: HistoryKind, id: string, version: number, action: string, snapshot: unknown) {
    await client.query('INSERT INTO erp_record_history(entity_type,entity_id,version,action,actor_id,snapshot) VALUES($1,$2,$3,$4,$5,$6)', [kind, id, version, action, user.id, JSON.stringify(snapshot)]);
    await this.auth.audit(client, user.id, `${kind}.${action}`, id, { version }, kind);
  }
  /** Hidden and missing records look identical to the caller; the attempt is audited without record contents. */
  private async hidden(user: User, kind: HistoryKind, id: string): Promise<never> {
    await this.auth.audit(this.database.pool, user.id, 'crm.access_denied', id, { entityType: kind }, 'security');
    throw new NotFoundException(notFound[kind]);
  }

  // ---- scope ----------------------------------------------------------------------------------
  private leadScope(user: User, param: number) {
    return user.permissions.includes('crm.leads.read.all') ? `($${param}::uuid IS NOT NULL)` : `(l.owner_id=$${param})`;
  }
  private contactScope(user: User, param: number) {
    return user.permissions.includes('crm.contacts.read.all') ? `($${param}::uuid IS NOT NULL)`
      : `EXISTS (SELECT 1 FROM erp_crm_lead_contacts slc JOIN erp_crm_leads sl ON sl.id=slc.lead_id WHERE slc.contact_id=c.id AND sl.owner_id=$${param})`;
  }
  private canSeeLead(user: User, ownerId: string) { return user.permissions.includes('crm.leads.read.all') || ownerId === user.id; }
  private async contactVisible(client: Query, user: User, id: string) {
    return !!(await client.query(`SELECT 1 FROM erp_crm_contacts c WHERE c.id=$2 AND ${this.contactScope(user, 1)}`, [user.id, id])).rowCount;
  }

  // ---- loading --------------------------------------------------------------------------------
  private async leadContacts(client: Query, ids: string[]) {
    const rows = (await client.query<CrmContactSummary & { leadId: string }>(`SELECT lc.lead_id AS "leadId",c.id,c.display_name AS "displayName",c.job_title AS "jobTitle",c.active
      FROM erp_crm_lead_contacts lc JOIN erp_crm_contacts c ON c.id=lc.contact_id WHERE lc.lead_id=ANY($1::uuid[]) ORDER BY c.display_name,c.id`, [ids])).rows;
    const grouped = new Map<string, CrmContactSummary[]>();
    for (const { leadId, ...contact } of rows) grouped.set(leadId, [...(grouped.get(leadId) || []), contact]);
    return grouped;
  }
  private async lead(client: Query, id: string): Promise<CrmLead> {
    const lead = (await client.query<CrmLead>(`SELECT ${leadColumns} FROM erp_crm_leads l JOIN erp_users o ON o.id=l.owner_id WHERE l.id=$1`, [id])).rows[0];
    lead.contacts = (await this.leadContacts(client, [id])).get(id) || [];
    return lead;
  }
  private async contact(client: Query, user: User, id: string): Promise<CrmContact> {
    const contact = (await client.query<CrmContact>(`SELECT ${contactColumns} FROM erp_crm_contacts c WHERE c.id=$1`, [id])).rows[0];
    contact.addresses = (await client.query(`SELECT label,line1,line2,city,region,postal_code AS "postalCode",country_code AS "countryCode" FROM erp_crm_addresses WHERE contact_id=$1 ORDER BY position`, [id])).rows;
    contact.leads = (await client.query(`SELECT l.id,l.number,l.display_name AS "displayName",l.status FROM erp_crm_lead_contacts lc JOIN erp_crm_leads l ON l.id=lc.lead_id
      WHERE lc.contact_id=$2 AND ${this.leadScope(user, 1)} ORDER BY l.created_at DESC,l.id LIMIT 50`, [user.id, id])).rows;
    if (user.permissions.includes('crm.contacts.link')) {
      contact.parties = (await client.query(`SELECT p.customer_code AS "customerCode",p.supplier_id AS "supplierId",
        coalesce(cu.code || ' — ' || cu.name, s.code || ' — ' || s.name) AS label FROM erp_crm_contact_parties p
        LEFT JOIN erp_customers cu ON cu.code=p.customer_code LEFT JOIN erp_suppliers s ON s.id=p.supplier_id WHERE p.contact_id=$1 ORDER BY p.linked_at,p.id`, [id])).rows;
    }
    return contact;
  }
  private async historyRows(client: Query, kind: HistoryKind, id: string) {
    return (await client.query<CrmHistoryEntry>(`SELECT h.version,h.action,u.email AS "actorEmail",h.occurred_at AS "occurredAt",h.snapshot
      FROM erp_record_history h LEFT JOIN erp_users u ON u.id=h.actor_id WHERE h.entity_type=$1 AND h.entity_id=$2 ORDER BY h.id DESC LIMIT 100`, [kind, id])).rows;
  }

  // ---- shared write helpers -------------------------------------------------------------------
  private async lockLead(client: Query, user: User, id: string, version: number): Promise<LeadRow> {
    const row = (await client.query<LeadRow>('SELECT owner_id,status,version,business_need FROM erp_crm_leads WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!row || !this.canSeeLead(user, row.owner_id)) return this.hidden(user, 'crm_lead', id);
    if (row.version !== version) throw new ConflictException('This lead was changed by another user. Refresh it before making a change.');
    return row;
  }
  private async lockContact(client: Query, user: User, id: string, version?: number) {
    const row = (await client.query<{ version: number; active: boolean }>('SELECT version,active FROM erp_crm_contacts WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!row || !(await this.contactVisible(client, user, id))) return this.hidden(user, 'crm_contact', id);
    if (version !== undefined && row.version !== version) throw new ConflictException('This contact was changed by another user. Refresh it before making a change.');
    return row;
  }
  private async eligibleOwner(client: Query, id: string) {
    const owner = (await client.query<{ active: boolean; role: Role }>('SELECT active,role FROM erp_users WHERE id=$1 FOR SHARE', [id])).rows[0];
    if (!owner?.active || !crmOwnerRoles.includes(owner.role)) throw new ConflictException('Choose an active sales representative or sales manager as the owner.');
  }
  private async writeAddresses(client: Query, contactId: string, addresses: ContactFields['addresses']) {
    await client.query('DELETE FROM erp_crm_addresses WHERE contact_id=$1', [contactId]);
    for (const [index, a] of addresses.entries()) {
      await client.query('INSERT INTO erp_crm_addresses(contact_id,position,label,line1,line2,city,region,postal_code,country_code) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
        [contactId, index + 1, a.label, a.line1, a.line2, a.city, a.region, a.postalCode, a.countryCode]);
    }
  }
  private async insertContact(client: Query, user: User, fields: ContactFields) {
    const id = randomUUID();
    await client.query('INSERT INTO erp_crm_contacts(id,display_name,job_title,email,phone,created_by,updated_by) VALUES($1,$2,$3,$4,$5,$6,$6)', [id, fields.displayName, fields.jobTitle, fields.email, fields.phone, user.id]);
    await this.writeAddresses(client, id, fields.addresses);
    return id;
  }
  /** Use a visible, active existing contact or create one; a new contact's history is written once it has its association. */
  private async resolveContact(client: Query, user: User, choice: ContactChoice) {
    if ('contactId' in choice) {
      const row = await this.lockContact(client, user, choice.contactId);
      if (!row.active) throw new ConflictException('This contact is inactive. Reactivate it or choose another contact.');
      return { id: choice.contactId, created: false };
    }
    return { id: await this.insertContact(client, user, choice.newContact), created: true };
  }
  private async recordNewContact(client: Query, user: User, id: string) {
    await this.history(client, user, 'crm_contact', id, 1, 'created', await this.contact(client, user, id));
  }
  private async checkParty(client: Query, party: Party) {
    if ('customerCode' in party) {
      if (!(await client.query('SELECT 1 FROM erp_customers WHERE code=$1 FOR SHARE', [party.customerCode])).rowCount) throw new NotFoundException('Customer not found. Check the customer code.');
    } else {
      const supplier = (await client.query<{ active: boolean; privacy_restricted: boolean }>('SELECT active,privacy_restricted FROM erp_suppliers WHERE id=$1 FOR SHARE', [party.supplierId])).rows[0];
      if (!supplier) throw new NotFoundException('Supplier not found.');
      if (!supplier.active || supplier.privacy_restricted) throw new ConflictException('This supplier is inactive or restricted. Contacts cannot be linked to it.');
    }
  }
  /** A contact must keep at least one lead, customer or supplier association. */
  private async otherAssociations(client: Query, contactId: string, except: { leadId?: string; partyId?: string }) {
    const leads = (await client.query('SELECT 1 FROM erp_crm_lead_contacts WHERE contact_id=$1 AND lead_id IS DISTINCT FROM $2::uuid', [contactId, except.leadId || null])).rowCount || 0;
    const parties = (await client.query('SELECT 1 FROM erp_crm_contact_parties WHERE contact_id=$1 AND id IS DISTINCT FROM $2::uuid', [contactId, except.partyId || null])).rowCount || 0;
    return leads + parties;
  }

  // ---- owners ---------------------------------------------------------------------------------
  async owners(user: User): Promise<CrmOwner[]> {
    const all = user.permissions.includes('crm.leads.assign');
    return (await this.database.pool.query<CrmOwner>(`SELECT id,email,role FROM erp_users WHERE active AND role IN ${ownerRoleSql} AND ($1 OR id=$2) ORDER BY email LIMIT 500`, [all, user.id])).rows;
  }

  // ---- leads ----------------------------------------------------------------------------------
  async listLeads(user: User, query: z.output<typeof crmLeadQuery>): Promise<CrmPage<CrmLead>> {
    return this.read(async client => {
      const filter = `${this.leadScope(user, 1)} AND ($2='' OR strpos(lower(l.number || ' ' || l.display_name),lower($2))>0) AND ($3='ALL' OR l.status=$3) AND (NOT $4 OR NOT (o.active AND o.role IN ${ownerRoleSql}))`;
      const values = [user.id, query.search, query.status, query.needsOwner === 'true'];
      const items = (await client.query<CrmLead>(`SELECT ${leadColumns} FROM erp_crm_leads l JOIN erp_users o ON o.id=l.owner_id WHERE ${filter} ORDER BY l.created_at DESC,l.id LIMIT ${PAGE_SIZE} OFFSET $5`, [...values, (query.page - 1) * PAGE_SIZE])).rows;
      const total = Number((await client.query<{ count: string }>(`SELECT count(*) FROM erp_crm_leads l JOIN erp_users o ON o.id=l.owner_id WHERE ${filter}`, values)).rows[0].count);
      const contacts = await this.leadContacts(client, items.map(item => item.id));
      for (const item of items) item.contacts = contacts.get(item.id) || [];
      return { items, total, page: query.page, pageSize: PAGE_SIZE };
    });
  }
  async getLead(user: User, id: string) {
    const lead = await this.read(async client => {
      const row = (await client.query<{ owner_id: string }>('SELECT owner_id FROM erp_crm_leads WHERE id=$1', [id])).rows[0];
      return row && this.canSeeLead(user, row.owner_id) ? this.lead(client, id) : null;
    });
    return lead || this.hidden(user, 'crm_lead', id);
  }
  async leadHistory(user: User, id: string) {
    const rows = await this.read(async client => {
      const row = (await client.query<{ owner_id: string }>('SELECT owner_id FROM erp_crm_leads WHERE id=$1', [id])).rows[0];
      return row && this.canSeeLead(user, row.owner_id) ? this.historyRows(client, 'crm_lead', id) : null;
    });
    return rows || this.hidden(user, 'crm_lead', id);
  }
  async createLead(user: User, input: z.output<typeof crmLeadCreateInput>, key: string) {
    return this.write(user, key, 'crm.lead.create', input, 'crm.leads.manage', async (client, current) => {
      const ownerId = input.ownerId ?? current.id;
      if (ownerId !== current.id && !current.permissions.includes('crm.leads.assign')) throw new ForbiddenException('You can create leads only for yourself. Ask a sales manager to assign another owner.');
      await this.eligibleOwner(client, ownerId);
      const id = randomUUID();
      await client.query(`INSERT INTO erp_crm_leads(id,display_name,source,owner_id,next_action,next_action_due,business_need,created_by,updated_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$8)`,
        [id, input.displayName, input.source, ownerId, input.nextAction, input.nextActionDue, input.businessNeed, current.id]);
      const contact = await this.resolveContact(client, current, input.contact);
      await client.query('INSERT INTO erp_crm_lead_contacts(lead_id,contact_id,added_by) VALUES($1,$2,$3)', [id, contact.id, current.id]);
      if (contact.created) await this.recordNewContact(client, current, contact.id);
      const lead = await this.lead(client, id);
      await this.history(client, current, 'crm_lead', id, lead.version, 'created', lead);
      return lead;
    });
  }
  async updateLead(user: User, id: string, input: z.output<typeof crmLeadUpdateInput>, key: string) {
    return this.write(user, key, `crm.lead.update:${id}`, input, 'crm.leads.manage', async (client, current) => {
      const row = await this.lockLead(client, current, id, input.version);
      if (row.status === 'DISQUALIFIED') throw new ConflictException('A disqualified lead cannot be edited. A sales manager can reopen it first.');
      if (row.status === 'QUALIFIED' && input.businessNeed.length < 3) throw new ConflictException('A qualified lead must keep a business need of at least 3 characters.');
      await client.query('UPDATE erp_crm_leads SET display_name=$2,source=$3,next_action=$4,next_action_due=$5,business_need=$6,version=version+1,updated_by=$7,updated_at=now() WHERE id=$1',
        [id, input.displayName, input.source, input.nextAction, input.nextActionDue, input.businessNeed, current.id]);
      const lead = await this.lead(client, id);
      await this.history(client, current, 'crm_lead', id, lead.version, 'updated', lead);
      return lead;
    });
  }
  async addLeadContact(user: User, id: string, input: z.output<typeof crmLeadAddContactInput>, key: string) {
    return this.write(user, key, `crm.lead.add_contact:${id}`, input, 'crm.leads.manage', async (client, current) => {
      const row = await this.lockLead(client, current, id, input.version);
      if (row.status === 'DISQUALIFIED') throw new ConflictException('A disqualified lead cannot be changed. A sales manager can reopen it first.');
      const contact = await this.resolveContact(client, current, input.contact);
      if (!(await client.query('INSERT INTO erp_crm_lead_contacts(lead_id,contact_id,added_by) VALUES($1,$2,$3) ON CONFLICT DO NOTHING', [id, contact.id, current.id])).rowCount) {
        throw new ConflictException('This contact is already on the lead.');
      }
      if (contact.created) await this.recordNewContact(client, current, contact.id);
      await client.query('UPDATE erp_crm_leads SET version=version+1,updated_by=$2,updated_at=now() WHERE id=$1', [id, current.id]);
      const lead = await this.lead(client, id);
      await this.history(client, current, 'crm_lead', id, lead.version, 'contact_added', { ...lead, context: { contactId: contact.id } });
      return lead;
    });
  }
  async removeLeadContact(user: User, id: string, input: z.output<typeof crmLeadRemoveContactInput>, key: string) {
    return this.write(user, key, `crm.lead.remove_contact:${id}`, input, 'crm.leads.manage', async (client, current) => {
      const row = await this.lockLead(client, current, id, input.version);
      if (row.status === 'DISQUALIFIED') throw new ConflictException('A disqualified lead cannot be changed. A sales manager can reopen it first.');
      await this.lockContact(client, current, input.contactId);
      const linked = (await client.query<{ contact_id: string }>('SELECT contact_id FROM erp_crm_lead_contacts WHERE lead_id=$1', [id])).rows;
      if (!linked.some(link => link.contact_id === input.contactId)) throw new ConflictException('This contact is not on the lead. Refresh the lead.');
      if (linked.length <= 1) throw new ConflictException('A lead needs at least one contact. Add another contact before removing this one.');
      if (!(await this.otherAssociations(client, input.contactId, { leadId: id }))) throw new ConflictException('This contact has no other lead, customer or supplier association, so it cannot be removed. Deactivate the contact instead if it is no longer needed.');
      await client.query('DELETE FROM erp_crm_lead_contacts WHERE lead_id=$1 AND contact_id=$2', [id, input.contactId]);
      await client.query('UPDATE erp_crm_leads SET version=version+1,updated_by=$2,updated_at=now() WHERE id=$1', [id, current.id]);
      const lead = await this.lead(client, id);
      await this.history(client, current, 'crm_lead', id, lead.version, 'contact_removed', { ...lead, context: { contactId: input.contactId } });
      return lead;
    });
  }
  async qualifyLead(user: User, id: string, input: z.output<typeof crmQualifyInput>, key: string) {
    return this.write(user, key, `crm.lead.qualify:${id}`, input, 'crm.leads.manage', async (client, current) => {
      const row = await this.lockLead(client, current, id, input.version);
      if (row.status !== 'NEW') throw new ConflictException('Only a New lead can be qualified.');
      if (row.business_need.trim().length < 3) throw new ConflictException('Record the business need before qualifying this lead.');
      await client.query(`UPDATE erp_crm_leads SET status='QUALIFIED',identity_confirmed=true,qualified_at=now(),status_reason=NULL,version=version+1,updated_by=$2,updated_at=now() WHERE id=$1`, [id, current.id]);
      const lead = await this.lead(client, id);
      await this.history(client, current, 'crm_lead', id, lead.version, 'qualified', lead);
      return lead;
    });
  }
  async disqualifyLead(user: User, id: string, input: z.output<typeof crmReasonInput>, key: string) {
    return this.write(user, key, `crm.lead.disqualify:${id}`, input, 'crm.leads.manage', async (client, current) => {
      const row = await this.lockLead(client, current, id, input.version);
      if (row.status === 'DISQUALIFIED') throw new ConflictException('This lead is already disqualified.');
      await client.query(`UPDATE erp_crm_leads SET status='DISQUALIFIED',status_reason=$2,qualified_at=NULL,version=version+1,updated_by=$3,updated_at=now() WHERE id=$1`, [id, input.reason, current.id]);
      const lead = await this.lead(client, id);
      await this.history(client, current, 'crm_lead', id, lead.version, 'disqualified', lead);
      return lead;
    });
  }
  /** Manager transfer. Activities and opportunities do not exist yet (CRM-07/08), so only the lead's owner moves; those stories must define their own transfer treatment. */
  async transferLead(user: User, id: string, input: z.output<typeof crmTransferInput>, key: string) {
    return this.write(user, key, `crm.lead.transfer:${id}`, input, 'crm.leads.assign', async (client, current) => {
      const row = await this.lockLead(client, current, id, input.version);
      if (row.owner_id === input.ownerId) throw new ConflictException('This user already owns the lead. Choose a different owner.');
      await this.eligibleOwner(client, input.ownerId);
      await client.query('UPDATE erp_crm_leads SET owner_id=$2,version=version+1,updated_by=$3,updated_at=now() WHERE id=$1', [id, input.ownerId, current.id]);
      const lead = await this.lead(client, id);
      await this.history(client, current, 'crm_lead', id, lead.version, 'transferred', { ...lead, context: { fromOwnerId: row.owner_id, toOwnerId: input.ownerId, reason: input.reason } });
      return lead;
    });
  }
  async reopenLead(user: User, id: string, input: z.output<typeof crmReasonInput>, key: string) {
    return this.write(user, key, `crm.lead.reopen:${id}`, input, 'crm.leads.reopen', async (client, current) => {
      const row = await this.lockLead(client, current, id, input.version);
      if (row.status !== 'DISQUALIFIED') throw new ConflictException('Only a disqualified lead can be reopened.');
      await this.eligibleOwner(client, row.owner_id).catch(() => { throw new ConflictException('The lead owner is no longer an active sales user. Reassign the lead before reopening it.'); });
      await client.query(`UPDATE erp_crm_leads SET status='NEW',status_reason=$2,identity_confirmed=false,qualified_at=NULL,version=version+1,updated_by=$3,updated_at=now() WHERE id=$1`, [id, input.reason, current.id]);
      const lead = await this.lead(client, id);
      await this.history(client, current, 'crm_lead', id, lead.version, 'reopened', lead);
      return lead;
    });
  }

  // ---- contacts -------------------------------------------------------------------------------
  async listContacts(user: User, query: z.output<typeof crmContactQuery>): Promise<CrmPage<CrmContact>> {
    return this.read(async client => {
      const filter = `${this.contactScope(user, 1)} AND ($2='' OR strpos(lower(c.display_name || ' ' || c.job_title || ' ' || c.email),lower($2))>0) AND (NOT $3 OR c.active)`;
      const values = [user.id, query.search, query.activeOnly === 'true'];
      const ids = (await client.query<{ id: string }>(`SELECT c.id FROM erp_crm_contacts c WHERE ${filter} ORDER BY c.display_name,c.id LIMIT ${PAGE_SIZE} OFFSET $4`, [...values, (query.page - 1) * PAGE_SIZE])).rows;
      const total = Number((await client.query<{ count: string }>(`SELECT count(*) FROM erp_crm_contacts c WHERE ${filter}`, values)).rows[0].count);
      const items: CrmContact[] = [];
      for (const { id } of ids) items.push(await this.contact(client, user, id));
      return { items, total, page: query.page, pageSize: PAGE_SIZE };
    });
  }
  async getContact(user: User, id: string) {
    const contact = await this.read(async client => (await this.contactVisible(client, user, id)) ? this.contact(client, user, id) : null);
    return contact || this.hidden(user, 'crm_contact', id);
  }
  async contactHistory(user: User, id: string) {
    const rows = await this.read(async client => (await this.contactVisible(client, user, id)) ? this.historyRows(client, 'crm_contact', id) : null);
    return rows || this.hidden(user, 'crm_contact', id);
  }
  async createContact(user: User, input: z.output<typeof crmContactCreateInput>, key: string) {
    return this.write(user, key, 'crm.contact.create', input, 'crm.contacts.link', async (client, current) => {
      const { party, ...fields } = input;
      await this.checkParty(client, party);
      const id = await this.insertContact(client, current, fields);
      await client.query('INSERT INTO erp_crm_contact_parties(id,contact_id,customer_code,supplier_id,linked_by) VALUES($1,$2,$3,$4,$5)',
        [randomUUID(), id, 'customerCode' in party ? party.customerCode : null, 'supplierId' in party ? party.supplierId : null, current.id]);
      await this.recordNewContact(client, current, id);
      return this.contact(client, current, id);
    });
  }
  async updateContact(user: User, id: string, input: z.output<typeof crmContactUpdateInput>, key: string) {
    return this.write(user, key, `crm.contact.update:${id}`, input, 'crm.contacts.manage', async (client, current) => {
      await this.lockContact(client, current, id, input.version);
      await client.query('UPDATE erp_crm_contacts SET display_name=$2,job_title=$3,email=$4,phone=$5,active=$6,version=version+1,updated_by=$7,updated_at=now() WHERE id=$1',
        [id, input.displayName, input.jobTitle, input.email, input.phone, input.active, current.id]);
      await this.writeAddresses(client, id, input.addresses);
      const contact = await this.contact(client, current, id);
      await this.history(client, current, 'crm_contact', id, contact.version, 'updated', contact);
      return contact;
    });
  }
  async linkContact(user: User, id: string, input: z.output<typeof crmContactLinkInput>, key: string) {
    return this.write(user, key, `crm.contact.link:${id}`, input, 'crm.contacts.link', async (client, current) => {
      const row = await this.lockContact(client, current, id, input.version);
      if (!row.active) throw new ConflictException('Reactivate this contact before linking it.');
      await this.checkParty(client, input.party);
      const customerCode = 'customerCode' in input.party ? input.party.customerCode : null, supplierId = 'supplierId' in input.party ? input.party.supplierId : null;
      if ((await client.query('SELECT 1 FROM erp_crm_contact_parties WHERE contact_id=$1 AND (customer_code=$2 OR supplier_id=$3)', [id, customerCode, supplierId])).rowCount) throw new ConflictException('This contact is already linked to that party.');
      await client.query('INSERT INTO erp_crm_contact_parties(id,contact_id,customer_code,supplier_id,linked_by) VALUES($1,$2,$3,$4,$5)', [randomUUID(), id, customerCode, supplierId, current.id]);
      await client.query('UPDATE erp_crm_contacts SET version=version+1,updated_by=$2,updated_at=now() WHERE id=$1', [id, current.id]);
      const contact = await this.contact(client, current, id);
      await this.history(client, current, 'crm_contact', id, contact.version, 'party_linked', { ...contact, context: input.party });
      return contact;
    });
  }
  async unlinkContact(user: User, id: string, input: z.output<typeof crmContactLinkInput>, key: string) {
    return this.write(user, key, `crm.contact.unlink:${id}`, input, 'crm.contacts.link', async (client, current) => {
      await this.lockContact(client, current, id, input.version);
      const customerCode = 'customerCode' in input.party ? input.party.customerCode : null, supplierId = 'supplierId' in input.party ? input.party.supplierId : null;
      const link = (await client.query<{ id: string }>('SELECT id FROM erp_crm_contact_parties WHERE contact_id=$1 AND (customer_code=$2 OR supplier_id=$3)', [id, customerCode, supplierId])).rows[0];
      if (!link) throw new ConflictException('This contact is not linked to that party. Refresh the contact.');
      if (!(await this.otherAssociations(client, id, { partyId: link.id }))) throw new ConflictException('A contact needs at least one lead, customer or supplier association. Add another association first or deactivate the contact.');
      await client.query('DELETE FROM erp_crm_contact_parties WHERE id=$1', [link.id]);
      await client.query('UPDATE erp_crm_contacts SET version=version+1,updated_by=$2,updated_at=now() WHERE id=$1', [id, current.id]);
      const contact = await this.contact(client, current, id);
      await this.history(client, current, 'crm_contact', id, contact.version, 'party_unlinked', { ...contact, context: input.party });
      return contact;
    });
  }
}
