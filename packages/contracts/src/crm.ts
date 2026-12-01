import { z } from 'zod';
import type { Result } from './index';

// CRM increment 1 (CRM-02/03/04) contracts. Decisions: docs/CRM01_SCOPE_DECISION_RECORD.md.
const plain = (min: number, max: number) => z.string().trim().min(min).max(max).refine(value => !/[\x00-\x1f\x7f]/.test(value), 'Control characters are not allowed.');
const version = z.number().int().min(1);
const uuid = z.uuid();
const customerCode = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/, 'Use a valid customer code.').transform(value => value.toUpperCase());

export const crmLeadSources = ['REFERRAL', 'DIRECT_ENQUIRY', 'OTHER'] as const;
export const crmLeadStatuses = ['NEW', 'QUALIFIED', 'DISQUALIFIED'] as const;
export const crmSource = z.enum(crmLeadSources);

export const crmAddressInput = z.object({
  label: plain(0, 40).default(''),
  line1: plain(1, 160),
  line2: plain(0, 160).default(''),
  city: plain(1, 100),
  region: plain(0, 100).default(''),
  postalCode: plain(0, 20).default(''),
  countryCode: z.string().trim().regex(/^[A-Za-z]{2}$/, 'Use a two-letter country code.').transform(value => value.toUpperCase())
}).strict();

export const crmContactFields = z.object({
  displayName: plain(1, 160),
  jobTitle: plain(0, 120).default(''),
  email: z.union([z.literal(''), z.email().max(254)]).default('').transform(value => value.toLowerCase()),
  phone: plain(0, 40).regex(/^[0-9+()\-. ]*$/, 'Use digits, spaces and + ( ) - . only.').default(''),
  addresses: z.array(crmAddressInput).max(5).default([])
}).strict();

export const crmPartyInput = z.union([
  z.object({ customerCode }).strict(),
  z.object({ supplierId: uuid }).strict()
]);
export const crmContactCreateInput = crmContactFields.extend({ party: crmPartyInput }).strict();
export const crmContactUpdateInput = crmContactFields.extend({ version, active: z.boolean() }).strict();
export const crmContactLinkInput = z.object({ version, party: crmPartyInput }).strict();

export const crmLeadFields = z.object({
  displayName: plain(1, 160),
  source: crmSource.nullable().default(null),
  nextAction: plain(3, 300),
  nextActionDue: z.iso.date().nullable().default(null),
  businessNeed: plain(0, 1000).default('')
}).strict();
export const crmLeadContactChoice = z.union([
  z.object({ contactId: uuid }).strict(),
  z.object({ newContact: crmContactFields }).strict()
]);
export const crmLeadCreateInput = crmLeadFields.extend({ ownerId: uuid.optional(), contact: crmLeadContactChoice }).strict();
export const crmLeadUpdateInput = crmLeadFields.extend({ version }).strict();
export const crmLeadAddContactInput = z.object({ version, contact: crmLeadContactChoice }).strict();
export const crmLeadRemoveContactInput = z.object({ version, contactId: uuid }).strict();
export const crmQualifyInput = z.object({ version, identityConfirmed: z.literal(true) }).strict();
export const crmReasonInput = z.object({ version, reason: plain(3, 500) }).strict();
export const crmTransferInput = z.object({ version, ownerId: uuid, reason: plain(3, 500) }).strict();

const page = z.coerce.number().int().min(1).max(100000).default(1);
export const crmLeadQuery = z.object({
  page,
  search: plain(0, 100).default(''),
  status: z.enum(['ALL', ...crmLeadStatuses]).default('ALL'),
  needsOwner: z.enum(['true', 'false']).default('false')
}).strict();
export const crmContactQuery = z.object({
  page,
  search: plain(0, 100).default(''),
  activeOnly: z.enum(['true', 'false']).default('false')
}).strict();

