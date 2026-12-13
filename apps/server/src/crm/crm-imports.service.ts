import { ConflictException, Injectable } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { z } from 'zod';
import {
  crmContactFields, crmLeadCreateInput, crmLeadFields, crmImportColumns, crmImportMaxRows,
  type User, type CrmImportKind, type CrmImportIssue, type CrmImportWarning, type CrmImportRow, type CrmImportPreview, type CrmImportResult, type CrmImportBatch,
  type CrmPage, type CrmSource, type crmImportPreviewInput, type crmImportCommitInput
} from '@erp/contracts';
import { DatabaseService } from '../database/database.service';
import { AuthService } from '../auth/auth.service';
import { CrmService, crmOwnerRoles, normaliseName, sqlNormalised } from './crm.service';
import { readCsv } from './crm-import-csv';

type Cells = Record<string, string>;
type Staged = { rows: Cells[]; defaultOwnerId: string | null; defaultSource: CrmSource | null };
type Contact = z.output<typeof crmContactFields>;
type Lead = z.output<typeof crmLeadFields>;
type Resolved = { row: number; contact: Contact; lead?: Lead; ownerId?: string; customerCode?: string | null; supplierId?: string | null };
type Evaluation = { errors: CrmImportIssue[]; warnings: CrmImportWarning[]; rows: CrmImportRow[]; resolved: Resolved[]; reviewDigest: string };

const PAGE_SIZE = 20;
const MAX_ERRORS = 200;
const MAX_CUSTOMERS = 5;
const batchColumns = `id,kind,state,row_count AS count,warning_count AS "warningCount",created_at AS "createdAt",expires_at AS "expiresAt",committed_at AS "committedAt"`;
const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const digits = (value: string) => value.replace(/\D/g, '');
const usablePhone = (value: string) => digits(value).length >= 7 ? digits(value) : '';
const nameKey = (value: string) => { const n = normaliseName(value); return n.length >= 3 ? n : value.trim().toLowerCase(); };
const sourceCell = (value: string) => value.toUpperCase().replace(/[ -]+/g, '_');
const columnFor: Record<string, string> = { displayName: 'contactName' };

/** Rows are identified by content, so the same data cannot be imported twice by reordering rows or columns. */
const contentDigest = (kind: CrmImportKind, rows: Cells[]) => sha({
  kind, rows: rows.map(row => JSON.stringify(Object.entries(row).filter(([, v]) => v !== '').map(([k, v]) => [k, k === 'email' ? v.toLowerCase() : v]).sort(([a], [b]) => a.localeCompare(b, 'en')))).sort()
});

function parseFile(kind: CrmImportKind, text: string): { rows: Cells[]; errors: CrmImportIssue[] } {
  const fail = (message: string) => ({ rows: [] as Cells[], errors: [{ row: 0, field: 'file', message }] });
  if (text.includes('\u0000') || text.includes('\ufffd')) return fail('The file is not readable UTF-8 text.');
  const read = readCsv(text);
  if ('error' in read) return fail(read.error);
  const [header, ...data] = read.records;
  const { required, optional } = crmImportColumns[kind];
  const allowed: readonly string[] = [...required, ...optional];
  const names = (header || []).map(value => value.trim());
  // Unknown header text is not echoed: a file without a header row would put personal data here.
  if (!names.length || names.some(name => !allowed.includes(name))) return fail(`The first line must name the columns. Allowed columns: ${allowed.join(', ')}.`);
  if (new Set(names).size !== names.length) return fail('A column appears more than once.');
  const missing = required.filter(name => !names.includes(name));
  if (missing.length) return fail(`Missing required columns: ${missing.join(', ')}.`);
  if (!data.length) return fail('The file has no data rows.');
  if (data.length > crmImportMaxRows) return fail(`The file has more than ${crmImportMaxRows} data rows.`);
  const errors: CrmImportIssue[] = [];
  const rows = data.map((record, index) => {
    if (record.length !== names.length) errors.push({ row: index + 1, field: 'row', message: 'The number of cells does not match the header.' });
    return Object.fromEntries(names.map((name, i) => [name, (record[i] ?? '').trim()]));
  });
  return { rows, errors };
}

