import React, { useEffect, useRef, useState } from 'react';
import type { User, Result, CrmLead, CrmContact, CrmOwner, CrmHistoryEntry, CrmPage, CrmAddress, CrmSource, CrmLeadStatus, Supplier, CrmDuplicateCase, CrmDuplicateQueueItem, CrmDuplicateReason, CrmDuplicateDecision, CrmOpportunity, CrmOpportunityStage, CrmActivity, CrmActivityPage, CrmActivityType, CrmConversionContext, CrmConversionRequest, CrmHandoff, CrmHandoffCheck, CrmPipeline, CrmPipelineGroup } from '@erp/contracts';
import { crmLeadSources, crmWinReasons, crmLossReasons, crmActivityTypes } from '@erp/contracts';
import { WorkspaceNavigation } from './workspace-navigation';
import { CrmImport } from './crm-import';
import './crm.css';

const sourceLabels: Record<CrmSource, string> = { REFERRAL: 'Referral', DIRECT_ENQUIRY: 'Direct enquiry', OTHER: 'Other' };
const statusLabels: Record<CrmLeadStatus, string> = { NEW: 'New', QUALIFIED: 'Qualified', DISQUALIFIED: 'Disqualified', CONVERTED: 'Converted' };
const reasonLabels: Record<CrmDuplicateReason, string> = { NAME_EXACT: 'Same name', NAME_SIMILAR: 'Similar name', EMAIL_SHARED: 'Email also used by a contact of this customer', PHONE_SHARED: 'Phone also used by a contact of this customer' };
const decisionLabels: Record<CrmDuplicateDecision, string> = { LINK_EXISTING: 'Link to an existing customer', CREATE_NEW: 'Create a new customer later', ESCALATE: 'Escalate to another steward' };
const stageLabels: Record<CrmOpportunityStage, string> = { OPEN: 'Open', WON: 'Won', LOST: 'Lost' };
const outcomeLabels: Record<string, string> = { FIT_VALUE: 'Fit / value', EXISTING_RELATIONSHIP: 'Existing relationship', PRICE: 'Price', NO_FIT: 'No fit', TIMING: 'Timing', COMPETITOR: 'Competitor', OTHER: 'Other' };
const activityTypeLabels: Record<CrmActivityType, string> = { TASK: 'Task', CALL: 'Call', MEETING: 'Meeting', NOTE: 'Interaction note' };
const activityViewLabels = { UPCOMING: 'Upcoming', OVERDUE: 'Overdue', COMPLETED: 'Completed', CANCELLED: 'Cancelled', ALL: 'All' } as const;
type ContactDraft = { displayName: string; jobTitle: string; email: string; phone: string };
const emptyContact: ContactDraft = { displayName: '', jobTitle: '', email: '', phone: '' };
const emptyAddress: CrmAddress = { label: '', line1: '', line2: '', city: '', region: '', postalCode: '', countryCode: '' };

function ContactFields({ prefix, value, onChange }: { prefix: string; value: ContactDraft; onChange: (value: ContactDraft) => void }) {
  const field = (name: keyof ContactDraft, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) =>
    <div className="crm-field"><label htmlFor={`${prefix}-${name}`}>{label}</label><input id={`${prefix}-${name}`} value={value[name]} onChange={e => onChange({ ...value, [name]: e.target.value })} {...props}/></div>;
  return <div className="crm-grid">
    {field('displayName', 'Contact name', { required: true, maxLength: 160 })}
    {field('jobTitle', 'Job title (optional)', { maxLength: 120 })}
    {field('email', 'Work email (optional)', { type: 'email', maxLength: 254 })}
    {field('phone', 'Work phone (optional)', { maxLength: 40, pattern: '[0-9+()\\-. ]*' })}
  </div>;
}

function History({ entries }: { entries: CrmHistoryEntry[] }) {
  return <details className="crm-history"><summary>History ({entries.length})</summary><ol>{entries.map(entry =>
    <li key={entry.version + entry.action}><strong>{entry.action.replaceAll('_', ' ')}</strong> · version {entry.version} · {entry.actorEmail || 'system'} · {new Date(entry.occurredAt).toLocaleString()}</li>)}</ol></details>;
}

