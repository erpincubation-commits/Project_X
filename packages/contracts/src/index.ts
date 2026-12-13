import { z } from 'zod';
import type { Page, Supplier, Item, SupplierInput, ItemInput, SupplierUpdateInput, ItemUpdateInput, ProcurementQuery, PurchaseRequest, PurchaseRequestInput, PurchaseRequestUpdateInput, SubmitRequestInput, DecideRequestInput, RecordHistory, Approver } from './procurement';
export * from './procurement';
export * from './books';
export * from './trade';
export * from './invoice-import';
export * from './operations';
export * from './crm';
import type { OperationsAPI } from './operations';
import type { BooksAPI } from './books';
import type { TradeAPI } from './trade';
import type { CrmAPI } from './crm';

export const customerInput = z.object({
  code: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/, 'Use 1–32 letters, numbers, hyphens or underscores.').transform(value => value.toUpperCase()),
  name: z.string().trim().min(1, 'Enter the customer name.').max(160).refine(value => !/[\x00-\x1f\x7f]/.test(value), 'Control characters are not allowed.')
}).strict();
export const loginInput = z.object({
  email: z.email().max(254).transform(value => value.toLowerCase()),
  password: z.string().min(1).max(128)
}).strict();
export const passwordInput = z.string().min(12, 'Use at least 12 characters.').max(128)
  .refine(value => new TextEncoder().encode(value).length <= 72, 'Use at most 72 UTF-8 bytes.');