@Injectable()
export class CrmImportsService {
  constructor(private readonly database: DatabaseService, private readonly auth: AuthService, private readonly crm: CrmService) {}

  owners(user: User) { return this.crm.owners(user); }

  /** Staged personal data does not outlive its preview. `ops:cleanup` later removes the emptied rows. */
  private async expire() {
    await this.database.pool.query("UPDATE erp_crm_import_batches SET state='EXPIRED',staged='{}'::jsonb WHERE state='PREVIEWED' AND expires_at<=now()");
  }

  async list(user: User, page: number): Promise<CrmPage<CrmImportBatch>> {
    await this.expire();
    return this.crm.read(async client => {
      const items = (await client.query<CrmImportBatch>(`SELECT ${batchColumns} FROM erp_crm_import_batches WHERE actor_id=$1 ORDER BY created_at DESC,id LIMIT ${PAGE_SIZE} OFFSET $2`, [user.id, (page - 1) * PAGE_SIZE])).rows;
      const total = Number((await client.query<{ count: string }>('SELECT count(*) FROM erp_crm_import_batches WHERE actor_id=$1', [user.id])).rows[0].count);
      return { items, total, page, pageSize: PAGE_SIZE };
    });
  }

  /** Validation, reference checks and duplicate candidates. The preview and the commit run exactly this. */
  private async evaluate(client: PoolClient, kind: CrmImportKind, staged: Staged, lock: boolean): Promise<Evaluation> {
    const errors: CrmImportIssue[] = [], warnings: CrmImportWarning[] = [], rows: CrmImportRow[] = [], resolved: Resolved[] = [];
    const share = lock ? ' FOR SHARE' : '';
    const error = (row: number, field: string, message: string) => errors.push({ row, field, message });
    const warn = (row: number, code: CrmImportWarning['code'], message: string, customers: CrmImportWarning['customers'] = []) => warnings.push({ row, code, message, customers });
    if ((await client.query("SELECT 1 FROM erp_crm_import_batches WHERE content_digest=$1 AND state='COMMITTED'", [contentDigest(kind, staged.rows)])).rowCount) {
      error(0, 'file', 'These rows have already been imported. They cannot be imported again.');
    }
    const exact = new Map<string, number>(), emails = new Map<string, number>(), phones = new Map<string, number>(), leadNames = new Map<string, number>();

    for (const [index, cells] of staged.rows.entries()) {
      const row = index + 1, before = errors.length;
      const parsedContact = crmContactFields.safeParse({ displayName: cells.contactName ?? '', jobTitle: cells.jobTitle ?? '', email: cells.email ?? '', phone: cells.phone ?? '' });
      if (!parsedContact.success) for (const issue of parsedContact.error.issues) { const field = String(issue.path[0] ?? 'row'); error(row, columnFor[field] ?? field, issue.message); }
      let lead: Lead | undefined, ownerId: string | undefined, ownerEmail: string | null = null, customerCode: string | null = null, supplierId: string | null = null, party: string | null = null;

      if (kind === 'LEAD') {
        const source = cells.source ? sourceCell(cells.source) : staged.defaultSource;
        const parsedLead = crmLeadFields.safeParse({ displayName: cells.leadName ?? '', source, nextAction: cells.nextAction ?? '', nextActionDue: cells.nextActionDue || null, businessNeed: cells.businessNeed ?? '' });
        if (!parsedLead.success) for (const issue of parsedLead.error.issues) { const field = String(issue.path[0] ?? 'row'); error(row, field === 'displayName' ? 'leadName' : field, issue.message); }
        else lead = parsedLead.data;
        if (cells.ownerEmail || staged.defaultOwnerId) {
          const owner = (await client.query<{ id: string; email: string }>(`SELECT id,email FROM erp_users WHERE ${cells.ownerEmail ? 'lower(email)=lower($1)' : 'id=$1::uuid'} AND active AND role=ANY($2::text[])${share}`, [cells.ownerEmail || staged.defaultOwnerId, crmOwnerRoles])).rows[0];
          if (owner) { ownerId = owner.id; ownerEmail = owner.email; } else error(row, 'ownerEmail', 'The owner is not an active sales representative or sales manager.');
        } else error(row, 'ownerEmail', 'Give an owner email or choose a default owner.');
      } else if (!!cells.customerCode === !!cells.supplierCode) {
        error(row, 'customerCode', 'Give exactly one of customerCode or supplierCode.');
      } else if (cells.customerCode) {
        const found = (await client.query<{ code: string }>(`SELECT code FROM erp_customers WHERE code=upper($1)${share}`, [cells.customerCode])).rows[0];
        if (found) { customerCode = found.code; party = `Customer ${found.code}`; } else error(row, 'customerCode', 'This reference is not available.');
      } else {
        // Missing, inactive and restricted suppliers are deliberately indistinguishable.
        const found = (await client.query<{ id: string; code: string }>(`SELECT id,code FROM erp_suppliers WHERE code=upper($1) AND active AND NOT privacy_restricted${share}`, [cells.supplierCode])).rows[0];
        if (found) { supplierId = found.id; party = `Supplier ${found.code}`; } else error(row, 'supplierCode', 'This reference is not available.');
      }

      const raw = (name: string) => cells[name] ?? '';
      rows.push({ row, leadName: kind === 'LEAD' ? raw('leadName') : null, contactName: raw('contactName'), jobTitle: raw('jobTitle'), email: raw('email').toLowerCase(), phone: raw('phone'),
        ownerEmail, source: lead?.source ?? null, nextAction: kind === 'LEAD' ? raw('nextAction') : null, nextActionDue: lead?.nextActionDue ?? null, businessNeed: kind === 'LEAD' ? raw('businessNeed') : null, party });
      if (!parsedContact.success || errors.length > before) continue;
      const contact = parsedContact.data, phone = usablePhone(contact.phone);
      const subject = kind === 'LEAD' ? nameKey(lead!.displayName) : `${contact.displayName.toLowerCase()}|${customerCode ?? supplierId}`;
      const identity = JSON.stringify([subject, contact.email, digits(contact.phone)]);
      if (exact.has(identity)) { error(row, 'row', `Repeats row ${exact.get(identity)}. Remove one of them.`); continue; }
      exact.set(identity, row);

      if ((contact.email || phone) && (await client.query(`SELECT 1 FROM erp_crm_contacts c WHERE c.privacy_restricted AND (($1<>'' AND c.email=$1) OR ($2<>'' AND regexp_replace(c.phone,'\\D','','g')=$2)) LIMIT 1`, [contact.email, phone])).rowCount) {
        error(row, 'row', 'This row cannot be imported. Remove it and refer it to the privacy officer.');
        continue;
      }
      // Conflicts with existing records block the row. No identifiers of the existing record are returned.
      if (kind === 'LEAD') {
        const name = normaliseName(lead!.displayName);
        const match = `(lower(l.display_name)=lower($1) OR (length($2)>=3 AND ${sqlNormalised('l.display_name')}=$2))`;
        if ((contact.email || phone) && (await client.query(`SELECT 1 FROM erp_crm_leads l JOIN erp_crm_lead_contacts lc ON lc.lead_id=l.id JOIN erp_crm_contacts c ON c.id=lc.contact_id
          WHERE l.status<>'DISQUALIFIED' AND ${match} AND (($3<>'' AND c.email=$3) OR ($4<>'' AND regexp_replace(c.phone,'\\D','','g')=$4)) LIMIT 1`, [lead!.displayName, name, contact.email, phone])).rowCount) {
          error(row, 'leadName', 'An existing CRM lead already has this name and contact detail. Remove the row.');
          continue;
        }
        if ((await client.query(`SELECT 1 FROM erp_crm_leads l WHERE l.status<>'DISQUALIFIED' AND ${match} LIMIT 1`, [lead!.displayName, name])).rowCount) warn(row, 'LEAD_NAME', 'An existing CRM lead has a matching name.');
        if (name.length >= 3) {
          const found = (await client.query<{ code: string; name: string }>(`SELECT code,name FROM erp_customers WHERE ${sqlNormalised('name')}=$1 ORDER BY code LIMIT ${MAX_CUSTOMERS}`, [name])).rows;
          if (found.length) warn(row, 'CUSTOMER_NAME', 'The lead name matches an existing customer. The import does not link them.', found);
        }
        if (leadNames.has(subject)) warn(row, 'FILE_SHARED', `Same lead name as row ${leadNames.get(subject)}.`); else leadNames.set(subject, row);
      } else if ((await client.query(`SELECT 1 FROM erp_crm_contacts c JOIN erp_crm_contact_parties p ON p.contact_id=c.id
        WHERE (p.customer_code=$1 OR p.supplier_id=$2) AND lower(c.display_name)=lower($3) AND c.email=$4 AND regexp_replace(c.phone,'\\D','','g')=$5 LIMIT 1`, [customerCode, supplierId, contact.displayName, contact.email, digits(contact.phone)])).rowCount) {
        error(row, 'contactName', 'This contact already exists for that customer or supplier. Remove the row.');
        continue;
      }
      for (const [value, code, column, label, seen] of [[contact.email, 'CONTACT_EMAIL', 'c.email', 'email address', emails], [phone, 'CONTACT_PHONE', "regexp_replace(c.phone,'\\D','','g')", 'phone number', phones]] as const) {
        if (!value) continue;
        const count = Number((await client.query<{ count: string }>(`SELECT count(*) FROM erp_crm_contacts c WHERE ${column}=$1`, [value])).rows[0].count);
        if (count) {
          const found = (await client.query<{ code: string; name: string }>(`SELECT DISTINCT cu.code,cu.name FROM erp_crm_contacts c JOIN erp_crm_contact_parties p ON p.contact_id=c.id JOIN erp_customers cu ON cu.code=p.customer_code WHERE ${column}=$1 ORDER BY cu.code LIMIT ${MAX_CUSTOMERS}`, [value])).rows;
          warn(row, code, `${count} existing CRM contact(s) use this ${label}. A separate contact will be created.`, found);
        }
        if (seen.has(value)) warn(row, 'FILE_SHARED', `Same ${label} as row ${seen.get(value)}.`); else seen.set(value, row);
      }
      resolved.push({ row, contact, ...(kind === 'LEAD' ? { lead, ownerId } : { customerCode, supplierId }) });
    }
    const shownErrors = errors.slice(0, MAX_ERRORS);
    return { errors: shownErrors, warnings, rows, resolved, reviewDigest: sha({ kind, resolved, errors: shownErrors, warnings }) };
  }