export function CrmWorkspace({ user, expired }: { user: User; expired: () => void }) {
  const can = (permission: string) => user.permissions.includes(permission as never);
  const canLeads = can('crm.leads.read'), canManage = can('crm.leads.manage'), canLink = can('crm.contacts.link');
  const [tab, setTab] = useState<'leads' | 'opportunities' | 'activities' | 'contacts' | 'duplicates' | 'conversions' | 'handoffs' | 'pipeline' | 'import'>(canLeads ? 'leads' : can('crm.contacts.read') ? 'contacts' : 'conversions'), canConversionReview = can('customers.create'), canHandoffs = can('crm.handoffs.read'), canPipeline = can('crm.pipeline.read'), canReview = can('crm.duplicates.review'), canImport = can('crm.imports.manage'), canOpportunities = can('crm.opportunities.read'), canOpportunityEdit = can('crm.opportunities.manage'), canActivities = can('crm.activities.read'), canActivityEdit = can('crm.activities.manage');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [message, setMessage] = useState('');
  const pending = useRef(new Map<string, string>()), running = useRef(false);

  // Leads
  const [leads, setLeads] = useState<CrmPage<CrmLead> | null>(null), [leadSearch, setLeadSearch] = useState(''), [leadStatus, setLeadStatus] = useState<'ALL' | CrmLeadStatus>('ALL'), [leadPage, setLeadPage] = useState(1), [needsOwner, setNeedsOwner] = useState(false);
  const [transferOwner, setTransferOwner] = useState(''), [transferReason, setTransferReason] = useState('');
  const [lead, setLead] = useState<CrmLead | null>(null), [leadHistory, setLeadHistory] = useState<CrmHistoryEntry[]>([]);
  const [owners, setOwners] = useState<CrmOwner[]>([]);
  const [newLead, setNewLead] = useState({ displayName: '', source: '' as '' | CrmSource, ownerId: user.id, nextAction: '', nextActionDue: '', businessNeed: '' });
  const [newLeadContactMode, setNewLeadContactMode] = useState<'new' | 'existing'>('new'), [newLeadContact, setNewLeadContact] = useState<ContactDraft>(emptyContact), [newLeadContactId, setNewLeadContactId] = useState('');
  const [leadEdit, setLeadEdit] = useState({ displayName: '', source: '' as '' | CrmSource, nextAction: '', nextActionDue: '', businessNeed: '' });
  const [identityConfirmed, setIdentityConfirmed] = useState(false), [reason, setReason] = useState('');
  const [addMode, setAddMode] = useState<'new' | 'existing'>('new'), [addContact, setAddContact] = useState<ContactDraft>(emptyContact), [addContactId, setAddContactId] = useState('');
  const [pickable, setPickable] = useState<CrmContact[]>([]);

  // Opportunities
  const [opps, setOpps] = useState<CrmPage<CrmOpportunity> | null>(null), [oppPage, setOppPage] = useState(1), [oppSearch, setOppSearch] = useState(''), [oppStage, setOppStage] = useState<'ALL' | CrmOpportunityStage>('ALL');
  const [opp, setOpp] = useState<CrmOpportunity | null>(null), [oppHistory, setOppHistory] = useState<CrmHistoryEntry[]>([]);
  const [newOpp, setNewOpp] = useState({ description: '', expectedCloseDate: '', estimatedValue: '', ownerId: user.id, linkKind: 'lead' as 'lead' | 'customer', leadId: '', customerCode: '' });
  const [qualifiedLeads, setQualifiedLeads] = useState<CrmLead[]>([]), [leadFind, setLeadFind] = useState('');
  const [oppEdit, setOppEdit] = useState({ description: '', expectedCloseDate: '', estimatedValue: '' });
  const [outcome, setOutcome] = useState<'WON' | 'LOST'>('WON'), [outcomeReason, setOutcomeReason] = useState('FIT_VALUE'), [outcomeNote, setOutcomeNote] = useState(''), [oppReopenReason, setOppReopenReason] = useState('');
  const [oppTransferOwner, setOppTransferOwner] = useState(''), [oppTransferReason, setOppTransferReason] = useState('');

  // Pipeline report and its drill-through filters
  const [pipe, setPipe] = useState<CrmPipeline | null>(null), [pipeFrom, setPipeFrom] = useState(''), [pipeTo, setPipeTo] = useState('');
  type Drill = { label: string; ownerId?: string; overdueClose?: boolean; closedFrom?: string; closedTo?: string; createdFrom?: string; createdTo?: string; assigneeId?: string };
  const [oppDrill, setOppDrill] = useState<Drill | null>(null), [leadDrill, setLeadDrill] = useState<Drill | null>(null), [actDrill, setActDrill] = useState<Drill | null>(null);

  // Sales handoffs
  const [handoffs, setHandoffs] = useState<CrmPage<CrmHandoff> | null>(null), [handoffPage, setHandoffPage] = useState(1), [handoffState, setHandoffState] = useState<'ALL' | CrmHandoff['state']>('ALL'), [handoffSearch, setHandoffSearch] = useState('');
  const [handoff, setHandoff] = useState<CrmHandoff | null>(null), [handoffHistory, setHandoffHistory] = useState<CrmHistoryEntry[]>([]), [handoffCheck, setHandoffCheck] = useState<CrmHandoffCheck | null>(null);
  const [handoffNext, setHandoffNext] = useState(''), [handoffNote, setHandoffNote] = useState(''), [handoffReason, setHandoffReason] = useState('');

  // Conversion
  const [convCtx, setConvCtx] = useState<CrmConversionContext | null>(null), [convCode, setConvCode] = useState(''), [convName, setConvName] = useState(''), [convRationale, setConvRationale] = useState('');
  const [convReqs, setConvReqs] = useState<CrmPage<CrmConversionRequest> | null>(null), [convPage, setConvPage] = useState(1), [convText, setConvText] = useState('');

  // Activities
  const [acts, setActs] = useState<CrmActivityPage | null>(null), [actPage, setActPage] = useState(1), [actView, setActView] = useState<keyof typeof activityViewLabels>('UPCOMING'), [actMine, setActMine] = useState(false), [actSearch, setActSearch] = useState('');
  const [act, setAct] = useState<CrmActivity | null>(null), [actHistory, setActHistory] = useState<CrmHistoryEntry[]>([]);
  const [newAct, setNewAct] = useState({ type: 'TASK' as CrmActivityType, subject: '', notes: '', dueDate: '', assigneeId: user.id, linkKind: 'lead' as 'lead' | 'opportunity', linkId: '', find: '' });
  const [linkOptions, setLinkOptions] = useState<{ id: string; label: string }[]>([]);
  const [actEdit, setActEdit] = useState({ type: 'TASK' as CrmActivityType, subject: '', notes: '', dueDate: '' });
  const [actCompleteNote, setActCompleteNote] = useState(''), [actCancelReason, setActCancelReason] = useState(''), [actReassignTo, setActReassignTo] = useState(''), [actReassignReason, setActReassignReason] = useState('');

  // Duplicate review
  const [dupQueue, setDupQueue] = useState<CrmPage<CrmDuplicateQueueItem> | null>(null), [dupPage, setDupPage] = useState(1), [dupCase, setDupCase] = useState<CrmDuplicateCase | null>(null);
  const [dupDecision, setDupDecision] = useState<CrmDuplicateDecision>('CREATE_NEW'), [dupCustomer, setDupCustomer] = useState(''), [dupRationale, setDupRationale] = useState('');

  // Contacts
  const [contacts, setContacts] = useState<CrmPage<CrmContact> | null>(null), [contactSearch, setContactSearch] = useState(''), [activeOnly, setActiveOnly] = useState(false), [contactPage, setContactPage] = useState(1);
  const [contact, setContact] = useState<CrmContact | null>(null), [contactHistory, setContactHistory] = useState<CrmHistoryEntry[]>([]);
  const [contactEdit, setContactEdit] = useState<ContactDraft & { active: boolean; addresses: CrmAddress[] }>({ ...emptyContact, active: true, addresses: [] });
  const [partyKind, setPartyKind] = useState<'customer' | 'supplier'>('customer'), [customerCode, setCustomerCode] = useState(''), [supplierSearch, setSupplierSearch] = useState(''), [suppliers, setSuppliers] = useState<Supplier[]>([]), [supplierId, setSupplierId] = useState('');
  const [standalone, setStandalone] = useState<ContactDraft>(emptyContact);

  function key(op: string, payload: unknown) { const value = op + JSON.stringify(payload); if (!pending.current.has(value)) pending.current.set(value, crypto.randomUUID()); return pending.current.get(value)!; }
  function done(op: string, payload: unknown) { pending.current.delete(op + JSON.stringify(payload)); }
  function data<T>(r: Result<T>): T | undefined { if (r.ok) return r.data; setError(r.error); if (r.status === 401) expired(); return undefined; }
  async function run(work: () => Promise<void>) { if (running.current) return; running.current = true; setBusy(true); setError(''); setMessage(''); try { await work(); } catch { setError('Could not complete this CRM action. Check the input and try again.'); } finally { setBusy(false); running.current = false; } }
  /** Write with a stable retry key per payload so an uncertain save can be retried without duplication. */
  async function write<T>(op: string, payload: unknown, send: (key: string) => Promise<Result<T>>) { const result = data(await send(key(op, payload))); if (result) done(op, payload); return result; }
  const nul = (value: string) => value.trim() === '' ? null : value.trim();
  const contactInput = (draft: ContactDraft) => ({ displayName: draft.displayName.trim(), jobTitle: draft.jobTitle.trim(), email: draft.email.trim(), phone: draft.phone.trim() });

  async function loadLeads(target = leadPage, drill = leadDrill) { const r = data(await window.erp.crmListLeads({ page: target, search: leadSearch.trim(), status: leadStatus, needsOwner: needsOwner ? 'true' : 'false', ...(drill?.createdFrom ? { createdFrom: drill.createdFrom } : {}), ...(drill?.createdTo ? { createdTo: drill.createdTo } : {}) })); if (r) { setLeads(r); setLeadPage(target); } }
  async function loadPickable() { const r = data(await window.erp.crmListContacts({ page: 1, search: '', activeOnly: 'true' })); if (r) setPickable(r.items); }
  function showLead(value: CrmLead) {
    setLead(value); setReason(''); setIdentityConfirmed(false); setTransferOwner(''); setTransferReason('');
    setLeadEdit({ displayName: value.displayName, source: value.source || '', nextAction: value.nextAction, nextActionDue: value.nextActionDue || '', businessNeed: value.businessNeed });
  }
  async function loadConversion(value: CrmLead) {
    if (value.status === 'QUALIFIED' && can('crm.leads.convert')) setConvCtx(data(await window.erp.crmConversionContext(value.id)) || null); else setConvCtx(null);
    setConvCode(''); setConvName(''); setConvRationale('');
  }
  async function loadConvReqs(target = convPage) { const r = data(await window.erp.crmListConversionRequests(target)); if (r) { setConvReqs(r); setConvPage(target); } }
  async function openLead(id: string) { const r = data(await window.erp.crmGetLead(id)); if (r) { showLead(r); await loadConversion(r); const h = data(await window.erp.crmLeadHistory(id)); setLeadHistory(h || []); } }
  async function afterLeadChange(value: CrmLead, notice: string) { showLead(value); await loadConversion(value); setMessage(notice); setLeadHistory(data(await window.erp.crmLeadHistory(value.id)) || []); await loadLeads(); }

  async function loadOpps(target = oppPage, drill = oppDrill) { const r = data(await window.erp.crmListOpportunities({ page: target, search: oppSearch.trim(), stage: oppStage, ...(drill?.ownerId ? { ownerId: drill.ownerId } : {}), ...(drill?.overdueClose ? { overdueClose: 'true' as const } : {}), ...(drill?.closedFrom ? { closedFrom: drill.closedFrom } : {}), ...(drill?.closedTo ? { closedTo: drill.closedTo } : {}) })); if (r) { setOpps(r); setOppPage(target); } }
  async function findLeads() { const r = data(await window.erp.crmListLeads({ page: 1, search: leadFind.trim(), status: 'QUALIFIED', needsOwner: 'false' })); if (r) { setQualifiedLeads(r.items); setNewOpp(v => ({ ...v, leadId: r.items[0]?.id || '' })); } }
  function showOpp(value: CrmOpportunity) {
    setOpp(value); setOppEdit({ description: value.description, expectedCloseDate: value.expectedCloseDate, estimatedValue: value.estimatedValue || '' });
    setOutcome('WON'); setOutcomeReason('FIT_VALUE'); setOutcomeNote(''); setOppReopenReason(''); setOppTransferOwner(''); setOppTransferReason('');
  }
  async function openOpp(id: string) { const r = data(await window.erp.crmGetOpportunity(id)); if (r) { showOpp(r); await loadHandoffCheck(r); setOppHistory(data(await window.erp.crmOpportunityHistory(id)) || []); } }
  async function afterOppChange(value: CrmOpportunity, notice: string) { showOpp(value); await loadHandoffCheck(value); setMessage(notice); setOppHistory(data(await window.erp.crmOpportunityHistory(value.id)) || []); await loadOpps(); }
  async function loadActs(target = actPage, view = actView, drill = actDrill) { const r = data(await window.erp.crmListActivities({ page: target, view, mine: actMine ? 'true' : 'false', search: actSearch.trim(), ...(drill?.assigneeId ? { assigneeId: drill.assigneeId } : {}), ...(drill?.closedFrom ? { closedFrom: drill.closedFrom } : {}), ...(drill?.closedTo ? { closedTo: drill.closedTo } : {}) })); if (r) { setActs(r); setActPage(target); } }
  async function findLinks(kind = newAct.linkKind, find = newAct.find) {
    if (kind === 'lead') { const r = data(await window.erp.crmListLeads({ page: 1, search: find.trim(), status: 'ALL', needsOwner: 'false' })); if (r) setLinkOptions(r.items.filter(l => l.status !== 'DISQUALIFIED').map(l => ({ id: l.id, label: `${l.number} — ${l.displayName}` }))); }
    else { const r = data(await window.erp.crmListOpportunities({ page: 1, search: find.trim(), stage: 'OPEN' })); if (r) setLinkOptions(r.items.map(o => ({ id: o.id, label: `${o.number} — ${o.description}` }))); }
  }
  function showAct(value: CrmActivity) { setAct(value); setActEdit({ type: value.type, subject: value.subject, notes: value.notes, dueDate: value.dueDate }); setActCompleteNote(''); setActCancelReason(''); setActReassignTo(''); setActReassignReason(''); }
  async function openAct(id: string) { const r = data(await window.erp.crmGetActivity(id)); if (r) { showAct(r); setActHistory(data(await window.erp.crmActivityHistory(id)) || []); } }
  async function afterActChange(value: CrmActivity, notice: string) { showAct(value); setMessage(notice); setActHistory(data(await window.erp.crmActivityHistory(value.id)) || []); await loadActs(); }
  async function loadPipeline() {
    const r = data(await window.erp.crmPipeline({ ...(pipeFrom ? { from: pipeFrom } : {}), ...(pipeTo ? { to: pipeTo } : {}) }));
    if (r) { setPipe(r); setPipeFrom(r.period.from); setPipeTo(r.period.to); }
  }
  function drillOpps(stage: 'ALL' | CrmOpportunityStage, drill: Drill) { setOppStage(stage); setOppSearch(''); setOppDrill(drill); setTab('opportunities'); }
  function drillLeads(status: 'ALL' | CrmLeadStatus, drill: Drill | null) { setLeadStatus(status); setLeadSearch(''); setNeedsOwner(false); setLeadDrill(drill); setTab('leads'); }
  function drillActs(view: keyof typeof activityViewLabels, drill: Drill | null) { setActView(view); setActSearch(''); setActMine(false); setActDrill(drill); setTab('activities'); }
  async function loadHandoffs(target = handoffPage) { const r = data(await window.erp.crmListHandoffs({ page: target, state: handoffState, search: handoffSearch.trim() })); if (r) { setHandoffs(r); setHandoffPage(target); } }
  async function loadHandoffCheck(value: CrmOpportunity) {
    if (value.stage === 'WON' && !value.handoff && can('crm.handoffs.manage')) setHandoffCheck(data(await window.erp.crmHandoffCheck(value.id)) || null); else setHandoffCheck(null);
    setHandoffNext('');
  }
  function showHandoff(value: CrmHandoff) { setHandoff(value); setHandoffNote(''); setHandoffReason(''); }
  async function openHandoff(id: string) { const r = data(await window.erp.crmGetHandoff(id)); if (r) { showHandoff(r); setHandoffHistory(data(await window.erp.crmHandoffHistory(id)) || []); } }
  async function afterHandoffChange(value: CrmHandoff, notice: string) { showHandoff(value); setMessage(notice); setHandoffHistory(data(await window.erp.crmHandoffHistory(value.id)) || []); await loadHandoffs(); }
  async function loadQueue(target = dupPage) { const r = data(await window.erp.crmDuplicateQueue(target)); if (r) { setDupQueue(r); setDupPage(target); } }
  function showCase(value: CrmDuplicateCase) { setDupCase(value); setDupDecision('CREATE_NEW'); setDupCustomer(value.candidates[0]?.customerCode || ''); setDupRationale(''); }
  async function openCase(id: string) { const r = data(await window.erp.crmDuplicateCase(id)); if (r) showCase(r); }
  async function loadContacts(target = contactPage) { const r = data(await window.erp.crmListContacts({ page: target, search: contactSearch.trim(), activeOnly: activeOnly ? 'true' : 'false' })); if (r) { setContacts(r); setContactPage(target); } }
  function showContact(value: CrmContact) { setContact(value); setContactEdit({ displayName: value.displayName, jobTitle: value.jobTitle, email: value.email, phone: value.phone, active: value.active, addresses: value.addresses.map(a => ({ ...a })) }); }
  async function openContact(id: string) { const r = data(await window.erp.crmGetContact(id)); if (r) { showContact(r); setContactHistory(data(await window.erp.crmContactHistory(id)) || []); } }
  async function afterContactChange(value: CrmContact, notice: string) { showContact(value); setMessage(notice); setContactHistory(data(await window.erp.crmContactHistory(value.id)) || []); await loadContacts(); }

  useEffect(() => {
    setLead(null); setContact(null); setDupCase(null); setOpp(null); setAct(null); setConvCtx(null); setHandoff(null); setHandoffCheck(null);
    if (tab === 'pipeline') void run(loadPipeline);
    else if (tab === 'handoffs') void run(() => loadHandoffs(1));
    else if (tab === 'conversions') void run(() => loadConvReqs(1));
    else if (tab === 'activities') void run(async () => { await loadActs(1); if (canActivityEdit) { await findLinks(); if (can('crm.leads.assign')) setOwners(data(await window.erp.crmOwners()) || []); } });
    else if (tab === 'opportunities') void run(async () => { await loadOpps(1); if (canOpportunityEdit) { await findLeads(); if (can('crm.leads.assign')) setOwners(data(await window.erp.crmOwners()) || []); } });
    else if (tab === 'duplicates') void run(() => loadQueue(1));
    else if (tab === 'leads') void run(async () => { await loadLeads(1); if (canManage) { setOwners(data(await window.erp.crmOwners()) || []); await loadPickable(); } });
    else if (tab === 'contacts') void run(() => loadContacts(1));
  }, [tab]);

  const party = () => partyKind === 'customer' ? { customerCode: customerCode.trim() } : { supplierId };
  const leadEditable = !!lead && !lead.privacyRestricted && lead.status !== 'DISQUALIFIED' && lead.status !== 'CONVERTED' && canManage;
  const contactPicker = (id: string, value: string, set: (value: string) => void, exclude: string[] = []) =>
    <div className="crm-field"><label htmlFor={id}>Existing contact</label><select id={id} required value={value} onChange={e => set(e.target.value)}><option value="">Choose a contact</option>
      {pickable.filter(c => !exclude.includes(c.id)).map(c => <option key={c.id} value={c.id}>{c.displayName}{c.jobTitle ? ` — ${c.jobTitle}` : ''}</option>)}</select></div>;

  return <div className="procurement books crm-workspace">
    <WorkspaceNavigation label="CRM sections" items={[...(canLeads ? ['Leads'] : []), ...(canOpportunities ? ['Opportunities'] : []), ...(canActivities ? ['Activities'] : []), ...(canHandoffs ? ['Sales handoffs'] : []), ...(canPipeline ? ['Pipeline'] : []), ...(can('crm.contacts.read') ? ['Contacts'] : []), ...(canReview ? ['Duplicate review'] : []), ...(canImport ? ['Import'] : []), ...(canConversionReview ? ['Conversion requests'] : [])]} current={tab === 'import' ? 'Import' : tab === 'leads' ? 'Leads' : tab === 'opportunities' ? 'Opportunities' : tab === 'activities' ? 'Activities' : tab === 'duplicates' ? 'Duplicate review' : tab === 'conversions' ? 'Conversion requests' : tab === 'handoffs' ? 'Sales handoffs' : tab === 'pipeline' ? 'Pipeline' : 'Contacts'} disabled={() => busy} onSelect={value => { setOppDrill(null); setLeadDrill(null); setActDrill(null); setTab(value === 'Import' ? 'import' : value === 'Leads' ? 'leads' : value === 'Opportunities' ? 'opportunities' : value === 'Activities' ? 'activities' : value === 'Duplicate review' ? 'duplicates' : value === 'Conversion requests' ? 'conversions' : value === 'Sales handoffs' ? 'handoffs' : value === 'Pipeline' ? 'pipeline' : 'contacts'); }}/>
    <header className="operations-heading"><div><span className="operations-kicker">CRM</span><h2>{tab === 'import' ? 'Import' : tab === 'leads' ? 'Leads' : tab === 'opportunities' ? 'Opportunities' : tab === 'activities' ? 'Activities' : tab === 'duplicates' ? 'Duplicate review' : tab === 'conversions' ? 'Conversion requests' : tab === 'handoffs' ? 'Sales handoffs' : tab === 'pipeline' ? 'Pipeline' : 'Contacts'}</h2>
      <p>{tab === 'import' ? 'Bring a reviewed CSV of new leads or contacts into the CRM. Nothing is merged, converted or overwritten.' : tab === 'leads' ? 'Record and qualify potential customers. Qualifying a lead does not create a customer, opportunity, invoice or journal.' : tab === 'opportunities' ? 'Track potential sales through Open, Won and Lost. Values are INR estimates for forecasting; a Won opportunity is not an order, invoice or revenue.' : tab === 'activities' ? 'Plan and complete follow-ups on leads and opportunities. Activities are internal records: nothing is emailed, sent or added to a calendar. Do not enter passwords or sensitive personal details in notes.' : tab === 'pipeline' ? 'Follow opportunities, leads and follow-ups across the records you can access. Values are INR estimates for planning, not orders, invoices, revenue or cash.' : tab === 'handoffs' ? 'Handoffs pass a frozen summary of a Won opportunity to Sales for a manual process. A handoff is not an order, invoice, cash receipt or revenue.' : tab === 'conversions' ? 'Review requests to create a new customer for a converted lead. Approving creates the customer and converts the lead; nothing else is created.' : tab === 'duplicates' ? 'Check whether a lead may already be an existing customer. Matches are suggestions; nothing is merged, renamed or created here.' : 'Maintain contact details for leads, customers and suppliers. Use synthetic data until the privacy decisions in CRM-01 are recorded.'}</p></div></header>
    {error && <div className="notice error" role="alert">{error}</div>}{message && <div className="notice success" role="status">{message}</div>}

    {tab === 'import' ? <CrmImport busy={busy} run={run} data={data} write={write} setError={setError} setMessage={setMessage}/> : tab === 'pipeline' ? pipelineView() : tab === 'handoffs' ? handoffsView() : tab === 'conversions' ? conversionsView() : tab === 'activities' ? activitiesView() : tab === 'opportunities' ? opportunitiesView() : tab === 'duplicates' ? duplicatesView() : tab === 'leads' ? <>
      {canManage && <section className="card"><h2>New lead</h2><p>A lead needs an owner, a next action and at least one contact. The source describes how the lead arrived; it is not permission to contact anyone.</p>
        <form onSubmit={e => { e.preventDefault(); void run(async () => {
          const input = { displayName: newLead.displayName.trim(), source: newLead.source || null, nextAction: newLead.nextAction.trim(), nextActionDue: nul(newLead.nextActionDue), businessNeed: newLead.businessNeed.trim(),
            ...(newLead.ownerId !== user.id ? { ownerId: newLead.ownerId } : {}), contact: newLeadContactMode === 'new' ? { newContact: contactInput(newLeadContact) } : { contactId: newLeadContactId } };
          const r = await write('createLead', input, k => window.erp.crmCreateLead(input, k));
          if (r) { setNewLead({ displayName: '', source: '', ownerId: user.id, nextAction: '', nextActionDue: '', businessNeed: '' }); setNewLeadContact(emptyContact); setNewLeadContactId(''); await afterLeadChange(r, `Lead ${r.number} created.`); await loadPickable(); }
        }); }}>
          <div className="crm-grid">
            <div className="crm-field"><label htmlFor="lead-name">Prospect name</label><input id="lead-name" required maxLength={160} value={newLead.displayName} onChange={e => setNewLead({ ...newLead, displayName: e.target.value })}/></div>
            <div className="crm-field"><label htmlFor="lead-source">Source (optional)</label><select id="lead-source" value={newLead.source} onChange={e => setNewLead({ ...newLead, source: e.target.value as CrmSource })}><option value="">Not recorded</option>{crmLeadSources.map(s => <option key={s} value={s}>{sourceLabels[s]}</option>)}</select></div>
            {can('crm.leads.assign') && <div className="crm-field"><label htmlFor="lead-owner">Owner</label><select id="lead-owner" value={newLead.ownerId} onChange={e => setNewLead({ ...newLead, ownerId: e.target.value })}>{owners.map(o => <option key={o.id} value={o.id}>{o.email}</option>)}</select></div>}
            <div className="crm-field"><label htmlFor="lead-next">Next action</label><input id="lead-next" required minLength={3} maxLength={300} value={newLead.nextAction} onChange={e => setNewLead({ ...newLead, nextAction: e.target.value })}/></div>
            <div className="crm-field"><label htmlFor="lead-due">Next action due (optional)</label><input id="lead-due" type="date" value={newLead.nextActionDue} onChange={e => setNewLead({ ...newLead, nextActionDue: e.target.value })}/></div>
            <div className="crm-field crm-wide"><label htmlFor="lead-need">Business need (required before qualifying)</label><textarea id="lead-need" rows={2} maxLength={1000} value={newLead.businessNeed} onChange={e => setNewLead({ ...newLead, businessNeed: e.target.value })}/></div>
          </div>
          <fieldset className="crm-fieldset"><legend>Contact</legend>
            <label className="crm-inline"><input type="radio" name="lead-contact-mode" checked={newLeadContactMode === 'new'} onChange={() => setNewLeadContactMode('new')}/> New contact</label>
            <label className="crm-inline"><input type="radio" name="lead-contact-mode" checked={newLeadContactMode === 'existing'} disabled={!pickable.length} onChange={() => setNewLeadContactMode('existing')}/> Existing contact</label>
            {newLeadContactMode === 'new' ? <ContactFields prefix="lead-contact" value={newLeadContact} onChange={setNewLeadContact}/> : contactPicker('lead-contact-existing', newLeadContactId, setNewLeadContactId)}
          </fieldset>
          <button disabled={busy}>Create lead</button>
        </form></section>}

      <section className="card register"><div className="table-heading"><div><h2>{can('crm.leads.read.all') ? 'All leads' : 'My leads'}</h2><p>Leads available to your account</p></div><span>{leads ? `${leads.total} leads` : 'Loading'}</span></div>
        {leadDrill && <p role="status" className="crm-status">Showing: {leadDrill.label} <button type="button" className="secondary" onClick={() => { setLeadDrill(null); void run(() => loadLeads(1, null)); }}>Clear drill-through filter</button></p>}
        <form className="crm-filters" onSubmit={e => { e.preventDefault(); void run(() => loadLeads(1)); }}>
          <div className="crm-field"><label htmlFor="lead-search">Search number or name</label><input id="lead-search" maxLength={100} value={leadSearch} onChange={e => setLeadSearch(e.target.value)}/></div>
          <div className="crm-field"><label htmlFor="lead-status">Status</label><select id="lead-status" value={leadStatus} onChange={e => setLeadStatus(e.target.value as typeof leadStatus)}><option value="ALL">All</option>{(Object.keys(statusLabels) as CrmLeadStatus[]).map(s => <option key={s} value={s}>{statusLabels[s]}</option>)}</select></div>
          {can('crm.leads.assign') && <label className="crm-inline"><input type="checkbox" checked={needsOwner} onChange={e => setNeedsOwner(e.target.checked)}/> Needs a new owner</label>}
          <button className="secondary" disabled={busy}>Apply filters</button></form>
        <div className="table-scroll"><table><caption className="sr-only">Leads</caption><thead><tr><th scope="col">Lead</th><th scope="col">Prospect</th><th scope="col">Status</th><th scope="col">Owner</th><th scope="col">Next action</th><th scope="col">Due</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>{leads?.items.map(item => <tr key={item.id} aria-selected={lead?.id === item.id}><td><strong>{item.number}</strong></td><td>{item.displayName}</td><td>{statusLabels[item.status]}</td><td>{item.ownerEmail}{!item.ownerEligible && ' (inactive)'}</td><td>{item.nextAction}</td><td>{item.nextActionDue || '—'}</td>
            <td><button className="secondary" disabled={busy} onClick={() => void run(() => openLead(item.id))} aria-label={`Open ${item.number}`}>Open</button></td></tr>)}</tbody></table></div>
        {leads?.items.length === 0 && <p className="empty">No leads match these filters.</p>}
        <div className="pagination"><button className="secondary" disabled={busy || leadPage === 1} onClick={() => void run(() => loadLeads(leadPage - 1))}>Previous</button><span>Page {leadPage}</span><button className="secondary" disabled={busy || !leads || leadPage * leads.pageSize >= leads.total} onClick={() => void run(() => loadLeads(leadPage + 1))}>Next</button></div>
      </section>

      {lead && <section className="card register crm-detail" aria-labelledby="lead-detail-title"><h2 id="lead-detail-title">{lead.number} · {lead.displayName}</h2>
        <p className="crm-status">Status: <strong>{statusLabels[lead.status]}</strong>{lead.statusReason && ` — ${lead.statusReason}`}{lead.customerCode && ` — customer ${lead.customerCode}`} · Owner {lead.ownerEmail}{!lead.ownerEligible && ' (no longer an active sales user)'} · Version {lead.version}</p>
        {lead.privacyRestricted && <p className="notice" role="status">Privacy restriction: this lead's details and history are hidden and it cannot be changed. Contact the privacy officer.</p>}
        {leadEditable ? <form onSubmit={e => { e.preventDefault(); void run(async () => {
          const input = { version: lead.version, displayName: leadEdit.displayName.trim(), source: leadEdit.source || null, nextAction: leadEdit.nextAction.trim(), nextActionDue: nul(leadEdit.nextActionDue), businessNeed: leadEdit.businessNeed.trim() };
          const r = await write(`update:${lead.id}`, input, k => window.erp.crmUpdateLead(lead.id, input, k)); if (r) await afterLeadChange(r, 'Lead saved.');
        }); }}><div className="crm-grid">
          <div className="crm-field"><label htmlFor="edit-lead-name">Prospect name</label><input id="edit-lead-name" required maxLength={160} value={leadEdit.displayName} onChange={e => setLeadEdit({ ...leadEdit, displayName: e.target.value })}/></div>
          <div className="crm-field"><label htmlFor="edit-lead-source">Source</label><select id="edit-lead-source" value={leadEdit.source} onChange={e => setLeadEdit({ ...leadEdit, source: e.target.value as CrmSource })}><option value="">Not recorded</option>{crmLeadSources.map(s => <option key={s} value={s}>{sourceLabels[s]}</option>)}</select></div>
          <div className="crm-field"><label htmlFor="edit-lead-next">Next action</label><input id="edit-lead-next" required minLength={3} maxLength={300} value={leadEdit.nextAction} onChange={e => setLeadEdit({ ...leadEdit, nextAction: e.target.value })}/></div>
          <div className="crm-field"><label htmlFor="edit-lead-due">Next action due</label><input id="edit-lead-due" type="date" value={leadEdit.nextActionDue} onChange={e => setLeadEdit({ ...leadEdit, nextActionDue: e.target.value })}/></div>
          <div className="crm-field crm-wide"><label htmlFor="edit-lead-need">Business need</label><textarea id="edit-lead-need" rows={2} maxLength={1000} value={leadEdit.businessNeed} onChange={e => setLeadEdit({ ...leadEdit, businessNeed: e.target.value })}/></div>
        </div><button disabled={busy}>Save lead</button></form>
          : <dl className="crm-summary"><dt>Next action</dt><dd>{lead.nextAction}{lead.nextActionDue && ` (due ${lead.nextActionDue})`}</dd><dt>Business need</dt><dd>{lead.businessNeed || '—'}</dd><dt>Source</dt><dd>{lead.source ? sourceLabels[lead.source] : 'Not recorded'}</dd></dl>}

        {canManage && !lead.privacyRestricted && <div className="crm-actions">
          {lead.status === 'NEW' && <form onSubmit={e => { e.preventDefault(); void run(async () => { const input = { version: lead.version, identityConfirmed: true as const }; const r = await write(`qualify:${lead.id}`, input, k => window.erp.crmQualifyLead(lead.id, input, k)); if (r) await afterLeadChange(r, 'Lead qualified. No customer or opportunity was created.'); }); }}>
            <h3>Qualify</h3><p>Requires a recorded business need and next action.</p>
            <label className="crm-inline"><input type="checkbox" required checked={identityConfirmed} onChange={e => setIdentityConfirmed(e.target.checked)}/> I have confirmed who this prospect is and that the business need is understood</label>
            <button disabled={busy || !identityConfirmed}>Qualify lead</button></form>}
          {lead.status === 'CONVERTED' ? <p>This lead is converted and can no longer be changed.</p> : lead.status !== 'DISQUALIFIED' ? <form onSubmit={e => { e.preventDefault(); void run(async () => { const input = { version: lead.version, reason: reason.trim() }; const r = await write(`disqualify:${lead.id}`, input, k => window.erp.crmDisqualifyLead(lead.id, input, k)); if (r) await afterLeadChange(r, 'Lead disqualified.'); }); }}>
            <h3>Disqualify</h3><label htmlFor="lead-reason">Reason</label><input id="lead-reason" required minLength={3} maxLength={500} value={reason} onChange={e => setReason(e.target.value)}/><button className="secondary" disabled={busy}>Disqualify lead</button></form>
            : can('crm.leads.reopen') ? <form onSubmit={e => { e.preventDefault(); void run(async () => { const input = { version: lead.version, reason: reason.trim() }; const r = await write(`reopen:${lead.id}`, input, k => window.erp.crmReopenLead(lead.id, input, k)); if (r) await afterLeadChange(r, 'Lead reopened as New. It must be qualified again.'); }); }}>
              <h3>Reopen</h3><label htmlFor="lead-reopen-reason">Reason for reopening</label><input id="lead-reopen-reason" required minLength={3} maxLength={500} value={reason} onChange={e => setReason(e.target.value)}/><button className="secondary" disabled={busy}>Reopen lead</button></form>
            : <p>A sales manager can reopen this lead.</p>}
        </div>}

        {lead.status === 'QUALIFIED' && convCtx && <div className="crm-actions"><div>
          <h3>Convert to customer</h3>
          <p>Conversion links this lead to exactly one customer. It does not create a quotation, order, invoice, journal or stock movement.</p>
          {convCtx.blockers.length > 0 && <ul>{convCtx.blockers.map(b => <li key={b}>{b}</li>)}</ul>}
          {convCtx.can.link && convCtx.customer && <form onSubmit={e => { e.preventDefault(); void run(async () => {
            const input = { version: lead.version, mode: 'LINK_EXISTING' as const, customerCode: convCtx.customer!.code };
            const r = await write(`convert:${lead.id}`, input, k => window.erp.crmConvertLead(lead.id, input, k));
            if (r) await afterLeadChange(r, `Lead converted to customer ${r.customerCode}. No order, invoice or journal was created.`);
          }); }}><p>The steward confirmed existing customer <strong>{convCtx.customer.code}</strong> ({convCtx.customer.name}).</p><button disabled={busy}>{`Link to ${convCtx.customer.code} and convert`}</button></form>}
          {convCtx.review?.decision === 'LINK_EXISTING' && !convCtx.can.link && !convCtx.blockers.length && <p>The steward confirmed an existing customer. A sales manager with customer-linking access completes this conversion.</p>}
          {(convCtx.can.create || convCtx.can.request) && <form onSubmit={e => { e.preventDefault(); void run(async () => {
            if (convCtx.can.create) {
              const input = { version: lead.version, mode: 'CREATE_NEW' as const, customerCode: convCode.trim(), name: convName.trim() };
              const r = await write(`convert:${lead.id}`, input, k => window.erp.crmConvertLead(lead.id, input, k));
              if (r) await afterLeadChange(r, `Lead converted to new customer ${r.customerCode}.`);
            } else {
              const input = { version: lead.version, customerCode: convCode.trim(), name: convName.trim(), rationale: convRationale.trim() };
              const r = await write(`request:${lead.id}`, input, k => window.erp.crmRequestConversion(lead.id, input, k));
              if (r) { setMessage(`New-customer request for ${r.customerCode} submitted for review.`); await loadConversion(lead); }
            }
          }); }}>
            <p>{convCtx.can.create ? 'The steward found no matching customer. Enter the new customer.' : 'The steward found no matching customer. You cannot create customers, so submit a request for an authorised reviewer.'}</p>
            <label htmlFor="conv-code">New customer code</label><input id="conv-code" required maxLength={32} pattern="[A-Za-z0-9][A-Za-z0-9_\-]*" value={convCode} onChange={e => setConvCode(e.target.value)}/>
            <label htmlFor="conv-name">New customer name</label><input id="conv-name" required maxLength={160} value={convName} onChange={e => setConvName(e.target.value)}/>
            {!convCtx.can.create && <><label htmlFor="conv-rationale">Reason for the request</label><input id="conv-rationale" required minLength={3} maxLength={500} value={convRationale} onChange={e => setConvRationale(e.target.value)}/></>}
            <button disabled={busy}>{convCtx.can.create ? 'Create customer and convert' : 'Request new customer'}</button></form>}
          {convCtx.request && <p role="status">Latest request: {convCtx.request.customerCode} ({convCtx.request.customerName}) is {convCtx.request.state.toLowerCase()}{convCtx.request.stale && ' but out of date because the lead changed'}{convCtx.request.decisionNote && ` — ${convCtx.request.decisionNote}`}.</p>}
        </div></div>}

        {can('crm.leads.assign') && !lead.privacyRestricted && <div className="crm-actions"><form onSubmit={e => { e.preventDefault(); void run(async () => {
          const input = { version: lead.version, ownerId: transferOwner, reason: transferReason.trim() };
          const r = await write(`transfer:${lead.id}`, input, k => window.erp.crmTransferLead(lead.id, input, k));
          if (r) await afterLeadChange(r, `Lead transferred to ${r.ownerEmail}.`);
        }); }}>
          <h3>Transfer ownership</h3><p>Current owner: {lead.ownerEmail}{!lead.ownerEligible && ' (no longer an active sales user)'}. The previous owner loses access to this lead, and the reason and both owners are kept in history.</p>
          <label htmlFor="transfer-owner">New owner</label><select id="transfer-owner" required value={transferOwner} onChange={e => setTransferOwner(e.target.value)}><option value="">Choose an owner</option>{owners.filter(o => o.id !== lead.ownerId).map(o => <option key={o.id} value={o.id}>{o.email}</option>)}</select>
          <label htmlFor="transfer-reason">Reason for transfer</label><input id="transfer-reason" required minLength={3} maxLength={500} value={transferReason} onChange={e => setTransferReason(e.target.value)}/>
          <button disabled={busy || !transferOwner}>Transfer lead</button></form></div>}

        <h3>Contacts on this lead</h3>
        <ul className="crm-list">{lead.contacts.map(c => <li key={c.id}><span>{c.displayName}{c.jobTitle && ` — ${c.jobTitle}`}{!c.active && ' (inactive)'}</span>
          {leadEditable && lead.contacts.length > 1 && <button className="secondary" disabled={busy} aria-label={`Remove ${c.displayName} from lead`} onClick={() => void run(async () => { const input = { version: lead.version, contactId: c.id }; const r = await write(`removeContact:${lead.id}`, input, k => window.erp.crmRemoveLeadContact(lead.id, input, k)); if (r) await afterLeadChange(r, 'Contact removed from lead.'); })}>Remove</button>}</li>)}</ul>
        {leadEditable && <form onSubmit={e => { e.preventDefault(); void run(async () => {
          const input = { version: lead.version, contact: addMode === 'new' ? { newContact: contactInput(addContact) } : { contactId: addContactId } };
          const r = await write(`addContact:${lead.id}`, input, k => window.erp.crmAddLeadContact(lead.id, input, k));
          if (r) { setAddContact(emptyContact); setAddContactId(''); await afterLeadChange(r, 'Contact added to lead.'); await loadPickable(); }
        }); }}><fieldset className="crm-fieldset"><legend>Add a contact</legend>
          <label className="crm-inline"><input type="radio" name="add-contact-mode" checked={addMode === 'new'} onChange={() => setAddMode('new')}/> New contact</label>
          <label className="crm-inline"><input type="radio" name="add-contact-mode" checked={addMode === 'existing'} onChange={() => setAddMode('existing')}/> Existing contact</label>
          {addMode === 'new' ? <ContactFields prefix="add-contact" value={addContact} onChange={setAddContact}/> : contactPicker('add-contact-existing', addContactId, setAddContactId, lead.contacts.map(c => c.id))}
          <button disabled={busy}>Add contact</button></fieldset></form>}
        <History entries={leadHistory}/>
      </section>}
    </> : <>
      {canLink && <section className="card"><h2>New customer or supplier contact</h2><p>Link a contact directly to an existing customer or supplier. Linking never merges or changes the customer or supplier record.</p>
        <form onSubmit={e => { e.preventDefault(); void run(async () => { const input = { ...contactInput(standalone), party: party() }; const r = await write('createContact', input, k => window.erp.crmCreateContact(input, k)); if (r) { setStandalone(emptyContact); await afterContactChange(r, 'Contact created.'); } }); }}>
          <ContactFields prefix="standalone" value={standalone} onChange={setStandalone}/>
          {partyPicker()}
          <button disabled={busy}>Create contact</button></form></section>}

      <section className="card register"><div className="table-heading"><div><h2>Contacts</h2><p>Contacts available to your account</p></div><span>{contacts ? `${contacts.total} contacts` : 'Loading'}</span></div>
        <form className="crm-filters" onSubmit={e => { e.preventDefault(); void run(() => loadContacts(1)); }}>
          <div className="crm-field"><label htmlFor="contact-search">Search name, title or email</label><input id="contact-search" maxLength={100} value={contactSearch} onChange={e => setContactSearch(e.target.value)}/></div>
          <label className="crm-inline"><input type="checkbox" checked={activeOnly} onChange={e => setActiveOnly(e.target.checked)}/> Active only</label>
          <button className="secondary" disabled={busy}>Apply filters</button></form>
        <div className="table-scroll"><table><caption className="sr-only">Contacts</caption><thead><tr><th scope="col">Name</th><th scope="col">Job title</th><th scope="col">Email</th><th scope="col">Status</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>{contacts?.items.map(item => <tr key={item.id}><td><strong>{item.displayName}</strong></td><td>{item.jobTitle || '—'}</td><td>{item.email || '—'}</td><td>{item.active ? 'Active' : 'Inactive'}</td>
            <td><button className="secondary" disabled={busy} onClick={() => void run(() => openContact(item.id))} aria-label={`Open ${item.displayName}`}>Open</button></td></tr>)}</tbody></table></div>
        {contacts?.items.length === 0 && <p className="empty">No contacts match these filters.</p>}
        <div className="pagination"><button className="secondary" disabled={busy || contactPage === 1} onClick={() => void run(() => loadContacts(contactPage - 1))}>Previous</button><span>Page {contactPage}</span><button className="secondary" disabled={busy || !contacts || contactPage * contacts.pageSize >= contacts.total} onClick={() => void run(() => loadContacts(contactPage + 1))}>Next</button></div>
      </section>

      {contact && <section className="card register crm-detail" aria-labelledby="contact-detail-title"><h2 id="contact-detail-title">{contact.displayName}</h2><p className="crm-status">{contact.active ? 'Active' : 'Inactive'} · Version {contact.version}</p>
        {contact.privacyRestricted && <p className="notice" role="status">Privacy restriction: this contact's details and history are hidden and it cannot be changed. Contact the privacy officer.</p>}
        {can('crm.contacts.manage') && !contact.privacyRestricted && <form onSubmit={e => { e.preventDefault(); void run(async () => {
          const input = { version: contact.version, ...contactInput(contactEdit), active: contactEdit.active, addresses: contactEdit.addresses.map(a => ({ ...a, countryCode: a.countryCode.trim().toUpperCase() })) };
          const r = await write(`updateContact:${contact.id}`, input, k => window.erp.crmUpdateContact(contact.id, input, k)); if (r) await afterContactChange(r, 'Contact saved.');
        }); }}>
          <ContactFields prefix="edit-contact" value={contactEdit} onChange={value => setContactEdit({ ...contactEdit, ...value })}/>
          <label className="crm-inline"><input type="checkbox" checked={contactEdit.active} onChange={e => setContactEdit({ ...contactEdit, active: e.target.checked })}/> Active</label>
          <fieldset className="crm-fieldset"><legend>Addresses ({contactEdit.addresses.length} of 5)</legend>
            {contactEdit.addresses.map((address, index) => {
              const set = (field: keyof CrmAddress, value: string) => setContactEdit({ ...contactEdit, addresses: contactEdit.addresses.map((a, i) => i === index ? { ...a, [field]: value } : a) });
              const input = (field: keyof CrmAddress, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => <div className="crm-field"><label htmlFor={`address-${index}-${field}`}>{label}</label><input id={`address-${index}-${field}`} value={address[field]} onChange={e => set(field, e.target.value)} {...props}/></div>;
              return <div key={index} className="crm-address"><div className="crm-grid">
                {input('label', 'Label (optional)', { maxLength: 40 })}{input('line1', 'Address line 1', { required: true, maxLength: 160 })}{input('line2', 'Address line 2 (optional)', { maxLength: 160 })}
                {input('city', 'Town or city', { required: true, maxLength: 100 })}{input('region', 'Region (optional)', { maxLength: 100 })}{input('postalCode', 'Postal code (optional)', { maxLength: 20 })}
                {input('countryCode', 'Country code (two letters)', { required: true, minLength: 2, maxLength: 2, pattern: '[A-Za-z]{2}' })}</div>
                <button type="button" className="secondary" onClick={() => setContactEdit({ ...contactEdit, addresses: contactEdit.addresses.filter((_, i) => i !== index) })}>Remove address {index + 1}</button></div>;
            })}
            {contactEdit.addresses.length < 5 && <button type="button" className="secondary" onClick={() => setContactEdit({ ...contactEdit, addresses: [...contactEdit.addresses, { ...emptyAddress }] })}>Add address</button>}
          </fieldset>
          <button disabled={busy}>Save contact</button></form>}
        <h3>Leads</h3>{contact.leads.length ? <ul className="crm-list">{contact.leads.map(l => <li key={l.id}>{l.number} · {l.displayName} ({statusLabels[l.status]})</li>)}</ul> : <p>No leads visible to you.</p>}
        {contact.parties && !contact.privacyRestricted && <><h3>Customer and supplier links</h3>
          {contact.parties.length ? <ul className="crm-list">{contact.parties.map(p => <li key={p.customerCode || p.supplierId}><span>{p.customerCode ? 'Customer' : 'Supplier'}: {p.label}</span>
            <button className="secondary" disabled={busy} onClick={() => void run(async () => { const input = { version: contact.version, party: p.customerCode ? { customerCode: p.customerCode } : { supplierId: p.supplierId! } }; const r = await write(`unlink:${contact.id}`, input, k => window.erp.crmUnlinkContact(contact.id, input, k)); if (r) await afterContactChange(r, 'Link removed. The customer or supplier record is unchanged.'); })}>Unlink</button></li>)}</ul> : <p>No links.</p>}
          <form onSubmit={e => { e.preventDefault(); void run(async () => { const input = { version: contact.version, party: party() }; const r = await write(`link:${contact.id}`, input, k => window.erp.crmLinkContact(contact.id, input, k)); if (r) await afterContactChange(r, 'Contact linked. The customer or supplier record is unchanged.'); }); }}>
            {partyPicker()}<button disabled={busy}>Link contact</button></form></>}
        <History entries={contactHistory}/>
      </section>}
    </>}
  </div>;

  function activitiesView() {
    const linkChoice = linkOptions.some(o => o.id === newAct.linkId) ? newAct.linkId : (linkOptions[0]?.id ?? '');
    const modifiable = !!act && act.state === 'OPEN' && canActivityEdit && (act.assigneeId === user.id || can('crm.activities.read.all'));
    return <>
      {canActivityEdit && <section className="card"><h2>New activity</h2><p>Link a follow-up to one lead or Open opportunity. The due date is a calendar date in the business timezone{acts ? ` (${acts.timezone})` : ''}.</p>
        <form onSubmit={e => { e.preventDefault(); void run(async () => {
          const input = { type: newAct.type, subject: newAct.subject.trim(), notes: newAct.notes.trim(), dueDate: newAct.dueDate, ...(newAct.assigneeId !== user.id ? { assigneeId: newAct.assigneeId } : {}), link: newAct.linkKind === 'lead' ? { leadId: linkChoice } : { opportunityId: linkChoice } };
          const r = await write('createActivity', input, k => window.erp.crmCreateActivity(input, k));
          if (r) { setNewAct({ ...newAct, subject: '', notes: '', dueDate: '' }); await afterActChange(r, `Activity ${r.number} created.`); }
        }); }}>
          <div className="crm-grid">
            <div className="crm-field"><label htmlFor="act-type">Type</label><select id="act-type" value={newAct.type} onChange={e => setNewAct({ ...newAct, type: e.target.value as CrmActivityType })}>{crmActivityTypes.map(t => <option key={t} value={t}>{activityTypeLabels[t]}</option>)}</select></div>
            <div className="crm-field"><label htmlFor="act-subject">Subject</label><input id="act-subject" required minLength={3} maxLength={160} value={newAct.subject} onChange={e => setNewAct({ ...newAct, subject: e.target.value })}/></div>
            <div className="crm-field"><label htmlFor="act-due">Due date</label><input id="act-due" type="date" required value={newAct.dueDate} onChange={e => setNewAct({ ...newAct, dueDate: e.target.value })}/></div>
            {can('crm.leads.assign') && <div className="crm-field"><label htmlFor="act-assignee">Assigned to</label><select id="act-assignee" value={newAct.assigneeId} onChange={e => setNewAct({ ...newAct, assigneeId: e.target.value })}>{owners.map(o => <option key={o.id} value={o.id}>{o.email}</option>)}</select></div>}
            <div className="crm-field crm-wide"><label htmlFor="act-notes">Notes (optional, keep brief)</label><textarea id="act-notes" rows={2} maxLength={500} value={newAct.notes} onChange={e => setNewAct({ ...newAct, notes: e.target.value })}/></div>
          </div>
          <fieldset className="crm-fieldset"><legend>Linked to</legend>
            <label className="crm-inline"><input type="radio" name="act-link" checked={newAct.linkKind === 'lead'} onChange={() => { setNewAct({ ...newAct, linkKind: 'lead', linkId: '' }); void run(() => findLinks('lead')); }}/> Lead</label>
            <label className="crm-inline"><input type="radio" name="act-link" checked={newAct.linkKind === 'opportunity'} onChange={() => { setNewAct({ ...newAct, linkKind: 'opportunity', linkId: '' }); void run(() => findLinks('opportunity')); }}/> Open opportunity</label>
            <div className="crm-grid"><div className="crm-field"><label htmlFor="act-find">Find a {newAct.linkKind === 'lead' ? 'lead' : 'opportunity'}</label><input id="act-find" maxLength={100} value={newAct.find} onChange={e => setNewAct({ ...newAct, find: e.target.value })}/><button type="button" className="secondary" disabled={busy} onClick={() => void run(() => findLinks())}>Find records</button></div>
              <div className="crm-field"><label htmlFor="act-link-record">Record</label><select id="act-link-record" required value={linkChoice} onChange={e => setNewAct({ ...newAct, linkId: e.target.value })}><option value="">Choose a record</option>{linkOptions.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}</select></div></div>
          </fieldset><button disabled={busy}>Create activity</button></form></section>}

      <section className="card register"><div className="table-heading"><div><h2>{can('crm.activities.read.all') ? 'All activities' : 'My activities'}</h2><p>{acts ? `Today in ${acts.timezone}: ${acts.today}. Overdue means open and due before today.` : 'Activities available to your account'}</p></div><span>{acts ? `${acts.total} activities` : 'Loading'}</span></div>
        {actDrill && <p role="status" className="crm-status">Showing: {actDrill.label} <button type="button" className="secondary" onClick={() => { setActDrill(null); void run(() => loadActs(1, actView, null)); }}>Clear drill-through filter</button></p>}
        <form className="crm-filters" onSubmit={e => { e.preventDefault(); void run(() => loadActs(1)); }}>
          <div className="crm-field"><label htmlFor="act-view">Show</label><select id="act-view" value={actView} onChange={e => setActView(e.target.value as typeof actView)}>{(Object.keys(activityViewLabels) as (keyof typeof activityViewLabels)[]).map(v => <option key={v} value={v}>{activityViewLabels[v]}</option>)}</select></div>
          <div className="crm-field"><label htmlFor="act-search">Search number or subject</label><input id="act-search" maxLength={100} value={actSearch} onChange={e => setActSearch(e.target.value)}/></div>
          {can('crm.activities.read.all') && <label className="crm-inline"><input type="checkbox" checked={actMine} onChange={e => setActMine(e.target.checked)}/> Assigned to me only</label>}
          <button className="secondary" disabled={busy}>Apply filters</button></form>
        <div className="table-scroll"><table><caption className="sr-only">Activities</caption><thead><tr><th scope="col">Activity</th><th scope="col">Type</th><th scope="col">Subject</th><th scope="col">Linked to</th><th scope="col">Assigned to</th><th scope="col">Due</th><th scope="col">State</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>{acts?.items.map(item => <tr key={item.id} aria-selected={act?.id === item.id}><td><strong>{item.number}</strong></td><td>{activityTypeLabels[item.type]}</td><td>{item.subject}</td><td>{item.leadNumber || item.opportunityNumber} {item.linkedName}</td><td>{item.assigneeEmail}{!item.assigneeEligible && ' (inactive)'}</td><td>{item.dueDate}</td><td>{item.overdue ? 'Overdue' : item.state === 'OPEN' ? 'Open' : item.state === 'COMPLETED' ? 'Completed' : 'Cancelled'}</td>
            <td><button className="secondary" disabled={busy} aria-label={`Open ${item.number}`} onClick={() => void run(() => openAct(item.id))}>Open</button></td></tr>)}</tbody></table></div>
        {acts?.items.length === 0 && <p className="empty">No activities match this view.</p>}
        <div className="pagination"><button className="secondary" disabled={busy || actPage === 1} onClick={() => void run(() => loadActs(actPage - 1))}>Previous</button><span>Page {actPage}</span><button className="secondary" disabled={busy || !acts || actPage * acts.pageSize >= acts.total} onClick={() => void run(() => loadActs(actPage + 1))}>Next</button></div>
      </section>

      {act && <section className="card register crm-detail" aria-labelledby="act-title"><h2 id="act-title">{act.number} · {act.subject}</h2>
        <p className="crm-status">{activityTypeLabels[act.type]} · {act.overdue ? 'Overdue' : act.state === 'OPEN' ? 'Open' : act.state === 'COMPLETED' ? 'Completed' : 'Cancelled'} · Due {act.dueDate} · Assigned to {act.assigneeEmail}{!act.assigneeEligible && ' (no longer an active sales user)'} · Version {act.version}</p>
        {modifiable ? <form onSubmit={e => { e.preventDefault(); void run(async () => {
          const input = { version: act.version, type: actEdit.type, subject: actEdit.subject.trim(), notes: actEdit.notes.trim(), dueDate: actEdit.dueDate };
          const r = await write(`updateActivity:${act.id}`, input, k => window.erp.crmUpdateActivity(act.id, input, k)); if (r) await afterActChange(r, 'Activity saved.');
        }); }}><div className="crm-grid">
          <div className="crm-field"><label htmlFor="edit-act-type">Type</label><select id="edit-act-type" value={actEdit.type} onChange={e => setActEdit({ ...actEdit, type: e.target.value as CrmActivityType })}>{crmActivityTypes.map(t => <option key={t} value={t}>{activityTypeLabels[t]}</option>)}</select></div>
          <div className="crm-field"><label htmlFor="edit-act-subject">Subject</label><input id="edit-act-subject" required minLength={3} maxLength={160} value={actEdit.subject} onChange={e => setActEdit({ ...actEdit, subject: e.target.value })}/></div>
          <div className="crm-field"><label htmlFor="edit-act-due">Due date</label><input id="edit-act-due" type="date" required value={actEdit.dueDate} onChange={e => setActEdit({ ...actEdit, dueDate: e.target.value })}/></div>
          <div className="crm-field crm-wide"><label htmlFor="edit-act-notes">Notes</label><textarea id="edit-act-notes" rows={2} maxLength={500} value={actEdit.notes} onChange={e => setActEdit({ ...actEdit, notes: e.target.value })}/></div>
        </div><button disabled={busy}>Save activity</button></form>
          : <dl className="crm-summary"><dt>Linked to</dt><dd>{act.leadNumber || act.opportunityNumber} {act.linkedName}</dd><dt>Notes</dt><dd>{act.notes || '—'}</dd>{act.state !== 'OPEN' && <><dt>{act.state === 'COMPLETED' ? 'Completion note' : 'Cancellation reason'}</dt><dd>{act.closeNote || '—'}</dd></>}</dl>}
        {act.state === 'OPEN' && <div className="crm-actions">
          {modifiable && <form onSubmit={e => { e.preventDefault(); void run(async () => { const input = { version: act.version, note: actCompleteNote.trim() }; const r = await write(`completeActivity:${act.id}`, input, k => window.erp.crmCompleteActivity(act.id, input, k)); if (r) await afterActChange(r, 'Activity completed.'); }); }}>
            <h3>Complete</h3><label htmlFor="act-complete-note">Completion note (optional)</label><input id="act-complete-note" maxLength={500} value={actCompleteNote} onChange={e => setActCompleteNote(e.target.value)}/><button disabled={busy}>Complete activity</button></form>}
          {modifiable && <form onSubmit={e => { e.preventDefault(); void run(async () => { const input = { version: act.version, reason: actCancelReason.trim() }; const r = await write(`cancelActivity:${act.id}`, input, k => window.erp.crmCancelActivity(act.id, input, k)); if (r) await afterActChange(r, 'Activity cancelled.'); }); }}>
            <h3>Cancel</h3><label htmlFor="act-cancel-reason">Reason for cancelling</label><input id="act-cancel-reason" required minLength={3} maxLength={500} value={actCancelReason} onChange={e => setActCancelReason(e.target.value)}/><button className="secondary" disabled={busy}>Cancel activity</button></form>}
          {can('crm.leads.assign') && <form onSubmit={e => { e.preventDefault(); void run(async () => { const input = { version: act.version, assigneeId: actReassignTo, reason: actReassignReason.trim() }; const r = await write(`reassignActivity:${act.id}`, input, k => window.erp.crmReassignActivity(act.id, input, k)); if (r) await afterActChange(r, `Activity reassigned to ${r.assigneeEmail}.`); }); }}>
            <h3>Reassign</h3><label htmlFor="act-reassign-to">New assignee</label><select id="act-reassign-to" required value={actReassignTo} onChange={e => setActReassignTo(e.target.value)}><option value="">Choose a user</option>{owners.filter(o => o.id !== act.assigneeId).map(o => <option key={o.id} value={o.id}>{o.email}</option>)}</select>
            <label htmlFor="act-reassign-reason">Reason for reassigning</label><input id="act-reassign-reason" required minLength={3} maxLength={500} value={actReassignReason} onChange={e => setActReassignReason(e.target.value)}/><button disabled={busy || !actReassignTo}>Reassign activity</button></form>}
        </div>}
        {act.state === 'OPEN' && !modifiable && <p>Only the assignee or a sales manager can change this activity.</p>}
        <History entries={actHistory}/>
      </section>}
    </>;
  }

  function pipelineView() {
    const inr = (g: CrmPipelineGroup) => g.count ? `INR ${g.value}${g.withValue < g.count ? ` (${g.withValue} of ${g.count} have an estimate)` : ''}` : '—';
    const pct = (value: number | null) => value === null ? '—' : `${(value * 100).toFixed(1)}%`;
    const view = (label: string, onClick: () => void) => <button type="button" className="secondary" disabled={busy} aria-label={label} onClick={onClick}>View</button>;
    const period = pipe ? { closedFrom: pipe.period.from, closedTo: pipe.period.to } : {};
    return <>
      <section className="card"><h2>Report period</h2><p>The period applies to closing dates, lead creation dates and completed work. Open items are always shown as of now.{pipe ? ` Today is ${pipe.today} (${pipe.timezone}); calculated ${new Date(pipe.asOf).toLocaleString()}.` : ''}</p>
        <form className="crm-filters" onSubmit={e => { e.preventDefault(); void run(loadPipeline); }}>
          <div className="crm-field"><label htmlFor="pipe-from">From</label><input id="pipe-from" type="date" required value={pipeFrom} onChange={e => setPipeFrom(e.target.value)}/></div>
          <div className="crm-field"><label htmlFor="pipe-to">To</label><input id="pipe-to" type="date" required value={pipeTo} onChange={e => setPipeTo(e.target.value)}/></div>
          <button disabled={busy}>Update report</button></form>
        <p className="crm-status">{can('crm.opportunities.read.all') ? 'All teams' : 'Your own records'} · Estimates are INR forecasts, not orders, invoices, revenue or cash.</p></section>
      {pipe && <>
        <section className="card register"><h2>Open opportunities</h2>
          <div className="table-scroll"><table><caption className="sr-only">Open opportunities</caption><thead><tr><th scope="col">Measure</th><th scope="col">Opportunities</th><th scope="col">Estimated value</th><th scope="col"><span className="sr-only">Drill-through</span></th></tr></thead><tbody>
            <tr><td>Open now</td><td>{pipe.open.count}</td><td>{inr(pipe.open)}</td><td>{view('View open opportunities', () => drillOpps('OPEN', { label: 'open opportunities' }))}</td></tr>
            <tr><td>Open and past expected close date</td><td>{pipe.openPastExpectedClose.count}</td><td>{inr(pipe.openPastExpectedClose)}</td><td>{view('View open opportunities past expected close', () => drillOpps('OPEN', { label: 'open opportunities past their expected close date', overdueClose: true }))}</td></tr></tbody></table></div>
          <h3>By expected close month</h3>
          {pipe.openByCloseMonth.length ? <div className="table-scroll"><table><caption className="sr-only">Open opportunities by expected close month</caption><thead><tr><th scope="col">Month</th><th scope="col">Opportunities</th><th scope="col">Estimated value</th></tr></thead><tbody>{pipe.openByCloseMonth.map(m => <tr key={m.month}><td>{m.month}</td><td>{m.count}</td><td>{inr(m)}</td></tr>)}</tbody></table></div> : <p className="empty">No open opportunities.</p>}
          <h3>By owner</h3>
          {pipe.openByOwner.length ? <div className="table-scroll"><table><caption className="sr-only">Open opportunities by owner</caption><thead><tr><th scope="col">Owner</th><th scope="col">Opportunities</th><th scope="col">Estimated value</th><th scope="col"><span className="sr-only">Drill-through</span></th></tr></thead><tbody>{pipe.openByOwner.map(o => <tr key={o.ownerId}><td>{o.ownerEmail}</td><td>{o.count}</td><td>{inr(o)}</td><td>{view(`View open opportunities of ${o.ownerEmail}`, () => drillOpps('OPEN', { label: `open opportunities of ${o.ownerEmail}`, ownerId: o.ownerId }))}</td></tr>)}</tbody></table></div> : <p className="empty">No open opportunities.</p>}
        </section>
        <section className="card register"><h2>Won and lost in the period</h2><p>Win rate = Won ÷ (Won + Lost), by count, for opportunities closed in the period.</p>
          <div className="table-scroll"><table><caption className="sr-only">Won and lost opportunities</caption><thead><tr><th scope="col">Outcome</th><th scope="col">Opportunities</th><th scope="col">Estimated value</th><th scope="col"><span className="sr-only">Drill-through</span></th></tr></thead><tbody>
            <tr><td>Won</td><td>{pipe.closed.won.count}</td><td>{inr(pipe.closed.won)}</td><td>{view('View won opportunities', () => drillOpps('WON', { label: `opportunities won ${pipe.period.from} to ${pipe.period.to}`, ...period }))}</td></tr>
            <tr><td>Lost</td><td>{pipe.closed.lost.count}</td><td>{inr(pipe.closed.lost)}</td><td>{view('View lost opportunities', () => drillOpps('LOST', { label: `opportunities lost ${pipe.period.from} to ${pipe.period.to}`, ...period }))}</td></tr></tbody></table></div>
          <p>Win rate: <strong>{pct(pipe.closed.winRate)}</strong></p>
          <p>Win reasons: {pipe.closed.winReasons.length ? pipe.closed.winReasons.map(r => `${outcomeLabels[r.reason] || r.reason} ${r.count}`).join(', ') : 'none'}. Loss reasons: {pipe.closed.lossReasons.length ? pipe.closed.lossReasons.map(r => `${outcomeLabels[r.reason] || r.reason} ${r.count}`).join(', ') : 'none'}.</p></section>
        <section className="card register"><h2>Leads</h2><p>Lead conversion rate = Converted ÷ leads created in the period, using each lead's current status.</p>
          <div className="table-scroll"><table><caption className="sr-only">Leads by status</caption><thead><tr><th scope="col">Status now</th><th scope="col">Leads</th><th scope="col"><span className="sr-only">Drill-through</span></th></tr></thead><tbody>{(Object.keys(statusLabels) as CrmLeadStatus[]).map(st => <tr key={st}><td>{statusLabels[st]}</td><td>{pipe.leads.byStatus[st]}</td><td>{view(`View ${statusLabels[st]} leads`, () => drillLeads(st, null))}</td></tr>)}</tbody></table></div>
          <p>Created in the period: <strong>{pipe.leads.createdInPeriod}</strong> · converted {pipe.leads.convertedOfCreated} · disqualified {pipe.leads.disqualifiedOfCreated} · conversion rate <strong>{pct(pipe.leads.conversionRate)}</strong> {canLeads && view('View leads created in the period', () => drillLeads('ALL', { label: `leads created ${pipe.period.from} to ${pipe.period.to}`, createdFrom: pipe.period.from, createdTo: pipe.period.to }))}</p></section>
        {canActivities && <section className="card register"><h2>Follow-up activities</h2>
          <div className="table-scroll"><table><caption className="sr-only">Follow-up activities</caption><thead><tr><th scope="col">Measure</th><th scope="col">Activities</th><th scope="col"><span className="sr-only">Drill-through</span></th></tr></thead><tbody>
            <tr><td>Open now</td><td>{pipe.activities.open}</td><td aria-label="Shown by the next two rows">—</td></tr>
            <tr><td>Overdue (open, due before today)</td><td>{pipe.activities.overdue}</td><td>{view('View overdue activities', () => drillActs('OVERDUE', null))}</td></tr>
            <tr><td>Upcoming (open, due today or later)</td><td>{pipe.activities.open - pipe.activities.overdue}</td><td>{view('View upcoming activities', () => drillActs('UPCOMING', null))}</td></tr>
            <tr><td>Of which due within 7 days of today</td><td>{pipe.activities.dueNext7Days}</td><td aria-label="Included in upcoming">—</td></tr>
            <tr><td>Completed in the period</td><td>{pipe.activities.completedInPeriod}</td><td>{view('View completed activities', () => drillActs('COMPLETED', { label: `activities completed ${pipe.period.from} to ${pipe.period.to}`, ...period }))}</td></tr>
            <tr><td>Cancelled in the period</td><td>{pipe.activities.cancelledInPeriod}</td><td>{view('View cancelled activities', () => drillActs('CANCELLED', { label: `activities cancelled ${pipe.period.from} to ${pipe.period.to}`, ...period }))}</td></tr></tbody></table></div>
          <h3>Overdue by assignee</h3>
          {pipe.activities.overdueByAssignee.length ? <div className="table-scroll"><table><caption className="sr-only">Overdue activities by assignee</caption><thead><tr><th scope="col">Assignee</th><th scope="col">Overdue</th><th scope="col"><span className="sr-only">Drill-through</span></th></tr></thead><tbody>{pipe.activities.overdueByAssignee.map(a => <tr key={a.assigneeId}><td>{a.assigneeEmail}</td><td>{a.count}</td><td>{view(`View overdue activities of ${a.assigneeEmail}`, () => drillActs('OVERDUE', { label: `overdue activities of ${a.assigneeEmail}`, assigneeId: a.assigneeId }))}</td></tr>)}</tbody></table></div> : <p className="empty">Nothing is overdue.</p>}
        </section>}
      </>}
    </>;
  }

  function handoffsView() {
    const mine = handoff?.senderEmail === user.email;
    return <>
      <section className="card register"><div className="table-heading"><div><h2>{can('crm.handoffs.read.all') ? 'All handoffs' : 'My handoffs'}</h2><p>Receiving responsibility is a manual Sales process; a manager other than the sender acknowledges each handoff.</p></div><span>{handoffs ? `${handoffs.total} handoffs` : 'Loading'}</span></div>
        <form className="crm-filters" onSubmit={e => { e.preventDefault(); void run(() => loadHandoffs(1)); }}>
          <div className="crm-field"><label htmlFor="handoff-state">State</label><select id="handoff-state" value={handoffState} onChange={e => setHandoffState(e.target.value as typeof handoffState)}><option value="ALL">All</option><option value="PENDING">Pending</option><option value="ACKNOWLEDGED">Acknowledged</option><option value="WITHDRAWN">Withdrawn</option></select></div>
          <div className="crm-field"><label htmlFor="handoff-search">Search handoff, customer or opportunity</label><input id="handoff-search" maxLength={100} value={handoffSearch} onChange={e => setHandoffSearch(e.target.value)}/></div>
          <button className="secondary" disabled={busy}>Apply filters</button></form>
        <div className="table-scroll"><table><caption className="sr-only">Sales handoffs</caption><thead><tr><th scope="col">Handoff</th><th scope="col">Opportunity</th><th scope="col">Customer</th><th scope="col">State</th><th scope="col">Sent by</th><th scope="col">Sent</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>{handoffs?.items.map(item => <tr key={item.id} aria-selected={handoff?.id === item.id}><td><strong>{item.number}</strong></td><td>{item.opportunityNumber}</td><td>{item.customerCode} {item.customerName}</td><td>{item.state === 'PENDING' ? 'Pending' : item.state === 'ACKNOWLEDGED' ? 'Acknowledged' : 'Withdrawn'}</td><td>{item.senderEmail}</td><td>{new Date(item.sentAt).toLocaleDateString()}</td>
            <td><button className="secondary" disabled={busy} aria-label={`Open ${item.number}`} onClick={() => void run(() => openHandoff(item.id))}>Open</button></td></tr>)}</tbody></table></div>
        {handoffs?.items.length === 0 && <p className="empty">No handoffs match these filters.</p>}
        <div className="pagination"><button className="secondary" disabled={busy || handoffPage === 1} onClick={() => void run(() => loadHandoffs(handoffPage - 1))}>Previous</button><span>Page {handoffPage}</span><button className="secondary" disabled={busy || !handoffs || handoffPage * handoffs.pageSize >= handoffs.total} onClick={() => void run(() => loadHandoffs(handoffPage + 1))}>Next</button></div>
      </section>
      {handoff && <section className="card register crm-detail" aria-labelledby="handoff-title"><h2 id="handoff-title">{handoff.number} · {handoff.opportunityNumber}</h2>
        <p className="crm-status">{handoff.state === 'PENDING' ? 'Pending' : handoff.state === 'ACKNOWLEDGED' ? 'Acknowledged' : 'Withdrawn'} · Receiver: {handoff.receiver} · Sent by {handoff.senderEmail} on {new Date(handoff.sentAt).toLocaleString()} · Version {handoff.version}</p>
        <dl className="crm-summary"><dt>Customer</dt><dd>{handoff.payload.customer.code} {handoff.payload.customer.name}</dd><dt>Opportunity</dt><dd>{handoff.payload.source.opportunityNumber} {handoff.payload.opportunity.description}</dd><dt>Expected close</dt><dd>{handoff.payload.opportunity.expectedCloseDate}</dd>
          <dt>Estimate</dt><dd>{handoff.payload.opportunity.estimatedValue ? `INR ${handoff.payload.opportunity.estimatedValue} (forecast only)` : 'Not recorded'}</dd><dt>Owner</dt><dd>{handoff.payload.opportunity.ownerEmail}</dd>
          <dt>Contacts</dt><dd>{handoff.payload.contacts.length ? handoff.payload.contacts.map(c => c.displayName + (c.jobTitle ? ` (${c.jobTitle})` : '')).join(', ') : 'None'}</dd><dt>Next action</dt><dd>{handoff.nextAction}</dd>
          {handoff.acknowledgedByEmail && <><dt>Acknowledged</dt><dd>{handoff.acknowledgedByEmail} on {new Date(handoff.acknowledgedAt!).toLocaleString()}{handoff.ackNote && ` — ${handoff.ackNote}`}</dd></>}
          {handoff.withdrawnByEmail && <><dt>Withdrawn</dt><dd>{handoff.withdrawnByEmail}: {handoff.withdrawReason}</dd></>}</dl>
        <p>This is a frozen summary for a manual Sales process. It is not an order, invoice, cash receipt or revenue, and it does not change the customer record.</p>
        {handoff.state === 'PENDING' && <div className="crm-actions">
          {can('crm.handoffs.acknowledge') && !mine && <form onSubmit={e => { e.preventDefault(); void run(async () => { const input = { version: handoff.version, note: handoffNote.trim() }; const r = await write(`ack:${handoff.id}`, input, k => window.erp.crmAcknowledgeHandoff(handoff.id, input, k)); if (r) await afterHandoffChange(r, 'Handoff acknowledged.'); }); }}>
            <h3>Acknowledge</h3><label htmlFor="handoff-note">Note (optional)</label><input id="handoff-note" maxLength={500} value={handoffNote} onChange={e => setHandoffNote(e.target.value)}/><button disabled={busy}>Acknowledge handoff</button></form>}
          {can('crm.handoffs.acknowledge') && mine && <p>You sent this handoff, so another manager must acknowledge it.</p>}
          {can('crm.handoffs.manage') && (mine || can('crm.handoffs.read.all')) && <form onSubmit={e => { e.preventDefault(); void run(async () => { const input = { version: handoff.version, reason: handoffReason.trim() }; const r = await write(`withdraw:${handoff.id}`, input, k => window.erp.crmWithdrawHandoff(handoff.id, input, k)); if (r) await afterHandoffChange(r, 'Handoff withdrawn.'); }); }}>
            <h3>Withdraw</h3><label htmlFor="handoff-reason">Reason for withdrawing</label><input id="handoff-reason" required minLength={3} maxLength={500} value={handoffReason} onChange={e => setHandoffReason(e.target.value)}/><button className="secondary" disabled={busy}>Withdraw handoff</button></form>}
        </div>}
        <History entries={handoffHistory}/>
      </section>}
    </>;
  }

  function conversionsView() {
    return <>
      <section className="card register"><div className="table-heading"><div><h2>Pending requests</h2><p>Each request needs a current steward duplicate review. You cannot approve your own request.</p></div><span>{convReqs ? `${convReqs.total} pending` : 'Loading'}</span></div>
        <div className="crm-field"><label htmlFor="conv-text">Decision note (optional when approving) or reason (required when rejecting)</label><input id="conv-text" maxLength={500} value={convText} onChange={e => setConvText(e.target.value)}/></div>
        <div className="table-scroll"><table><caption className="sr-only">Pending new-customer requests</caption><thead><tr><th scope="col">Lead</th><th scope="col">Prospect</th><th scope="col">New customer</th><th scope="col">Reason</th><th scope="col">Requested by</th><th scope="col">Requested</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>{convReqs?.items.map(item => <tr key={item.id}><td><strong>{item.leadNumber}</strong></td><td>{item.leadName}</td><td>{item.customerCode} {item.customerName}</td><td>{item.rationale}{item.stale && ' (lead changed since the request)'}</td><td>{item.requestedByEmail}</td><td>{new Date(item.requestedAt).toLocaleDateString()}</td>
            <td><button disabled={busy || item.stale} aria-label={`Approve ${item.customerCode}`} onClick={() => void run(async () => { const input = { note: convText.trim() }; const r = await write(`approve:${item.id}`, input, k => window.erp.crmApproveConversion(item.id, input, k)); if (r) { setMessage(`Request approved. Customer ${item.customerCode} created and ${item.leadNumber} converted.`); setConvText(''); await loadConvReqs(); } })}>Approve</button>{' '}
              <button className="secondary" disabled={busy} aria-label={`Reject ${item.customerCode}`} onClick={() => void run(async () => { const input = { reason: convText.trim() }; const r = await write(`reject:${item.id}`, input, k => window.erp.crmRejectConversion(item.id, input, k)); if (r) { setMessage(`Request for ${item.customerCode} rejected.`); setConvText(''); await loadConvReqs(); } })}>Reject</button></td></tr>)}</tbody></table></div>
        {convReqs?.items.length === 0 && <p className="empty">No requests are waiting for review.</p>}
        <div className="pagination"><button className="secondary" disabled={busy || convPage === 1} onClick={() => void run(() => loadConvReqs(convPage - 1))}>Previous</button><span>Page {convPage}</span><button className="secondary" disabled={busy || !convReqs || convPage * convReqs.pageSize >= convReqs.total} onClick={() => void run(() => loadConvReqs(convPage + 1))}>Next</button></div>
      </section>
    </>;
  }

  function opportunitiesView() {
    const closeReasons = outcome === 'WON' ? crmWinReasons : crmLossReasons;
    const editable = !!opp && opp.stage === 'OPEN' && canOpportunityEdit;
    const leadChoice = qualifiedLeads.some(l => l.id === newOpp.leadId) ? newOpp.leadId : (qualifiedLeads[0]?.id ?? '');
    return <>
      {canOpportunityEdit && <section className="card"><h2>New opportunity</h2><p>Link the opportunity to one Qualified lead{can('crm.opportunities.customer') ? ' or to an existing customer' : ''}. Estimated value is in INR, optional, and is a forecast only.</p>
        <form onSubmit={e => { e.preventDefault(); void run(async () => {
          const link = newOpp.linkKind === 'lead' ? { leadId: leadChoice } : { customerCode: newOpp.customerCode.trim() };
          const input = { description: newOpp.description.trim(), expectedCloseDate: newOpp.expectedCloseDate, estimatedValue: newOpp.estimatedValue.trim() || null, ...(newOpp.ownerId !== user.id ? { ownerId: newOpp.ownerId } : {}), link };
          const r = await write('createOpportunity', input, k => window.erp.crmCreateOpportunity(input, k));
          if (r) { setNewOpp({ ...newOpp, description: '', expectedCloseDate: '', estimatedValue: '', customerCode: '' }); await afterOppChange(r, `Opportunity ${r.number} created.`); }
        }); }}>
          <div className="crm-grid">
            <div className="crm-field crm-wide"><label htmlFor="opp-desc">Description</label><input id="opp-desc" required minLength={3} maxLength={300} value={newOpp.description} onChange={e => setNewOpp({ ...newOpp, description: e.target.value })}/></div>
            <div className="crm-field"><label htmlFor="opp-close">Expected close date</label><input id="opp-close" type="date" required value={newOpp.expectedCloseDate} onChange={e => setNewOpp({ ...newOpp, expectedCloseDate: e.target.value })}/></div>
            <div className="crm-field"><label htmlFor="opp-value">Estimated value, INR (optional)</label><input id="opp-value" inputMode="decimal" pattern="\d{1,12}(\.\d{1,2})?" maxLength={15} value={newOpp.estimatedValue} onChange={e => setNewOpp({ ...newOpp, estimatedValue: e.target.value })}/></div>
            {can('crm.leads.assign') && <div className="crm-field"><label htmlFor="opp-owner">Owner</label><select id="opp-owner" value={newOpp.ownerId} onChange={e => setNewOpp({ ...newOpp, ownerId: e.target.value })}>{owners.map(o => <option key={o.id} value={o.id}>{o.email}</option>)}</select></div>}
          </div>
          <fieldset className="crm-fieldset"><legend>Linked to</legend>
            <label className="crm-inline"><input type="radio" name="opp-link" checked={newOpp.linkKind === 'lead'} onChange={() => setNewOpp({ ...newOpp, linkKind: 'lead' })}/> Qualified lead</label>
            {can('crm.opportunities.customer') && <label className="crm-inline"><input type="radio" name="opp-link" checked={newOpp.linkKind === 'customer'} onChange={() => setNewOpp({ ...newOpp, linkKind: 'customer' })}/> Existing customer</label>}
            {newOpp.linkKind === 'lead' ? <div className="crm-grid"><div className="crm-field"><label htmlFor="opp-lead-find">Find a Qualified lead</label><input id="opp-lead-find" maxLength={100} value={leadFind} onChange={e => setLeadFind(e.target.value)}/><button type="button" className="secondary" disabled={busy} onClick={() => void run(findLeads)}>Find leads</button></div>
              <div className="crm-field"><label htmlFor="opp-lead">Lead</label><select id="opp-lead" required value={leadChoice} onChange={e => setNewOpp({ ...newOpp, leadId: e.target.value })}><option value="">Choose a lead</option>{qualifiedLeads.map(l => <option key={l.id} value={l.id}>{l.number} — {l.displayName}</option>)}</select></div></div>
              : <div className="crm-field"><label htmlFor="opp-customer">Customer code</label><input id="opp-customer" required maxLength={32} value={newOpp.customerCode} onChange={e => setNewOpp({ ...newOpp, customerCode: e.target.value })}/></div>}
          </fieldset><button disabled={busy}>Create opportunity</button></form></section>}

      <section className="card register"><div className="table-heading"><div><h2>{can('crm.opportunities.read.all') ? 'All opportunities' : 'My opportunities'}</h2><p>Opportunities available to your account</p></div><span>{opps ? `${opps.total} opportunities` : 'Loading'}</span></div>
        {oppDrill && <p role="status" className="crm-status">Showing: {oppDrill.label} <button type="button" className="secondary" onClick={() => { setOppDrill(null); void run(() => loadOpps(1, null)); }}>Clear drill-through filter</button></p>}
        <form className="crm-filters" onSubmit={e => { e.preventDefault(); void run(() => loadOpps(1)); }}>
          <div className="crm-field"><label htmlFor="opp-search">Search number or description</label><input id="opp-search" maxLength={100} value={oppSearch} onChange={e => setOppSearch(e.target.value)}/></div>
          <div className="crm-field"><label htmlFor="opp-stage">Stage</label><select id="opp-stage" value={oppStage} onChange={e => setOppStage(e.target.value as typeof oppStage)}><option value="ALL">All</option>{(Object.keys(stageLabels) as CrmOpportunityStage[]).map(v => <option key={v} value={v}>{stageLabels[v]}</option>)}</select></div>
          <button className="secondary" disabled={busy}>Apply filters</button></form>
        <div className="table-scroll"><table><caption className="sr-only">Opportunities</caption><thead><tr><th scope="col">Opportunity</th><th scope="col">Description</th><th scope="col">Linked to</th><th scope="col">Stage</th><th scope="col">Owner</th><th scope="col">Expected close</th><th scope="col">Estimate (INR)</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>{opps?.items.map(item => <tr key={item.id} aria-selected={opp?.id === item.id}><td><strong>{item.number}</strong></td><td>{item.description}</td><td>{item.leadNumber ? `${item.leadNumber} ${item.leadName}` : `${item.customerCode} ${item.customerName}`}</td><td>{stageLabels[item.stage]}</td><td>{item.ownerEmail}{!item.ownerEligible && ' (inactive)'}</td><td>{item.expectedCloseDate}</td><td>{item.estimatedValue ?? '—'}</td>
            <td><button className="secondary" disabled={busy} aria-label={`Open ${item.number}`} onClick={() => void run(() => openOpp(item.id))}>Open</button></td></tr>)}</tbody></table></div>
        {opps?.items.length === 0 && <p className="empty">No opportunities match these filters.</p>}
        <div className="pagination"><button className="secondary" disabled={busy || oppPage === 1} onClick={() => void run(() => loadOpps(oppPage - 1))}>Previous</button><span>Page {oppPage}</span><button className="secondary" disabled={busy || !opps || oppPage * opps.pageSize >= opps.total} onClick={() => void run(() => loadOpps(oppPage + 1))}>Next</button></div>
      </section>

      {opp && <section className="card register crm-detail" aria-labelledby="opp-title"><h2 id="opp-title">{opp.number} · {opp.description}</h2>
        <p className="crm-status">Stage: <strong>{stageLabels[opp.stage]}</strong>{opp.outcomeReason && ` — ${outcomeLabels[opp.outcomeReason]}${opp.outcomeNote ? `: ${opp.outcomeNote}` : ''}`} · Owner {opp.ownerEmail}{!opp.ownerEligible && ' (no longer an active sales user)'} · Version {opp.version}</p>
        {editable ? <form onSubmit={e => { e.preventDefault(); void run(async () => {
          const input = { version: opp.version, description: oppEdit.description.trim(), expectedCloseDate: oppEdit.expectedCloseDate, estimatedValue: oppEdit.estimatedValue.trim() || null };
          const r = await write(`updateOpportunity:${opp.id}`, input, k => window.erp.crmUpdateOpportunity(opp.id, input, k)); if (r) await afterOppChange(r, 'Opportunity saved.');
        }); }}><div className="crm-grid">
          <div className="crm-field crm-wide"><label htmlFor="edit-opp-desc">Description</label><input id="edit-opp-desc" required minLength={3} maxLength={300} value={oppEdit.description} onChange={e => setOppEdit({ ...oppEdit, description: e.target.value })}/></div>
          <div className="crm-field"><label htmlFor="edit-opp-close">Expected close date</label><input id="edit-opp-close" type="date" required value={oppEdit.expectedCloseDate} onChange={e => setOppEdit({ ...oppEdit, expectedCloseDate: e.target.value })}/></div>
          <div className="crm-field"><label htmlFor="edit-opp-value">Estimated value, INR</label><input id="edit-opp-value" inputMode="decimal" pattern="\d{1,12}(\.\d{1,2})?" maxLength={15} value={oppEdit.estimatedValue} onChange={e => setOppEdit({ ...oppEdit, estimatedValue: e.target.value })}/></div>
        </div><button disabled={busy}>Save opportunity</button></form>
          : <dl className="crm-summary"><dt>Linked to</dt><dd>{opp.leadNumber ? `${opp.leadNumber} ${opp.leadName}` : `${opp.customerCode} ${opp.customerName}`}</dd><dt>Expected close</dt><dd>{opp.expectedCloseDate}</dd><dt>Estimate</dt><dd>{opp.estimatedValue ? `INR ${opp.estimatedValue} (forecast only)` : 'Not recorded'}</dd></dl>}
        <div className="crm-actions">
          {editable && <form onSubmit={e => { e.preventDefault(); void run(async () => {
            const input = { version: opp.version, reason: outcomeReason as never, note: outcomeNote.trim() };
            const r = await write(`${outcome}:${opp.id}`, input, k => outcome === 'WON' ? window.erp.crmWinOpportunity(opp.id, input, k) : window.erp.crmLoseOpportunity(opp.id, input, k));
            if (r) await afterOppChange(r, outcome === 'WON' ? 'Opportunity marked Won. No order, invoice or revenue was created.' : 'Opportunity marked Lost.');
          }); }}>
            <h3>Close the opportunity</h3>
            <label className="crm-inline"><input type="radio" name="opp-outcome" checked={outcome === 'WON'} onChange={() => { setOutcome('WON'); setOutcomeReason('FIT_VALUE'); }}/> Won</label>
            <label className="crm-inline"><input type="radio" name="opp-outcome" checked={outcome === 'LOST'} onChange={() => { setOutcome('LOST'); setOutcomeReason('PRICE'); }}/> Lost</label>
            <label htmlFor="opp-reason">Reason</label><select id="opp-reason" value={outcomeReason} onChange={e => setOutcomeReason(e.target.value)}>{closeReasons.map(r => <option key={r} value={r}>{outcomeLabels[r]}</option>)}</select>
            <label htmlFor="opp-note">{outcomeReason === 'OTHER' ? 'Explanation (required)' : 'Note (optional)'}</label><input id="opp-note" maxLength={500} required={outcomeReason === 'OTHER'} minLength={outcomeReason === 'OTHER' ? 3 : 0} value={outcomeNote} onChange={e => setOutcomeNote(e.target.value)}/>
            <button disabled={busy}>Close opportunity</button></form>}
          {opp.stage !== 'OPEN' && can('crm.opportunities.reopen') && <form onSubmit={e => { e.preventDefault(); void run(async () => { const input = { version: opp.version, reason: oppReopenReason.trim() }; const r = await write(`reopenOpportunity:${opp.id}`, input, k => window.erp.crmReopenOpportunity(opp.id, input, k)); if (r) await afterOppChange(r, 'Opportunity reopened.'); }); }}>
            <h3>Reopen</h3><label htmlFor="opp-reopen-reason">Reason for reopening</label><input id="opp-reopen-reason" required minLength={3} maxLength={500} value={oppReopenReason} onChange={e => setOppReopenReason(e.target.value)}/><button className="secondary" disabled={busy}>Reopen opportunity</button></form>}
          {opp.stage !== 'OPEN' && !can('crm.opportunities.reopen') && <p>A sales manager can reopen this opportunity.</p>}
          {opp.stage === 'OPEN' && can('crm.leads.assign') && <form onSubmit={e => { e.preventDefault(); void run(async () => { const input = { version: opp.version, ownerId: oppTransferOwner, reason: oppTransferReason.trim() }; const r = await write(`transferOpportunity:${opp.id}`, input, k => window.erp.crmTransferOpportunity(opp.id, input, k)); if (r) await afterOppChange(r, `Opportunity transferred to ${r.ownerEmail}.`); }); }}>
            <h3>Transfer ownership</h3><label htmlFor="opp-transfer-owner">New owner</label><select id="opp-transfer-owner" required value={oppTransferOwner} onChange={e => setOppTransferOwner(e.target.value)}><option value="">Choose an owner</option>{owners.filter(o => o.id !== opp.ownerId).map(o => <option key={o.id} value={o.id}>{o.email}</option>)}</select>
            <label htmlFor="opp-transfer-reason">Reason for transfer</label><input id="opp-transfer-reason" required minLength={3} maxLength={500} value={oppTransferReason} onChange={e => setOppTransferReason(e.target.value)}/><button disabled={busy || !oppTransferOwner}>Transfer opportunity</button></form>}
        </div>
        {opp.stage === 'WON' && opp.handoff && <p className="crm-status" role="status">Sales handoff {opp.handoff.number} is {opp.handoff.state.toLowerCase()}. It is a manual handoff, not an order, invoice or revenue.</p>}
        {opp.stage === 'WON' && !opp.handoff && handoffCheck && <div className="crm-actions"><div>
          <h3>Hand off to Sales</h3>
          <p>Sends a frozen summary of this Won opportunity and its customer for a manual Sales process. It is not an order, invoice, cash receipt or revenue.</p>
          {handoffCheck.blockers.length > 0 && <ul>{handoffCheck.blockers.map(b => <li key={b}>{b}</li>)}</ul>}
          {handoffCheck.preview && !handoffCheck.blockers.length && <form onSubmit={e => { e.preventDefault(); void run(async () => {
            const input = { opportunityId: opp.id, version: opp.version, nextAction: handoffNext.trim() };
            const r = await write(`handoff:${opp.id}`, input, k => window.erp.crmCreateHandoff(input, k));
            if (r) { await openOpp(opp.id); setMessage(`Handoff ${r.number} sent for manual Sales processing. No order, invoice or revenue was created.`); await loadOpps(); }
          }); }}>
            <dl className="crm-summary"><dt>Customer</dt><dd>{handoffCheck.preview.customer.code} {handoffCheck.preview.customer.name}</dd><dt>Opportunity</dt><dd>{handoffCheck.preview.source.opportunityNumber} {handoffCheck.preview.opportunity.description}, expected {handoffCheck.preview.opportunity.expectedCloseDate}</dd>
              <dt>Estimate</dt><dd>{handoffCheck.preview.opportunity.estimatedValue ? `INR ${handoffCheck.preview.opportunity.estimatedValue} (forecast only)` : 'Not recorded'}</dd><dt>Contacts</dt><dd>{handoffCheck.preview.contacts.length ? handoffCheck.preview.contacts.map(c => c.displayName + (c.jobTitle ? ` (${c.jobTitle})` : '')).join(', ') : 'None; email and phone are never included'}</dd></dl>
            <label htmlFor="handoff-next">Next action for Sales</label><input id="handoff-next" required minLength={3} maxLength={300} value={handoffNext} onChange={e => setHandoffNext(e.target.value)}/>
            <button disabled={busy}>Send handoff</button></form>}
        </div></div>}
        <History entries={oppHistory}/>
      </section>}
    </>;
  }

  function duplicatesView() {
    return <>
      <section className="card register"><div className="table-heading"><div><h2>Leads awaiting review</h2><p>New or Qualified leads that are unreviewed, escalated, or changed since their review</p></div><span>{dupQueue ? `${dupQueue.total} leads` : 'Loading'}</span></div>
        <div className="table-scroll"><table><caption className="sr-only">Leads awaiting duplicate review</caption><thead><tr><th scope="col">Lead</th><th scope="col">Prospect</th><th scope="col">Status</th><th scope="col">Review state</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>{dupQueue?.items.map(item => <tr key={item.id} aria-selected={dupCase?.lead.id === item.id}><td><strong>{item.number}</strong></td><td>{item.displayName}</td><td>{statusLabels[item.status]}</td><td>{item.reviewState === 'NOT_REVIEWED' ? 'Not reviewed' : item.reviewState === 'ESCALATED' ? 'Escalated' : 'Changed since review'}</td>
            <td><button className="secondary" disabled={busy} aria-label={`Review ${item.number}`} onClick={() => void run(() => openCase(item.id))}>Review</button></td></tr>)}</tbody></table></div>
        {dupQueue?.items.length === 0 && <p className="empty">No leads are waiting for duplicate review.</p>}
        <div className="pagination"><button className="secondary" disabled={busy || dupPage === 1} onClick={() => void run(() => loadQueue(dupPage - 1))}>Previous</button><span>Page {dupPage}</span><button className="secondary" disabled={busy || !dupQueue || dupPage * dupQueue.pageSize >= dupQueue.total} onClick={() => void run(() => loadQueue(dupPage + 1))}>Next</button></div>
      </section>
      {dupCase && <section className="card register crm-detail" aria-labelledby="dup-title"><h2 id="dup-title">{dupCase.lead.number} · {dupCase.lead.displayName}</h2>
        <p className="crm-status">{statusLabels[dupCase.lead.status]} · Lead version {dupCase.lead.version}</p>
        <h3>Lead contacts</h3><ul className="crm-list">{dupCase.contacts.map((c, i) => <li key={i}><span>{c.displayName}{c.email && ` · ${c.email}`}{c.phone && ` · ${c.phone}`}</span></li>)}</ul>
        {dupCase.review && <p className={dupCase.review.current ? 'crm-status' : 'notice'} role="status">{dupCase.review.current ? 'Current review' : 'Earlier review, no longer current'}: {decisionLabels[dupCase.review.decision]}{dupCase.review.customerCode && ` (${dupCase.review.customerCode})`} by {dupCase.review.reviewerEmail} on {new Date(dupCase.review.reviewedAt).toLocaleString()} — {dupCase.review.rationale}</p>}
        <h3>Possible existing customers</h3>
        {dupCase.candidates.length ? <div className="table-scroll"><table><caption className="sr-only">Candidate customers and why they matched</caption><thead><tr><th scope="col">Customer</th><th scope="col">Name</th><th scope="col">Why it matched</th></tr></thead>
          <tbody>{dupCase.candidates.map(c => <tr key={c.customerCode}><td><strong>{c.customerCode}</strong></td><td>{c.name}</td><td>{c.reasons.map(r => reasonLabels[r]).join('; ')}</td></tr>)}</tbody></table></div> : <p>No matching customers were found.</p>}
        {dupCase.truncated && <p>Only the first 10 candidates are shown. Narrow the lead's details or escalate.</p>}
        {!(dupCase.review?.current && dupCase.review.decision !== 'ESCALATE') && <form onSubmit={e => { e.preventDefault(); void run(async () => {
          const input = { version: dupCase.lead.version, digest: dupCase.digest, decision: dupDecision, ...(dupDecision === 'LINK_EXISTING' ? { customerCode: dupCustomer } : {}), rationale: dupRationale.trim() };
          const r = await write(`duplicate:${dupCase.lead.id}`, input, k => window.erp.crmDuplicateDecide(dupCase.lead.id, input, k));
          if (r) { showCase(r); setMessage('Review recorded. No customer was created, linked or changed.'); await loadQueue(); }
        }); }}>
          <fieldset className="crm-fieldset"><legend>Decision</legend>
            {(Object.keys(decisionLabels) as CrmDuplicateDecision[]).map(d => <label key={d} className="crm-inline"><input type="radio" name="dup-decision" checked={dupDecision === d} disabled={d === 'LINK_EXISTING' && !dupCase.candidates.length} onChange={() => setDupDecision(d)}/> {decisionLabels[d]}</label>)}
            {dupDecision === 'LINK_EXISTING' && <div className="crm-field"><label htmlFor="dup-customer">Customer</label><select id="dup-customer" required value={dupCustomer} onChange={e => setDupCustomer(e.target.value)}>{dupCase.candidates.map(c => <option key={c.customerCode} value={c.customerCode}>{c.customerCode} — {c.name}</option>)}</select></div>}
            <div className="crm-field"><label htmlFor="dup-rationale">Rationale</label><input id="dup-rationale" required minLength={3} maxLength={500} value={dupRationale} onChange={e => setDupRationale(e.target.value)}/></div>
          </fieldset><button disabled={busy}>Record review</button></form>}
      </section>}
    </>;
  }

  function partyPicker() {
    return <fieldset className="crm-fieldset"><legend>Link to</legend>
      <label className="crm-inline"><input type="radio" name="party-kind" checked={partyKind === 'customer'} onChange={() => setPartyKind('customer')}/> Customer</label>
      <label className="crm-inline"><input type="radio" name="party-kind" checked={partyKind === 'supplier'} onChange={() => setPartyKind('supplier')}/> Supplier</label>
      {partyKind === 'customer' ? <div className="crm-field"><label htmlFor="party-customer">Customer code</label><input id="party-customer" required maxLength={32} value={customerCode} onChange={e => setCustomerCode(e.target.value)}/></div>
        : <div className="crm-grid"><div className="crm-field"><label htmlFor="party-supplier-search">Find supplier by code or name</label><input id="party-supplier-search" maxLength={100} value={supplierSearch} onChange={e => setSupplierSearch(e.target.value)}/>
          <button type="button" className="secondary" disabled={busy} onClick={() => void run(async () => { const r = data(await window.erp.listSuppliers({ search: supplierSearch.trim(), activeOnly: 'true', page: 1 })); if (r) { setSuppliers(r.items); setSupplierId(r.items[0]?.id || ''); } })}>Find suppliers</button></div>
          <div className="crm-field"><label htmlFor="party-supplier">Supplier</label><select id="party-supplier" required value={supplierId} onChange={e => setSupplierId(e.target.value)}><option value="">Choose a supplier</option>{suppliers.map(s => <option key={s.id} value={s.id}>{s.code} — {s.name}</option>)}</select></div></div>}
    </fieldset>;
  }
}