export const changePasswordInput = z.object({ currentPassword: loginInput.shape.password, newPassword: passwordInput }).strict();
export const setupInput = z.object({ email: loginInput.shape.email, password: passwordInput, setupToken: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
export const mfaInput = z.object({ challenge: z.string().regex(/^[a-f0-9]{64}$/), code: z.string().trim().min(6).max(40) }).strict();
export const roleInput = z.enum(['admin', 'reader', 'identity_admin', 'auditor', 'requester', 'business_approver', 'purchasing', 'accountant', 'inventory_manager', 'sales_representative', 'sales_manager', 'customer_data_steward']);
export const createUserInput = z.object({ email: loginInput.shape.email, password: passwordInput, role: roleInput }).strict();
export const updateUserInput = z.object({ role: roleInput, active: z.boolean() }).strict();
export type Role = z.infer<typeof roleInput>;
export type Permission = 'customers.read' | 'customers.create' | 'users.manage' | 'audit.read' | 'masters.read' | 'masters.manage' | 'masters.history' | 'requests.read' | 'requests.read.all' | 'requests.create' | 'requests.decide' | 'books.read' | 'books.setup' | 'books.manage' | 'journals.post' | 'inventory.manage' | 'inventory.read' | 'orders.read' | 'orders.manage' | 'receipts.manage' | 'payables.read' | 'payables.manage' | 'invoice.resolve' | 'payments.read' | 'payments.manage' | 'payments.decide' | 'receivables.manage' | 'tax.manage' | 'imports.manage' | 'privacy.manage'
  | 'crm.leads.read' | 'crm.leads.read.all' | 'crm.leads.manage' | 'crm.leads.assign' | 'crm.leads.reopen'
  | 'crm.contacts.read' | 'crm.contacts.read.all' | 'crm.contacts.manage' | 'crm.contacts.link' | 'crm.duplicates.review'
  | 'crm.opportunities.read' | 'crm.opportunities.read.all' | 'crm.opportunities.manage' | 'crm.opportunities.customer' | 'crm.opportunities.reopen'
  | 'crm.activities.read' | 'crm.activities.read.all' | 'crm.activities.manage'
  | 'crm.leads.convert' | 'crm.leads.link_customer'
  | 'crm.handoffs.read' | 'crm.handoffs.read.all' | 'crm.handoffs.manage' | 'crm.handoffs.acknowledge'
  | 'crm.pipeline.read' | 'crm.imports.manage';
export const rolePermissions: Record<Role, readonly Permission[]> = {
  admin: ['imports.manage','privacy.manage','customers.read', 'customers.create', 'users.manage', 'audit.read', 'masters.read', 'masters.manage', 'masters.history', 'requests.read', 'requests.read.all', 'requests.create','books.read','books.setup','inventory.read','orders.read','payables.read','payments.read'],
  reader: ['customers.read'], identity_admin: ['users.manage'],
  auditor: ['customers.read', 'audit.read', 'masters.read', 'masters.history', 'requests.read', 'requests.read.all','books.read','inventory.read','orders.read','payables.read','payments.read'],
  requester: ['masters.read', 'requests.read', 'requests.create'],
  business_approver: ['masters.read', 'requests.read', 'requests.create', 'requests.decide','orders.read','invoice.resolve','payments.read','payments.decide'],
  purchasing: ['imports.manage','masters.read', 'masters.manage', 'masters.history', 'requests.read', 'requests.read.all', 'requests.create','orders.read','orders.manage'],
  accountant:['masters.read','books.read','books.manage','journals.post','inventory.read','orders.read','payables.read','payables.manage','payments.read','payments.manage','receivables.manage','tax.manage'],
  inventory_manager:['masters.read','inventory.read','inventory.manage','orders.read','receipts.manage'],
  // CRM roles (CRM-01 decisions, 2 Dec 2026). Existing roles intentionally receive no CRM access.
  sales_representative:['crm.leads.read','crm.leads.manage','crm.contacts.read','crm.contacts.manage','crm.opportunities.read','crm.opportunities.manage','crm.activities.read','crm.activities.manage','crm.leads.convert','crm.handoffs.read','crm.handoffs.manage','crm.pipeline.read'],
  sales_manager:['crm.leads.read','crm.leads.read.all','crm.leads.manage','crm.leads.assign','crm.leads.reopen','crm.contacts.read','crm.contacts.read.all','crm.contacts.manage','crm.opportunities.read','crm.opportunities.read.all','crm.opportunities.manage','crm.opportunities.customer','crm.opportunities.reopen','crm.activities.read','crm.activities.read.all','crm.activities.manage','crm.leads.convert','crm.leads.link_customer','crm.handoffs.read','crm.handoffs.read.all','crm.handoffs.manage','crm.handoffs.acknowledge','crm.pipeline.read'],
  customer_data_steward:['crm.contacts.read','crm.contacts.read.all','crm.contacts.manage','crm.contacts.link','crm.duplicates.review','crm.imports.manage','customers.read','masters.read']
};
export interface RecoveryCase { id: string; email: string; status: 'PENDING' | 'ISSUED'; requestedBy: string; approvedBy: string | null; createdAt: string; expiresAt: string | null }
export interface SetupStatus { setupRequired: boolean }
export interface AuthChallenge { challenge: string; mfaRequired: true; enrollment?: { secret: string; uri: string } }
export type MfaPrompt = Omit<AuthChallenge, 'challenge'>;
export interface SessionResult { token: string; user: User; recoveryCodes?: string[] }
export interface SignedIn { user: User; recoveryCodes?: string[] }
export interface ManagedUser { id: string; email: string; role: Role; active: boolean; mfaEnabled: boolean }
export interface AuditEvent { id: string; actorId: string | null; action: string; entityType: string; entityId: string; occurredAt: string; changes: unknown }
export type CustomerInput = z.infer<typeof customerInput>;
export interface Customer { code: string; name: string; createdAt: string }
export interface User { id: string; email: string; role: Role; permissions: readonly Permission[] }
export interface CustomerPage { items: Customer[]; total: number; page: number; pageSize: number }
export type Result<T> = { ok: true; data: T } | { ok: false; error: string; status?: number };
export interface DesktopAPI extends BooksAPI, TradeAPI, OperationsAPI, CrmAPI {
  openLogs(): Promise<Result<null>>;
  reportError(kind: 'render' | 'script' | 'promise' | 'action'): Promise<void>;
  getServer(): Promise<string>;
  connect(url: string): Promise<Result<{ status: string }>>;
  setupStatus(): Promise<Result<SetupStatus>>;
  setup(input: z.infer<typeof setupInput>): Promise<Result<MfaPrompt>>;
  login(input: z.infer<typeof loginInput>): Promise<Result<MfaPrompt>>;
  verifyMfa(input: { code: string }): Promise<Result<SignedIn>>;
  me(): Promise<Result<User>>;
  recoveryCases(): Promise<Result<RecoveryCase[]>>;
  requestRecovery(input: { email: string; verified: true }): Promise<Result<{id:string}>>;
  approveRecovery(id: string): Promise<Result<{token:string;expiresInSeconds:number}>>;
  cancelRecovery(id: string): Promise<Result<null>>;
  redeemRecovery(input: { token: string; newPassword: string }): Promise<Result<null>>;
  revokeSessions(): Promise<Result<null>>;
  changePassword(input: z.infer<typeof changePasswordInput>): Promise<Result<null>>;
  listUsers(): Promise<Result<ManagedUser[]>>;
  createUser(input: z.infer<typeof createUserInput>): Promise<Result<ManagedUser>>;
  updateUser(id: string, input: z.infer<typeof updateUserInput>): Promise<Result<ManagedUser>>;
  listAudit(page: number): Promise<Result<{ items: AuditEvent[]; page: number }>>;
  logout(): Promise<Result<null>>;
  listCustomers(page: number): Promise<Result<CustomerPage>>;
  createCustomer(input: CustomerInput, requestId: string): Promise<Result<Customer>>;
  listSuppliers(query: Partial<import('./procurement').SupplierQuery>): Promise<Result<Page<Supplier>>>;
  findSupplierDuplicates(query: import('./procurement').SupplierDuplicateQuery): Promise<Result<import('./procurement').SupplierDuplicateResult>>;
  createSupplier(input: SupplierInput, requestId: string): Promise<Result<Supplier>>;
  updateSupplier(id: string, input: SupplierUpdateInput, requestId: string): Promise<Result<Supplier>>;
  supplierQualification(id:string):Promise<Result<{qualification:import('./procurement').SupplierQualification|null}>>;
  submitSupplierQualification(id:string,input:import('./procurement').SupplierQualificationInput,requestId:string):Promise<Result<import('./procurement').SupplierQualification>>;
  decideSupplierQualification(id:string,input:import('./procurement').SupplierQualificationDecision,requestId:string):Promise<Result<import('./procurement').SupplierQualification>>;
  listItems(query: Partial<ProcurementQuery>): Promise<Result<Page<Item>>>;
  createItem(input: ItemInput, requestId: string): Promise<Result<Item>>;
  updateItem(id: string, input: ItemUpdateInput, requestId: string): Promise<Result<Item>>;
  listPurchaseRequests(query: Partial<ProcurementQuery>): Promise<Result<Page<PurchaseRequest>>>;
  getPurchaseRequest(id: string): Promise<Result<PurchaseRequest>>;
  createPurchaseRequest(input: PurchaseRequestInput, requestId: string): Promise<Result<PurchaseRequest>>;
  updatePurchaseRequest(id: string, input: PurchaseRequestUpdateInput, requestId: string): Promise<Result<PurchaseRequest>>;
  submitPurchaseRequest(id: string, input: SubmitRequestInput, requestId: string): Promise<Result<PurchaseRequest>>;
  withdrawPurchaseRequest(id: string, input: { version: number }, requestId: string): Promise<Result<PurchaseRequest>>;
  purchaseRequestOverview(): Promise<Result<import('./procurement').RequestOverview>>;
  approvalWorkload(page:number): Promise<Result<import('./procurement').ApprovalWorkload>>;
  approvalHolding(input:{from:string;to:string;page:number}):Promise<Result<import('./procurement').ApprovalHolding>>;
  approvalCycles(input:{from:string;to:string;page:number}):Promise<Result<import('./procurement').ApprovalCycles>>;
  listSupplierQuotes(requestId:string): Promise<Result<import('./procurement').SupplierQuote[]>>;
  listQuoteRecommendations(requestId:string): Promise<Result<import('./procurement').QuoteRecommendation[]>>;
  recommendSupplierQuote(id:string,input:import('./procurement').RecommendQuoteInput,requestId:string): Promise<Result<import('./procurement').QuoteRecommendation>>;
  createSupplierQuote(input:import('./procurement').SupplierQuoteInput,requestId:string): Promise<Result<import('./procurement').SupplierQuote>>;
  withdrawSupplierQuote(id:string,input:import('./procurement').WithdrawQuoteInput,requestId:string): Promise<Result<import('./procurement').SupplierQuote>>;
  reassignPurchaseRequest(id: string, input: SubmitRequestInput, requestId: string): Promise<Result<PurchaseRequest>>;
  handoffPurchaseRequest(id:string,input:import('./procurement').HandoffRequestInput,requestId:string):Promise<Result<PurchaseRequest>>;
  decidePurchaseRequest(id: string, input: DecideRequestInput, requestId: string): Promise<Result<PurchaseRequest>>;
  listApprovers(): Promise<Result<Approver[]>>;
  recordHistory(kind: 'supplier' | 'item' | 'purchase_request', id: string): Promise<Result<RecordHistory[]>>;
}