  async preview(user: User, input: z.output<typeof crmImportPreviewInput>, key: string): Promise<CrmImportPreview> {
    await this.expire();
    const file = parseFile(input.kind, input.fileText);
    const staged: Staged = { rows: file.rows, defaultOwnerId: input.kind === 'LEAD' ? input.defaultOwnerId : null, defaultSource: input.kind === 'LEAD' ? input.defaultSource : null };
    let evaluation: Evaluation | undefined;
    // Only a digest of the request and the batch ID are kept in the retry table: no file content or candidates.
    const saved = await this.crm.write(user, key, 'crm.import.preview', { digest: sha(input) }, 'crm.imports.manage', async (client, current) => {
      if (file.errors.length) return { id: null as string | null };
      evaluation = await this.evaluate(client, input.kind, staged, false);
      let id: string | null = null;
      if (!evaluation.errors.length) {
        id = randomUUID();
        await client.query('INSERT INTO erp_crm_import_batches(id,actor_id,kind,content_digest,review_digest,staged,row_count,warning_count) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
          [id, current.id, input.kind, contentDigest(input.kind, staged.rows), evaluation.reviewDigest, JSON.stringify(staged), staged.rows.length, evaluation.warnings.length]);
      }
      await this.auth.audit(client, current.id, 'crm_import.previewed', id ?? 'invalid', { kind: input.kind, count: staged.rows.length, errors: evaluation.errors.length, warnings: evaluation.warnings.length }, 'crm_import');
      return { id };
    });
    const empty = { id: null, digest: null, expiresAt: null, kind: input.kind, count: file.rows.length };
    if (file.errors.length) return { ...empty, errors: file.errors.slice(0, MAX_ERRORS), warnings: [], rows: [] };
    const result = evaluation ?? await this.crm.read(client => this.evaluate(client, input.kind, staged, false));
    const batch = saved.id ? (await this.database.pool.query<{ review_digest: string; expires_at: Date }>('SELECT review_digest,expires_at FROM erp_crm_import_batches WHERE id=$1 AND actor_id=$2', [saved.id, user.id])).rows[0] : undefined;
    return { ...empty, ...(batch ? { id: saved.id, digest: batch.review_digest, expiresAt: batch.expires_at.toISOString() } : {}), errors: result.errors, warnings: result.warnings, rows: result.rows };
  }

