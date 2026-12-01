import React, { useEffect, useRef, useState } from 'react';
import type { User, Result, CrmLead, CrmContact, CrmOwner, CrmHistoryEntry, CrmPage, CrmAddress, CrmSource, CrmLeadStatus, Supplier } from '@erp/contracts';
import { crmLeadSources } from '@erp/contracts';
import { WorkspaceNavigation } from './workspace-navigation';
import './crm.css';

const sourceLabels: Record<CrmSource, string> = { REFERRAL: 'Referral', DIRECT_ENQUIRY: 'Direct enquiry', OTHER: 'Other' };
const statusLabels: Record<CrmLeadStatus, string> = { NEW: 'New', QUALIFIED: 'Qualified', DISQUALIFIED: 'Disqualified' };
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
  const [tab, setTab] = useState<'leads' | 'contacts'>(canLeads ? 'leads' : 'contacts');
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

  async function loadContacts(target = contactPage) { const r = data(await window.erp.crmListContacts({ page: target, search: contactSearch.trim(), activeOnly: activeOnly ? 'true' : 'false' })); if (r) { setContacts(r); setContactPage(target); } }
  function showContact(value: CrmContact) { setContact(value); setContactEdit({ displayName: value.displayName, jobTitle: value.jobTitle, email: value.email, phone: value.phone, active: value.active, addresses: value.addresses.map(a => ({ ...a })) }); }
  async function openContact(id: string) { const r = data(await window.erp.crmGetContact(id)); if (r) { showContact(r); setContactHistory(data(await window.erp.crmContactHistory(id)) || []); } }
  async function afterContactChange(value: CrmContact, notice: string) { showContact(value); setMessage(notice); setContactHistory(data(await window.erp.crmContactHistory(value.id)) || []); await loadContacts(); }

  useEffect(() => {
    setLead(null); setContact(null);
    if (tab === 'leads') void run(async () => { await loadLeads(1); if (canManage) { setOwners(data(await window.erp.crmOwners()) || []); await loadPickable(); } });
    else void run(() => loadContacts(1));
  }, [tab]);

  const party = () => partyKind === 'customer' ? { customerCode: customerCode.trim() } : { supplierId };
  const leadEditable = !!lead && lead.status !== 'DISQUALIFIED' && canManage;
  const contactPicker = (id: string, value: string, set: (value: string) => void, exclude: string[] = []) =>
    <div className="crm-field"><label htmlFor={id}>Existing contact</label><select id={id} required value={value} onChange={e => set(e.target.value)}><option value="">Choose a contact</option>
      {pickable.filter(c => !exclude.includes(c.id)).map(c => <option key={c.id} value={c.id}>{c.displayName}{c.jobTitle ? ` — ${c.jobTitle}` : ''}</option>)}</select></div>;

  return <div className="procurement books crm-workspace">
    <WorkspaceNavigation label="CRM sections" items={[...(canLeads ? ['Leads'] : []), 'Contacts']} current={tab === 'leads' ? 'Leads' : 'Contacts'} disabled={() => busy} onSelect={value => setTab(value === 'Leads' ? 'leads' : 'contacts')}/>
    <header className="operations-heading"><div><span className="operations-kicker">CRM</span><h2>{tab === 'leads' ? 'Leads' : 'Contacts'}</h2>
      <p>{tab === 'leads' ? 'Record and qualify potential customers. Qualifying a lead does not create a customer, opportunity, invoice or journal.' : 'Maintain contact details for leads, customers and suppliers. Use synthetic data until the privacy decisions in CRM-01 are recorded.'}</p></div></header>
    {error && <div className="notice error" role="alert">{error}</div>}{message && <div className="notice success" role="status">{message}</div>}

    {tab === 'leads' ? <>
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
