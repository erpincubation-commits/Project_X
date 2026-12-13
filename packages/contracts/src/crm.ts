import { z } from 'zod';
import type { Result } from './index';

// CRM increment 1 (CRM-02/03/04) contracts. Decisions: docs/CRM01_SCOPE_DECISION_RECORD.md.
const plain = (min: number, max: number) => z.string().trim().min(min).max(max).refine(value => !/[\x00-\x1f\x7f]/.test(value), 'Control characters are not allowed.');
const version = z.number().int().min(1);
const uuid = z.uuid();
const customerCode = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/, 'Use a valid customer code.').transform(value => value.toUpperCase());

export const crmLeadSources = ['REFERRAL', 'DIRECT_ENQUIRY', 'OTHER'] as const;
export const crmLeadStatuses = ['NEW', 'QUALIFIED', 'DISQUALIFIED', 'CONVERTED'] as const;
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
export const crmDuplicateDecisionInput = z.object({
  version, digest: z.string().regex(/^[a-f0-9]{64}$/), decision: z.enum(['LINK_EXISTING', 'CREATE_NEW', 'ESCALATE']),
  customerCode: customerCode.optional(), rationale: plain(3, 500)
}).strict().superRefine((value, ctx) => {
  if ((value.decision === 'LINK_EXISTING') !== (value.customerCode !== undefined)) ctx.addIssue({ code: 'custom', path: ['customerCode'], message: 'Choose a candidate customer to link, and only when linking.' });
});
export const crmTransferInput = z.object({ version, ownerId: uuid, reason: plain(3, 500) }).strict();

