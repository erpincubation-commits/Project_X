import React, { useEffect, useRef, useState } from 'react';
import type { User, Result, CrmLead, CrmContact, CrmOwner, CrmHistoryEntry, CrmPage, CrmAddress, CrmSource, CrmLeadStatus, Supplier, CrmDuplicateCase, CrmDuplicateQueueItem, CrmDuplicateReason, CrmDuplicateDecision, CrmOpportunity, CrmOpportunityStage, CrmActivity, CrmActivityPage, CrmActivityType } from '@erp/contracts';
import { crmLeadSources, crmWinReasons, crmLossReasons, crmActivityTypes } from '@erp/contracts';
import { WorkspaceNavigation } from './workspace-navigation';
import './crm.css';

const sourceLabels: Record<CrmSource, string> = { REFERRAL: 'Referral', DIRECT_ENQUIRY: 'Direct enquiry', OTHER: 'Other' };
const statusLabels: Record<CrmLeadStatus, string> = { NEW: 'New', QUALIFIED: 'Qualified', DISQUALIFIED: 'Disqualified' };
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
  const [tab, setTab] = useState<'leads' | 'opportunities' | 'activities' | 'contacts' | 'duplicates'>(canLeads ? 'leads' : 'contacts'), canReview = can('crm.duplicates.review'), canOpportunities = can('crm.opportunities.read'), canOpportunityEdit = can('crm.opportunities.manage'), canActivities = can('crm.activities.read'), canActivityEdit = can('crm.activities.manage');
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

  async function loadLeads(target = leadPage) { const r = data(await window.erp.crmListLeads({ page: target, search: leadSearch.trim(), status: leadStatus, needsOwner: needsOwner ? 'true' : 'false' })); if (r) { setLeads(r); setLeadPage(target); } }
  async function loadPickable() { const r = data(await window.erp.crmListContacts({ page: 1, search: '', activeOnly: 'true' })); if (r) setPickable(r.items); }
  function showLead(value: CrmLead) {
    setLead(value); setReason(''); setIdentityConfirmed(false); setTransferOwner(''); setTransferReason('');
    setLeadEdit({ displayName: value.displayName, source: value.source || '', nextAction: value.nextAction, nextActionDue: value.nextActionDue || '', businessNeed: value.businessNeed });
  }
  async function openLead(id: string) { const r = data(await window.erp.crmGetLead(id)); if (r) { showLead(r); const h = data(await window.erp.crmLeadHistory(id)); setLeadHistory(h || []); } }
  async function afterLeadChange(value: CrmLead, notice: string) { showLead(value); setMessage(notice); setLeadHistory(data(await window.erp.crmLeadHistory(value.id)) || []); await loadLeads(); }

  async function loadOpps(target = oppPage) { const r = data(await window.erp.crmListOpportunities({ page: target, search: oppSearch.trim(), stage: oppStage })); if (r) { setOpps(r); setOppPage(target); } }
  async function findLeads() { const r = data(await window.erp.crmListLeads({ page: 1, search: leadFind.trim(), status: 'QUALIFIED', needsOwner: 'false' })); if (r) { setQualifiedLeads(r.items); setNewOpp(v => ({ ...v, leadId: r.items[0]?.id || '' })); } }
  function showOpp(value: CrmOpportunity) {
    setOpp(value); setOppEdit({ description: value.description, expectedCloseDate: value.expectedCloseDate, estimatedValue: value.estimatedValue || '' });
    setOutcome('WON'); setOutcomeReason('FIT_VALUE'); setOutcomeNote(''); setOppReopenReason(''); setOppTransferOwner(''); setOppTransferReason('');
  }
  async function openOpp(id: string) { const r = data(await window.erp.crmGetOpportunity(id)); if (r) { showOpp(r); setOppHistory(data(await window.erp.crmOpportunityHistory(id)) || []); } }
  async function afterOppChange(value: CrmOpportunity, notice: string) { showOpp(value); setMessage(notice); setOppHistory(data(await window.erp.crmOpportunityHistory(value.id)) || []); await loadOpps(); }
  async function loadActs(target = actPage, view = actView) { const r = data(await window.erp.crmListActivities({ page: target, view, mine: actMine ? 'true' : 'false', search: actSearch.trim() })); if (r) { setActs(r); setActPage(target); } }
  async function findLinks(kind = newAct.linkKind, find = newAct.find) {
    if (kind === 'lead') { const r = data(await window.erp.crmListLeads({ page: 1, search: find.trim(), status: 'ALL', needsOwner: 'false' })); if (r) setLinkOptions(r.items.filter(l => l.status !== 'DISQUALIFIED').map(l => ({ id: l.id, label: `${l.number} — ${l.displayName}` }))); }
    else { const r = data(await window.erp.crmListOpportunities({ page: 1, search: find.trim(), stage: 'OPEN' })); if (r) setLinkOptions(r.items.map(o => ({ id: o.id, label: `${o.number} — ${o.description}` }))); }
  }
  function showAct(value: CrmActivity) { setAct(value); setActEdit({ type: value.type, subject: value.subject, notes: value.notes, dueDate: value.dueDate }); setActCompleteNote(''); setActCancelReason(''); setActReassignTo(''); setActReassignReason(''); }
  async function openAct(id: string) { const r = data(await window.erp.crmGetActivity(id)); if (r) { showAct(r); setActHistory(data(await window.erp.crmActivityHistory(id)) || []); } }
  async function afterActChange(value: CrmActivity, notice: string) { showAct(value); setMessage(notice); setActHistory(data(await window.erp.crmActivityHistory(value.id)) || []); await loadActs(); }
  async function loadQueue(target = dupPage) { const r = data(await window.erp.crmDuplicateQueue(target)); if (r) { setDupQueue(r); setDupPage(target); } }
  function showCase(value: CrmDuplicateCase) { setDupCase(value); setDupDecision('CREATE_NEW'); setDupCustomer(value.candidates[0]?.customerCode || ''); setDupRationale(''); }
  async function openCase(id: string) { const r = data(await window.erp.crmDuplicateCase(id)); if (r) showCase(r); }
  async function loadContacts(target = contactPage) { const r = data(await window.erp.crmListContacts({ page: target, search: contactSearch.trim(), activeOnly: activeOnly ? 'true' : 'false' })); if (r) { setContacts(r); setContactPage(target); } }
  function showContact(value: CrmContact) { setContact(value); setContactEdit({ displayName: value.displayName, jobTitle: value.jobTitle, email: value.email, phone: value.phone, active: value.active, addresses: value.addresses.map(a => ({ ...a })) }); }
  async function openContact(id: string) { const r = data(await window.erp.crmGetContact(id)); if (r) { showContact(r); setContactHistory(data(await window.erp.crmContactHistory(id)) || []); } }
  async function afterContactChange(value: CrmContact, notice: string) { showContact(value); setMessage(notice); setContactHistory(data(await window.erp.crmContactHistory(value.id)) || []); await loadContacts(); }

  useEffect(() => {
    setLead(null); setContact(null); setDupCase(null); setOpp(null); setAct(null);
    if (tab === 'activities') void run(async () => { await loadActs(1); if (canActivityEdit) { await findLinks(); if (can('crm.leads.assign')) setOwners(data(await window.erp.crmOwners()) || []); } });
    else if (tab === 'opportunities') void run(async () => { await loadOpps(1); if (canOpportunityEdit) { await findLeads(); if (can('crm.leads.assign')) setOwners(data(await window.erp.crmOwners()) || []); } });
    else if (tab === 'duplicates') void run(() => loadQueue(1));
    else if (tab === 'leads') void run(async () => { await loadLeads(1); if (canManage) { setOwners(data(await window.erp.crmOwners()) || []); await loadPickable(); } });
    else void run(() => loadContacts(1));
  }, [tab]);

  const party = () => partyKind === 'customer' ? { customerCode: customerCode.trim() } : { supplierId };
  const leadEditable = !!lead && lead.status !== 'DISQUALIFIED' && canManage;
  const contactPicker = (id: string, value: string, set: (value: string) => void, exclude: string[] = []) =>
    <div className="crm-field"><label htmlFor={id}>Existing contact</label><select id={id} required value={value} onChange={e => set(e.target.value)}><option value="">Choose a contact</option>
      {pickable.filter(c => !exclude.includes(c.id)).map(c => <option key={c.id} value={c.id}>{c.displayName}{c.jobTitle ? ` — ${c.jobTitle}` : ''}</option>)}</select></div>;

  return <div className="procurement books crm-workspace">
    <WorkspaceNavigation label="CRM sections" items={[...(canLeads ? ['Leads'] : []), ...(canOpportunities ? ['Opportunities'] : []), ...(canActivities ? ['Activities'] : []), 'Contacts', ...(canReview ? ['Duplicate review'] : [])]} current={tab === 'leads' ? 'Leads' : tab === 'opportunities' ? 'Opportunities' : tab === 'activities' ? 'Activities' : tab === 'duplicates' ? 'Duplicate review' : 'Contacts'} disabled={() => busy} onSelect={value => setTab(value === 'Leads' ? 'leads' : value === 'Opportunities' ? 'opportunities' : value === 'Activities' ? 'activities' : value === 'Duplicate review' ? 'duplicates' : 'contacts')}/>
    <header className="operations-heading"><div><span className="operations-kicker">CRM</span><h2>{tab === 'leads' ? 'Leads' : tab === 'opportunities' ? 'Opportunities' : tab === 'activities' ? 'Activities' : tab === 'duplicates' ? 'Duplicate review' : 'Contacts'}</h2>
      <p>{tab === 'leads' ? 'Record and qualify potential customers. Qualifying a lead does not create a customer, opportunity, invoice or journal.' : tab === 'opportunities' ? 'Track potential sales through Open, Won and Lost. Values are INR estimates for forecasting; a Won opportunity is not an order, invoice or revenue.' : tab === 'activities' ? 'Plan and complete follow-ups on leads and opportunities. Activities are internal records: nothing is emailed, sent or added to a calendar. Do not enter passwords or sensitive personal details in notes.' : tab === 'duplicates' ? 'Check whether a lead may already be an existing customer. Matches are suggestions; nothing is merged, renamed or created here.' : 'Maintain contact details for leads, customers and suppliers. Use synthetic data until the privacy decisions in CRM-01 are recorded.'}</p></div></header>
    {error && <div className="notice error" role="alert">{error}</div>}{message && <div className="notice success" role="status">{message}</div>}

    {tab === 'activities' ? activitiesView() : tab === 'opportunities' ? opportunitiesView() : tab === 'duplicates' ? duplicatesView() : tab === 'leads' ? <>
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
        <p className="crm-status">Status: <strong>{statusLabels[lead.status]}</strong>{lead.statusReason && ` — ${lead.statusReason}`} · Owner {lead.ownerEmail}{!lead.ownerEligible && ' (no longer an active sales user)'} · Version {lead.version}</p>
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

        {canManage && <div className="crm-actions">
          {lead.status === 'NEW' && <form onSubmit={e => { e.preventDefault(); void run(async () => { const input = { version: lead.version, identityConfirmed: true as const }; const r = await write(`qualify:${lead.id}`, input, k => window.erp.crmQualifyLead(lead.id, input, k)); if (r) await afterLeadChange(r, 'Lead qualified. No customer or opportunity was created.'); }); }}>
            <h3>Qualify</h3><p>Requires a recorded business need and next action.</p>
            <label className="crm-inline"><input type="checkbox" required checked={identityConfirmed} onChange={e => setIdentityConfirmed(e.target.checked)}/> I have confirmed who this prospect is and that the business need is understood</label>
            <button disabled={busy || !identityConfirmed}>Qualify lead</button></form>}
          {lead.status !== 'DISQUALIFIED' ? <form onSubmit={e => { e.preventDefault(); void run(async () => { const input = { version: lead.version, reason: reason.trim() }; const r = await write(`disqualify:${lead.id}`, input, k => window.erp.crmDisqualifyLead(lead.id, input, k)); if (r) await afterLeadChange(r, 'Lead disqualified.'); }); }}>
            <h3>Disqualify</h3><label htmlFor="lead-reason">Reason</label><input id="lead-reason" required minLength={3} maxLength={500} value={reason} onChange={e => setReason(e.target.value)}/><button className="secondary" disabled={busy}>Disqualify lead</button></form>
            : can('crm.leads.reopen') ? <form onSubmit={e => { e.preventDefault(); void run(async () => { const input = { version: lead.version, reason: reason.trim() }; const r = await write(`reopen:${lead.id}`, input, k => window.erp.crmReopenLead(lead.id, input, k)); if (r) await afterLeadChange(r, 'Lead reopened as New. It must be qualified again.'); }); }}>
              <h3>Reopen</h3><label htmlFor="lead-reopen-reason">Reason for reopening</label><input id="lead-reopen-reason" required minLength={3} maxLength={500} value={reason} onChange={e => setReason(e.target.value)}/><button className="secondary" disabled={busy}>Reopen lead</button></form>
            : <p>A sales manager can reopen this lead.</p>}
        </div>}

        {can('crm.leads.assign') && <div className="crm-actions"><form onSubmit={e => { e.preventDefault(); void run(async () => {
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
        {can('crm.contacts.manage') && <form onSubmit={e => { e.preventDefault(); void run(async () => {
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
        {contact.parties && <><h3>Customer and supplier links</h3>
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
