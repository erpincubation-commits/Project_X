import React, { useEffect, useRef, useState } from 'react';
import type { Result, CrmImportBatch, CrmImportKind, CrmImportPreview, CrmOwner, CrmPage, CrmSource } from '@erp/contracts';
import { crmImportColumns, crmImportMaxBytes, crmImportMaxRows, crmLeadSources } from '@erp/contracts';

type Helpers = {
  busy: boolean;
  run: (work: () => Promise<void>) => Promise<void>;
  data: <T>(result: Result<T>) => T | undefined;
  write: <T>(op: string, payload: unknown, send: (key: string) => Promise<Result<T>>) => Promise<T | undefined>;
  setError: (value: string) => void;
  setMessage: (value: string) => void;
};
const kindLabels: Record<CrmImportKind, string> = { LEAD: 'Leads, each with one new contact', CONTACT: 'Contacts for existing customers or suppliers' };
const stateLabels: Record<CrmImportBatch['state'], string> = { PREVIEWED: 'Awaiting commit', COMMITTED: 'Imported', DISCARDED: 'Discarded', EXPIRED: 'Expired' };
const sourceLabels: Record<CrmSource, string> = { REFERRAL: 'Referral', DIRECT_ENQUIRY: 'Direct enquiry', OTHER: 'Other' };