const page = z.coerce.number().int().min(1).max(100000).default(1);
export const crmLeadQuery = z.object({
  page,
  search: plain(0, 100).default(''),
  status: z.enum(['ALL', ...crmLeadStatuses]).default('ALL'),
  needsOwner: z.enum(['true', 'false']).default('false'),
  createdFrom: z.iso.date().optional(), createdTo: z.iso.date().optional()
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
export type CrmDuplicateDecisionInput = z.input<typeof crmDuplicateDecisionInput>;
export type CrmLeadQuery = z.input<typeof crmLeadQuery>;
export type CrmContactQuery = z.input<typeof crmContactQuery>;

export interface CrmContactSummary { id: string; displayName: string; jobTitle: string; active: boolean }
export interface CrmContact extends CrmContactSummary {
  /** CRM-13: restricted records hide their own details and refuse changes. */
  privacyRestricted: boolean;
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
  identityConfirmed: boolean; privacyRestricted: boolean; status: CrmLeadStatus; statusReason: string | null; qualifiedAt: string | null; customerCode: string | null;
  version: number; createdAt: string; updatedAt: string;
  contacts: CrmContactSummary[];
}
export type CrmDuplicateReason = 'NAME_EXACT' | 'NAME_SIMILAR' | 'EMAIL_SHARED' | 'PHONE_SHARED';
export type CrmDuplicateDecision = 'LINK_EXISTING' | 'CREATE_NEW' | 'ESCALATE';
export interface CrmDuplicateCandidate { customerCode: string; name: string; reasons: CrmDuplicateReason[] }
export interface CrmDuplicateReview { id: string; decision: CrmDuplicateDecision; customerCode: string | null; rationale: string; reviewerEmail: string; reviewedAt: string; current: boolean }
export interface CrmDuplicateQueueItem { id: string; number: string; displayName: string; status: CrmLeadStatus; reviewState: 'NOT_REVIEWED' | 'STALE' | 'ESCALATED' }
export interface CrmDuplicateCase {
  lead: { id: string; number: string; displayName: string; status: CrmLeadStatus; version: number };
  contacts: { displayName: string; email: string; phone: string }[];
  candidates: CrmDuplicateCandidate[]; truncated: boolean; digest: string; review: CrmDuplicateReview | null;
}
export interface CrmOwner { id: string; email: string; role: string }
/** The snapshot is null while a related contact or lead is under a privacy restriction. */
export interface CrmHistoryEntry { version: number; action: string; actorEmail: string | null; occurredAt: string; snapshot: unknown }
export interface CrmPage<T> { items: T[]; total: number; page: number; pageSize: number }

export const crmWinReasons = ['FIT_VALUE', 'EXISTING_RELATIONSHIP', 'OTHER'] as const;
export const crmLossReasons = ['PRICE', 'NO_FIT', 'TIMING', 'COMPETITOR', 'OTHER'] as const;
export const crmOpportunityStages = ['OPEN', 'WON', 'LOST'] as const;
const money = z.string().trim().regex(/^\d{1,12}(\.\d{1,2})?$/, 'Use an amount such as 1500 or 1500.50 (INR, up to 2 decimals).');
const opportunityFields = z.object({
  description: plain(3, 300),
  expectedCloseDate: z.iso.date(),
  estimatedValue: money.nullable().default(null)
}).strict();
export const crmOpportunityCreateInput = opportunityFields.extend({
  ownerId: uuid.optional(),
  link: z.union([z.object({ leadId: uuid }).strict(), z.object({ customerCode }).strict()])
}).strict();
export const crmOpportunityUpdateInput = opportunityFields.extend({ version }).strict();
const outcome = <T extends readonly [string, ...string[]]>(reasons: T) => z.object({ version, reason: z.enum(reasons), note: plain(0, 500).default('') }).strict()
  .refine(value => value.reason !== 'OTHER' || value.note.length >= 3, { path: ['note'], message: 'Explain the reason when you choose Other.' });
export const crmWinInput = outcome(crmWinReasons);
export const crmLoseInput = outcome(crmLossReasons);
export const crmOpportunityQuery = z.object({
  page, search: plain(0, 100).default(''), stage: z.enum(['ALL', ...crmOpportunityStages]).default('ALL'),
  ownerId: uuid.optional(), overdueClose: z.enum(['true', 'false']).default('false'), closedFrom: z.iso.date().optional(), closedTo: z.iso.date().optional()
}).strict();
export type CrmWinReason = typeof crmWinReasons[number];
export type CrmLossReason = typeof crmLossReasons[number];
export type CrmOpportunityStage = typeof crmOpportunityStages[number];
export type CrmOpportunityCreateInput = z.input<typeof crmOpportunityCreateInput>;
export type CrmOpportunityUpdateInput = z.input<typeof crmOpportunityUpdateInput>;
export type CrmWinInput = z.input<typeof crmWinInput>;
export type CrmLoseInput = z.input<typeof crmLoseInput>;
export type CrmOpportunityQuery = z.input<typeof crmOpportunityQuery>;
/** An estimate in INR for forecasting only. It is not booked revenue, an order or an invoice. */
export interface CrmOpportunity {
  id: string; number: string; description: string;
  leadId: string | null; leadNumber: string | null; leadName: string | null; customerCode: string | null; customerName: string | null;
  ownerId: string; ownerEmail: string; ownerEligible: boolean;
  expectedCloseDate: string; estimatedValue: string | null; currency: 'INR';
  stage: CrmOpportunityStage; outcomeReason: string | null; outcomeNote: string;
  /** The active Sales handoff (Pending or Acknowledged), if any. */
  handoff: { id: string; number: string; state: string } | null;
  version: number; createdAt: string; updatedAt: string;
}

export const crmActivityTypes = ['TASK', 'CALL', 'MEETING', 'NOTE'] as const;
export const crmActivityStates = ['OPEN', 'COMPLETED', 'CANCELLED'] as const;
const activityFields = z.object({
  type: z.enum(crmActivityTypes),
  subject: plain(3, 160),
  notes: plain(0, 500).default(''),
  dueDate: z.iso.date()
}).strict();
export const crmActivityCreateInput = activityFields.extend({
  assigneeId: uuid.optional(),
  link: z.union([z.object({ leadId: uuid }).strict(), z.object({ opportunityId: uuid }).strict()])
}).strict();
export const crmActivityUpdateInput = activityFields.extend({ version }).strict();
export const crmActivityCompleteInput = z.object({ version, note: plain(0, 500).default('') }).strict();
export const crmActivityReassignInput = z.object({ version, assigneeId: uuid, reason: plain(3, 500) }).strict();
export const crmActivityQuery = z.object({
  page, view: z.enum(['ALL', 'UPCOMING', 'OVERDUE', 'COMPLETED', 'CANCELLED']).default('UPCOMING'),
  mine: z.enum(['true', 'false']).default('false'), search: plain(0, 100).default(''),
  assigneeId: uuid.optional(), closedFrom: z.iso.date().optional(), closedTo: z.iso.date().optional()
}).strict();
export type CrmActivityType = typeof crmActivityTypes[number];
export type CrmActivityState = typeof crmActivityStates[number];
export type CrmActivityCreateInput = z.input<typeof crmActivityCreateInput>;
export type CrmActivityUpdateInput = z.input<typeof crmActivityUpdateInput>;
export type CrmActivityCompleteInput = z.input<typeof crmActivityCompleteInput>;
export type CrmActivityReassignInput = z.input<typeof crmActivityReassignInput>;
export type CrmActivityQuery = z.input<typeof crmActivityQuery>;
export interface CrmActivity {
  id: string; number: string; type: CrmActivityType; subject: string; notes: string;
  leadId: string | null; leadNumber: string | null; opportunityId: string | null; opportunityNumber: string | null; linkedName: string;
  assigneeId: string; assigneeEmail: string; assigneeEligible: boolean;
  dueDate: string; state: CrmActivityState; overdue: boolean; closeNote: string; closedAt: string | null;
  version: number; createdAt: string; updatedAt: string;
}
export interface CrmActivityPage extends CrmPage<CrmActivity> { today: string; timezone: string }

const conversionCode = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/, 'Use 1–32 letters, numbers, hyphens or underscores.').transform(value => value.toUpperCase());
export const crmConvertInput = z.discriminatedUnion('mode', [
  z.object({ version, mode: z.literal('LINK_EXISTING'), customerCode: conversionCode }).strict(),
  z.object({ version, mode: z.literal('CREATE_NEW'), customerCode: conversionCode, name: plain(1, 160) }).strict()
]);
export const crmConversionRequestInput = z.object({ version, customerCode: conversionCode, name: plain(1, 160), rationale: plain(3, 500) }).strict();
export const crmConversionApproveInput = z.object({ note: plain(0, 500).default('') }).strict();
export const crmConversionRejectInput = z.object({ reason: plain(3, 500) }).strict();
export type CrmConvertInput = z.input<typeof crmConvertInput>;
export type CrmConversionRequestInput = z.input<typeof crmConversionRequestInput>;
export type CrmConversionApproveInput = z.input<typeof crmConversionApproveInput>;
export type CrmConversionRejectInput = z.input<typeof crmConversionRejectInput>;
export interface CrmConversionRequest {
  id: string; leadId: string; leadNumber: string; leadName: string; customerCode: string; customerName: string; rationale: string;
  state: 'PENDING' | 'APPROVED' | 'REJECTED' | 'SUPERSEDED'; requestedByEmail: string; requestedAt: string;
  decidedByEmail: string | null; decidedAt: string | null; decisionNote: string; stale: boolean;
}
/** What a user may do to convert one lead right now, with the reasons anything is blocked. */
export interface CrmConversionContext {
  lead: { id: string; number: string; displayName: string; status: CrmLeadStatus; version: number; customerCode: string | null };
  review: { decision: CrmDuplicateDecision; current: boolean } | null;
  blockers: string[];
  /** Present only when the caller may link existing customers and the duplicate review confirmed one. */
  customer: { code: string; name: string } | null;
  can: { link: boolean; create: boolean; request: boolean };
  request: CrmConversionRequest | null;
}

export const crmHandoffCreateInput = z.object({ opportunityId: uuid, version, nextAction: plain(3, 300) }).strict();
export const crmHandoffAcknowledgeInput = z.object({ version, note: plain(0, 500).default('') }).strict();
export const crmHandoffQuery = z.object({
  page, state: z.enum(['ALL', 'PENDING', 'ACKNOWLEDGED', 'WITHDRAWN']).default('ALL'), search: plain(0, 100).default('')
}).strict();
export type CrmHandoffCreateInput = z.input<typeof crmHandoffCreateInput>;
export type CrmHandoffAcknowledgeInput = z.input<typeof crmHandoffAcknowledgeInput>;
export type CrmHandoffQuery = z.input<typeof crmHandoffQuery>;
/**
 * Frozen information handed to Sales: source identifiers plus a minimal customer, contact and opportunity summary.
 * Contact email, phone and addresses are deliberately omitted. The value is a forecast estimate, not revenue.
 */
export interface CrmHandoffPayload {
  source: { opportunityId: string; opportunityNumber: string; leadId: string | null; leadNumber: string | null; customerCode: string };
  customer: { code: string; name: string };
  opportunity: { description: string; expectedCloseDate: string; estimatedValue: string | null; currency: 'INR'; outcomeReason: string | null; ownerEmail: string };
  contacts: { id: string; displayName: string; jobTitle: string }[];
  nextAction: string;
}
export interface CrmHandoff {
  id: string; number: string; state: 'PENDING' | 'ACKNOWLEDGED' | 'WITHDRAWN';
  opportunityId: string; opportunityNumber: string; leadId: string | null; customerCode: string; customerName: string;
  nextAction: string; payload: CrmHandoffPayload; receiver: string;
  senderEmail: string; sentAt: string; acknowledgedByEmail: string | null; acknowledgedAt: string | null; ackNote: string;
  withdrawnByEmail: string | null; withdrawnAt: string | null; withdrawReason: string; version: number; createdAt: string; updatedAt: string;
}
export interface CrmHandoffCheck { blockers: string[]; preview: Omit<CrmHandoffPayload, 'nextAction'> | null; existing: { id: string; number: string; state: string } | null }

export const crmPipelineQuery = z.object({ from: z.iso.date().optional(), to: z.iso.date().optional() }).strict()
  .refine(value => !value.from || !value.to || value.from <= value.to, { path: ['from'], message: 'The start date must not be after the end date.' })
  .refine(value => !value.from || !value.to || (Date.parse(value.to) - Date.parse(value.from)) / 86400000 <= 366, { path: ['to'], message: 'Choose a period of at most 366 days.' });
export type CrmPipelineQuery = z.input<typeof crmPipelineQuery>;
/** Count, summed INR estimate, and how many of the counted opportunities carry an estimate (the sum covers only those). */
export interface CrmPipelineGroup { count: number; value: string; withValue: number }
/**
 * Scoped pipeline report. Every figure is computed only over records the caller can already read, in one consistent snapshot, using
 * today's date and the period in the business timezone. Values are INR forecast estimates, never orders, revenue or cash.
 */
export interface CrmPipeline {
  asOf: string; today: string; timezone: string; currency: 'INR'; period: { from: string; to: string };
  open: CrmPipelineGroup; openPastExpectedClose: CrmPipelineGroup;
  openByCloseMonth: (CrmPipelineGroup & { month: string })[];
  openByOwner: (CrmPipelineGroup & { ownerId: string; ownerEmail: string })[];
  closed: { won: CrmPipelineGroup; lost: CrmPipelineGroup; winRate: number | null; winReasons: { reason: string; count: number }[]; lossReasons: { reason: string; count: number }[] };
  leads: { byStatus: Record<CrmLeadStatus, number>; createdInPeriod: number; convertedOfCreated: number; disqualifiedOfCreated: number; conversionRate: number | null };
  activities: { open: number; overdue: number; dueNext7Days: number; completedInPeriod: number; cancelledInPeriod: number; overdueByAssignee: { assigneeId: string; assigneeEmail: string; count: number }[] };
}

// CRM-12: reviewed CSV import of leads or contacts. All-or-nothing; it creates new records only and never links by matching.
export const crmImportKinds = ['LEAD', 'CONTACT'] as const;
export const crmImportMaxRows = 100;
export const crmImportMaxBytes = 65536;
export const crmImportColumns = {
  LEAD: { required: ['leadName', 'nextAction', 'contactName'], optional: ['source', 'ownerEmail', 'nextActionDue', 'businessNeed', 'jobTitle', 'email', 'phone'] },
  CONTACT: { required: ['contactName'], optional: ['jobTitle', 'email', 'phone', 'customerCode', 'supplierCode'] }
} as const;
export const crmImportPreviewInput = z.object({
  kind: z.enum(crmImportKinds),
  fileText: z.string().min(1).max(crmImportMaxBytes).refine(value => new TextEncoder().encode(value).length <= crmImportMaxBytes, 'The file is larger than 64 KiB.'),
  defaultOwnerId: uuid.nullable().default(null),
  defaultSource: crmSource.nullable().default(null)
}).strict();
export const crmImportCommitInput = z.object({ digest: z.string().regex(/^[a-f0-9]{64}$/), reviewed: z.literal(true), acknowledgeCandidates: z.boolean().default(false) }).strict();
export const crmImportQuery = z.object({ page }).strict();
export type CrmImportKind = typeof crmImportKinds[number];
export type CrmImportPreviewInput = z.input<typeof crmImportPreviewInput>;
export type CrmImportCommitInput = z.input<typeof crmImportCommitInput>;
/** Row 0 refers to the file as a whole. Messages never repeat cell values. */
export interface CrmImportIssue { row: number; field: string; message: string }
export type CrmImportWarningCode = 'CUSTOMER_NAME' | 'CONTACT_EMAIL' | 'CONTACT_PHONE' | 'LEAD_NAME' | 'FILE_SHARED';
export interface CrmImportWarning { row: number; code: CrmImportWarningCode; message: string; customers: { code: string; name: string }[] }
export interface CrmImportRow {
  row: number; leadName: string | null; contactName: string; jobTitle: string; email: string; phone: string;
  ownerEmail: string | null; source: CrmSource | null; nextAction: string | null; nextActionDue: string | null; businessNeed: string | null; party: string | null;
}
export interface CrmImportPreview {
  /** Present only when the file has no errors and can be committed. */
  id: string | null; digest: string | null; expiresAt: string | null;
  kind: CrmImportKind; count: number; errors: CrmImportIssue[]; warnings: CrmImportWarning[]; rows: CrmImportRow[];
}
export interface CrmImportResult { id: string; kind: CrmImportKind; count: number; records: { row: number; id: string; number: string | null }[] }
export interface CrmImportBatch { id: string; kind: CrmImportKind; state: 'PREVIEWED' | 'COMMITTED' | 'DISCARDED' | 'EXPIRED'; count: number; warningCount: number; createdAt: string; expiresAt: string; committedAt: string | null }

export interface CrmAPI {
  crmImportOwners(): Promise<Result<CrmOwner[]>>;
  crmImportList(page: number): Promise<Result<CrmPage<CrmImportBatch>>>;
  crmImportPreview(input: CrmImportPreviewInput, key: string): Promise<Result<CrmImportPreview>>;
  crmImportCommit(id: string, input: CrmImportCommitInput, key: string): Promise<Result<CrmImportResult>>;
  crmImportDiscard(id: string, key: string): Promise<Result<CrmImportBatch>>;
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
  crmDuplicateQueue(page: number): Promise<Result<CrmPage<CrmDuplicateQueueItem>>>;
  crmDuplicateCase(leadId: string): Promise<Result<CrmDuplicateCase>>;
  crmDuplicateDecide(leadId: string, input: CrmDuplicateDecisionInput, key: string): Promise<Result<CrmDuplicateCase>>;
  crmListOpportunities(query: CrmOpportunityQuery): Promise<Result<CrmPage<CrmOpportunity>>>;
  crmGetOpportunity(id: string): Promise<Result<CrmOpportunity>>;
  crmOpportunityHistory(id: string): Promise<Result<CrmHistoryEntry[]>>;
  crmCreateOpportunity(input: CrmOpportunityCreateInput, key: string): Promise<Result<CrmOpportunity>>;
  crmUpdateOpportunity(id: string, input: CrmOpportunityUpdateInput, key: string): Promise<Result<CrmOpportunity>>;
  crmWinOpportunity(id: string, input: CrmWinInput, key: string): Promise<Result<CrmOpportunity>>;
  crmLoseOpportunity(id: string, input: CrmLoseInput, key: string): Promise<Result<CrmOpportunity>>;
  crmReopenOpportunity(id: string, input: CrmReasonInput, key: string): Promise<Result<CrmOpportunity>>;
  crmTransferOpportunity(id: string, input: CrmTransferInput, key: string): Promise<Result<CrmOpportunity>>;
  crmListActivities(query: CrmActivityQuery): Promise<Result<CrmActivityPage>>;
  crmGetActivity(id: string): Promise<Result<CrmActivity>>;
  crmActivityHistory(id: string): Promise<Result<CrmHistoryEntry[]>>;
  crmCreateActivity(input: CrmActivityCreateInput, key: string): Promise<Result<CrmActivity>>;
  crmUpdateActivity(id: string, input: CrmActivityUpdateInput, key: string): Promise<Result<CrmActivity>>;
  crmCompleteActivity(id: string, input: CrmActivityCompleteInput, key: string): Promise<Result<CrmActivity>>;
  crmCancelActivity(id: string, input: CrmReasonInput, key: string): Promise<Result<CrmActivity>>;
  crmReassignActivity(id: string, input: CrmActivityReassignInput, key: string): Promise<Result<CrmActivity>>;
  crmConversionContext(leadId: string): Promise<Result<CrmConversionContext>>;
  crmConvertLead(leadId: string, input: CrmConvertInput, key: string): Promise<Result<CrmLead>>;
  crmRequestConversion(leadId: string, input: CrmConversionRequestInput, key: string): Promise<Result<CrmConversionRequest>>;
  crmListConversionRequests(page: number): Promise<Result<CrmPage<CrmConversionRequest>>>;
  crmApproveConversion(id: string, input: CrmConversionApproveInput, key: string): Promise<Result<CrmConversionRequest>>;
  crmRejectConversion(id: string, input: CrmConversionRejectInput, key: string): Promise<Result<CrmConversionRequest>>;
  crmHandoffCheck(opportunityId: string): Promise<Result<CrmHandoffCheck>>;
  crmListHandoffs(query: CrmHandoffQuery): Promise<Result<CrmPage<CrmHandoff>>>;
  crmGetHandoff(id: string): Promise<Result<CrmHandoff>>;
  crmHandoffHistory(id: string): Promise<Result<CrmHistoryEntry[]>>;
  crmCreateHandoff(input: CrmHandoffCreateInput, key: string): Promise<Result<CrmHandoff>>;
  crmAcknowledgeHandoff(id: string, input: CrmHandoffAcknowledgeInput, key: string): Promise<Result<CrmHandoff>>;
  crmWithdrawHandoff(id: string, input: CrmReasonInput, key: string): Promise<Result<CrmHandoff>>;
  crmPipeline(query: CrmPipelineQuery): Promise<Result<CrmPipeline>>;
  crmListContacts(query: CrmContactQuery): Promise<Result<CrmPage<CrmContact>>>;
  crmGetContact(id: string): Promise<Result<CrmContact>>;
  crmContactHistory(id: string): Promise<Result<CrmHistoryEntry[]>>;
  crmCreateContact(input: CrmContactCreateInput, key: string): Promise<Result<CrmContact>>;
  crmUpdateContact(id: string, input: CrmContactUpdateInput, key: string): Promise<Result<CrmContact>>;
  crmLinkContact(id: string, input: CrmContactLinkInput, key: string): Promise<Result<CrmContact>>;
  crmUnlinkContact(id: string, input: CrmContactLinkInput, key: string): Promise<Result<CrmContact>>;
}