  private async lockBatch(client: PoolClient, user: User, id: string) {
    const batch = (await client.query<{ kind: CrmImportKind; state: CrmImportBatch['state']; content_digest: string; review_digest: string; staged: Staged; result: CrmImportResult | null; live: boolean }>(
      'SELECT kind,state,content_digest,review_digest,staged,result,expires_at>now() AS live FROM erp_crm_import_batches WHERE id=$1 AND actor_id=$2 FOR UPDATE', [id, user.id])).rows[0];
    return batch ?? this.crm.hidden(user, 'crm_import', id);
  }

  async commit(user: User, id: string, input: z.output<typeof crmImportCommitInput>, key: string): Promise<CrmImportResult> {
    await this.expire();
    return this.crm.write(user, key, `crm.import.commit:${id}`, input, 'crm.imports.manage', async (client, current) => {
      // One import commits at a time, so two reviewed files cannot create the same rows concurrently.
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('crm:import-commit',0))");
      const batch = await this.lockBatch(client, current, id);
      if (batch.review_digest !== input.digest) throw new ConflictException('The reviewed digest does not match this preview.');
      if (batch.state === 'COMMITTED') return batch.result!;
      if (batch.state !== 'PREVIEWED' || !batch.live) throw new ConflictException('This preview expired or was discarded. Run a new preview.');
      const evaluation = await this.evaluate(client, batch.kind, batch.staged, true);
      if (evaluation.errors.length || evaluation.reviewDigest !== input.digest) throw new ConflictException('References, duplicates or candidates changed since the preview. Nothing was imported. Run a new preview.');
      if (evaluation.warnings.length && !input.acknowledgeCandidates) throw new ConflictException('Review the possible duplicates and confirm that separate records should be created.');
      const records: CrmImportResult['records'] = [];
      for (const item of evaluation.resolved) {
        const context = { importBatchId: id, row: item.row };
        const created = batch.kind === 'LEAD'
          ? await this.crm.importLead(client, current, crmLeadCreateInput.parse({ ...item.lead, contact: { newContact: item.contact } }), item.contact, item.ownerId!, context)
          : await this.crm.importContact(client, current, item.contact, { customerCode: item.customerCode ?? null, supplierId: item.supplierId ?? null }, context);
        records.push({ row: item.row, ...created });
      }
      const result: CrmImportResult = { id, kind: batch.kind, count: records.length, records };
      await client.query("UPDATE erp_crm_import_batches SET state='COMMITTED',committed_at=now(),staged='{}'::jsonb,result=$2 WHERE id=$1", [id, JSON.stringify(result)]);
      await this.auth.audit(client, current.id, 'crm_import.committed', id, { kind: batch.kind, count: records.length, warnings: evaluation.warnings.length }, 'crm_import');
      return result;
    });
  }

  async discard(user: User, id: string, key: string): Promise<CrmImportBatch> {
    await this.expire();
    return this.crm.write(user, key, `crm.import.discard:${id}`, {}, 'crm.imports.manage', async (client, current) => {
      const batch = await this.lockBatch(client, current, id);
      if (batch.state !== 'PREVIEWED') throw new ConflictException('Only a pending preview can be discarded.');
      await client.query("UPDATE erp_crm_import_batches SET state='DISCARDED',staged='{}'::jsonb WHERE id=$1", [id]);
      await this.auth.audit(client, current.id, 'crm_import.discarded', id, { kind: batch.kind }, 'crm_import');
      return (await client.query<CrmImportBatch>(`SELECT ${batchColumns} FROM erp_crm_import_batches WHERE id=$1`, [id])).rows[0];
    });
  }
}