/** CRM-12. The file is read in memory only; it is cleared after commit, discard or leaving the section. */
export function CrmImport({ busy, run, data, write, setError, setMessage }: Helpers) {
  const [kind, setKind] = useState<CrmImportKind>('LEAD'), [fileText, setFileText] = useState(''), [owners, setOwners] = useState<CrmOwner[]>([]);
  const [ownerId, setOwnerId] = useState(''), [source, setSource] = useState<'' | CrmSource>('');
  const [preview, setPreview] = useState<CrmImportPreview | null>(null), [reviewed, setReviewed] = useState(false), [acknowledged, setAcknowledged] = useState(false);
  const [batches, setBatches] = useState<CrmPage<CrmImportBatch> | null>(null), [page, setPage] = useState(1);
  const input = useRef<HTMLInputElement>(null);

  async function load(target = page) { const r = data(await window.erp.crmImportList(target)); if (r) { setBatches(r); setPage(target); } }
  function resetPreview() { setPreview(null); setReviewed(false); setAcknowledged(false); }
  function clearFile() { setFileText(''); if (input.current) input.current.value = ''; resetPreview(); }
  useEffect(() => { void run(async () => { setOwners(data(await window.erp.crmImportOwners()) || []); await load(1); }); }, []);

  async function choose(file: File | undefined) {
    setFileText(''); resetPreview(); setError(''); setMessage('');
    if (!file) return;
    if (file.size > crmImportMaxBytes) { setError('The file is larger than 64 KiB. Split it into smaller files.'); return; }
    try { setFileText(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())); }
    catch { setError('The file is not UTF-8 text. Save it as CSV UTF-8 and choose it again.'); }
  }

  const columns = crmImportColumns[kind];
  return <>
    <section className="card"><h2>Preview a CSV file</h2>
      <p>Up to {crmImportMaxRows} rows and 64 KiB, UTF-8, comma separated, with a header row. Previewing creates no CRM records. Use synthetic data until the privacy decisions in CRM-01 are recorded.</p>
      <form onSubmit={e => { e.preventDefault(); void run(async () => {
        const payload = { kind, fileText, defaultOwnerId: kind === 'LEAD' && ownerId ? ownerId : null, defaultSource: kind === 'LEAD' && source ? source : null };
        resetPreview();
        const r = await write('import-preview', payload, k => window.erp.crmImportPreview(payload, k));
        if (r) { setPreview(r); await load(1); }
      }); }}>
        <div className="crm-grid">
          <div className="crm-field"><label htmlFor="import-kind">Import type</label><select id="import-kind" value={kind} onChange={e => { setKind(e.target.value as CrmImportKind); resetPreview(); }}>{(Object.keys(kindLabels) as CrmImportKind[]).map(k => <option key={k} value={k}>{kindLabels[k]}</option>)}</select></div>
          <div className="crm-field"><label htmlFor="import-file">CSV file</label><input id="import-file" ref={input} type="file" accept=".csv,text/csv" onChange={e => void choose(e.target.files?.[0])}/></div>
          {kind === 'LEAD' && <><div className="crm-field"><label htmlFor="import-owner">Default owner (for rows without ownerEmail)</label><select id="import-owner" value={ownerId} onChange={e => { setOwnerId(e.target.value); resetPreview(); }}><option value="">No default</option>{owners.map(o => <option key={o.id} value={o.id}>{o.email}</option>)}</select></div>
            <div className="crm-field"><label htmlFor="import-source">Default source (for rows without source)</label><select id="import-source" value={source} onChange={e => { setSource(e.target.value as '' | CrmSource); resetPreview(); }}><option value="">Not recorded</option>{crmLeadSources.map(s => <option key={s} value={s}>{sourceLabels[s]}</option>)}</select></div></>}
        </div>
        <p>Required columns: <code>{columns.required.join(', ')}</code>. Optional: <code>{columns.optional.join(', ')}</code>.{kind === 'CONTACT' && ' Each row needs exactly one of customerCode or supplierCode.'}</p>
        <button disabled={busy || !fileText}>Preview file</button>
      </form>
    </section>

    {preview && <section className="card register crm-detail" aria-labelledby="import-review"><h2 id="import-review">Review: {preview.count} rows, {preview.errors.length} errors, {preview.warnings.length} possible duplicates</h2>
      {preview.errors.length > 0 && <><p className="notice error" role="alert">Nothing can be imported until the file is corrected and previewed again.</p>
        <div className="table-scroll"><table><caption className="sr-only">Rows that must be corrected</caption><thead><tr><th scope="col">Row</th><th scope="col">Column</th><th scope="col">Problem</th></tr></thead>
          <tbody>{preview.errors.map((e, i) => <tr key={i}><td>{e.row || 'File'}</td><td>{e.field}</td><td>{e.message}</td></tr>)}</tbody></table></div></>}
      {preview.warnings.length > 0 && <><h3>Possible duplicates</h3><div className="table-scroll"><table><caption className="sr-only">Possible duplicates to review</caption><thead><tr><th scope="col">Row</th><th scope="col">Finding</th><th scope="col">Related customers</th></tr></thead>
        <tbody>{preview.warnings.map((w, i) => <tr key={i}><td>{w.row}</td><td>{w.message}</td><td>{w.customers.map(c => `${c.code} — ${c.name}`).join('; ') || '—'}</td></tr>)}</tbody></table></div></>}
      {preview.rows.length > 0 && <><h3>Rows as read</h3><div className="table-scroll"><table><caption className="sr-only">Rows read from the file</caption><thead><tr><th scope="col">Row</th>{preview.kind === 'LEAD' ? <><th scope="col">Lead</th><th scope="col">Owner</th><th scope="col">Next action</th></> : <th scope="col">Linked to</th>}<th scope="col">Contact</th><th scope="col">Email</th><th scope="col">Phone</th></tr></thead>
        <tbody>{preview.rows.map(r => <tr key={r.row}><td>{r.row}</td>{preview.kind === 'LEAD' ? <><td>{r.leadName}</td><td>{r.ownerEmail || '—'}</td><td>{r.nextAction}</td></> : <td>{r.party || '—'}</td>}<td>{r.contactName}</td><td>{r.email || '—'}</td><td>{r.phone || '—'}</td></tr>)}</tbody></table></div></>}
      {preview.id && preview.digest && <form onSubmit={e => { e.preventDefault(); void run(async () => {
        const payload = { digest: preview.digest!, reviewed: true as const, acknowledgeCandidates: acknowledged };
        const r = await write(`import-commit:${preview.id}`, payload, k => window.erp.crmImportCommit(preview.id!, payload, k));
        if (r) { clearFile(); setMessage(`Imported ${r.count} ${r.kind === 'LEAD' ? 'leads' : 'contacts'}. No customer was created or changed.`); await load(1); }
      }); }}>
        <p>This preview expires at {new Date(preview.expiresAt!).toLocaleString()}. All rows are saved together or none are.</p>
        <label className="crm-inline"><input type="checkbox" checked={reviewed} onChange={e => setReviewed(e.target.checked)}/> I reviewed these rows and want to create all of them</label>
        {preview.warnings.length > 0 && <label className="crm-inline"><input type="checkbox" checked={acknowledged} onChange={e => setAcknowledged(e.target.checked)}/> I reviewed the possible duplicates; create separate records</label>}
        <div><button disabled={busy || !reviewed || (preview.warnings.length > 0 && !acknowledged)}>Commit import</button>{' '}
          <button type="button" className="secondary" disabled={busy} onClick={() => void run(async () => {
            const r = await write(`import-discard:${preview.id}`, {}, k => window.erp.crmImportDiscard(preview.id!, k));
            if (r) { clearFile(); setMessage('Preview discarded. Its staged rows were removed.'); await load(1); }
          })}>Discard preview</button></div>
      </form>}
    </section>}

    <section className="card register crm-detail"><div className="table-heading"><div><h2>Your imports</h2><p>File contents are not listed or kept after commit, discard or expiry.</p></div><span>{batches ? `${batches.total} batches` : ''}</span></div>
      <div className="table-scroll"><table><caption className="sr-only">Your import batches</caption><thead><tr><th scope="col">Previewed</th><th scope="col">Type</th><th scope="col">Rows</th><th scope="col">State</th></tr></thead>
        <tbody>{batches?.items.map(b => <tr key={b.id}><td>{new Date(b.createdAt).toLocaleString()}</td><td>{b.kind === 'LEAD' ? 'Leads' : 'Contacts'}</td><td>{b.count}</td><td>{stateLabels[b.state]}</td></tr>)}</tbody></table></div>
      {batches?.items.length === 0 && <p className="empty">No imports yet.</p>}
      <div className="pagination"><button className="secondary" disabled={busy || page === 1} onClick={() => void run(() => load(page - 1))}>Previous</button><span>Page {page}</span><button className="secondary" disabled={busy || !batches || page * batches.pageSize >= batches.total} onClick={() => void run(() => load(page + 1))}>Next</button></div>
    </section>
  </>;
}