export type CrmSource = z.infer<typeof crmSource>;
export type CrmLeadStatus = typeof crmLeadStatuses[number];
export type CrmAddress = z.infer<typeof crmAddressInput>;
export type CrmContactFields = z.input<typeof crmContactFields>;
export type CrmContactCreateInput = z.input<typeof crmContactCreateInput>;
export type CrmContactUpdateInput = z.input<typeof crmContactUpdateInput>;
export type CrmContactLinkInput = z.input<typeof crmContactLinkInput>;
export type CrmLeadCreateInput = z.input<typeof crmLeadCreateInput>;
export type CrmLeadUpdateInput = z.input<typeof crmLeadUpdateInput>;
export type CrmLeadAddContactInput = z.input<typeof crmLeadAddContactInput>;
export type CrmLeadRemoveContactInput = z.input<typeof crmLeadRemoveContactInput>;
export type CrmQualifyInput = z.input<typeof crmQualifyInput>;
export type CrmReasonInput = z.input<typeof crmReasonInput>;
export type CrmTransferInput = z.input<typeof crmTransferInput>;
export type CrmLeadQuery = z.input<typeof crmLeadQuery>;
export type CrmContactQuery = z.input<typeof crmContactQuery>;

export interface CrmContactSummary { id: string; displayName: string; jobTitle: string; active: boolean }
export interface CrmContact extends CrmContactSummary {
  email: string; phone: string; addresses: CrmAddress[]; version: number; createdAt: string; updatedAt: string;
  /** Leads visible to the caller only. */
  leads: { id: string; number: string; displayName: string; status: CrmLeadStatus }[];
  /** Present only for callers allowed to link contacts to customers/suppliers. */
  parties?: { customerCode: string | null; supplierId: string | null; label: string }[];
}
export interface CrmLead {
  id: string; number: string; displayName: string; source: CrmSource | null;
  ownerId: string; ownerEmail: string; ownerEligible: boolean;
  nextAction: string; nextActionDue: string | null; businessNeed: string;
  identityConfirmed: boolean; status: CrmLeadStatus; statusReason: string | null; qualifiedAt: string | null;
  version: number; createdAt: string; updatedAt: string;
  contacts: CrmContactSummary[];
}
export interface CrmOwner { id: string; email: string; role: string }
export interface CrmHistoryEntry { version: number; action: string; actorEmail: string | null; occurredAt: string; snapshot: unknown }
export interface CrmPage<T> { items: T[]; total: number; page: number; pageSize: number }

export interface CrmAPI {
  crmOwners(): Promise<Result<CrmOwner[]>>;
  crmListLeads(query: CrmLeadQuery): Promise<Result<CrmPage<CrmLead>>>;
  crmGetLead(id: string): Promise<Result<CrmLead>>;
  crmLeadHistory(id: string): Promise<Result<CrmHistoryEntry[]>>;
  crmCreateLead(input: CrmLeadCreateInput, key: string): Promise<Result<CrmLead>>;
  crmUpdateLead(id: string, input: CrmLeadUpdateInput, key: string): Promise<Result<CrmLead>>;
  crmAddLeadContact(id: string, input: CrmLeadAddContactInput, key: string): Promise<Result<CrmLead>>;
  crmRemoveLeadContact(id: string, input: CrmLeadRemoveContactInput, key: string): Promise<Result<CrmLead>>;
  crmQualifyLead(id: string, input: CrmQualifyInput, key: string): Promise<Result<CrmLead>>;
  crmDisqualifyLead(id: string, input: CrmReasonInput, key: string): Promise<Result<CrmLead>>;
  crmReopenLead(id: string, input: CrmReasonInput, key: string): Promise<Result<CrmLead>>;
  crmTransferLead(id: string, input: CrmTransferInput, key: string): Promise<Result<CrmLead>>;
  crmListContacts(query: CrmContactQuery): Promise<Result<CrmPage<CrmContact>>>;
  crmGetContact(id: string): Promise<Result<CrmContact>>;
  crmContactHistory(id: string): Promise<Result<CrmHistoryEntry[]>>;
  crmCreateContact(input: CrmContactCreateInput, key: string): Promise<Result<CrmContact>>;
  crmUpdateContact(id: string, input: CrmContactUpdateInput, key: string): Promise<Result<CrmContact>>;
  crmLinkContact(id: string, input: CrmContactLinkInput, key: string): Promise<Result<CrmContact>>;
  crmUnlinkContact(id: string, input: CrmContactLinkInput, key: string): Promise<Result<CrmContact>>;
}
