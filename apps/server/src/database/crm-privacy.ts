import type { PoolClient } from 'pg';

// CRM-13 privacy effects, shared by the privacy-case action and the post-restore replay so both behave identically.
type Query = Pick<PoolClient, 'query'>;
export type CrmSubjectType = 'crm_contact' | 'crm_lead';
export type CrmPrivacyEffect = 'RESTRICT' | 'RELEASE_RESTRICTION' | 'MINIMISE';
export const crmSubjectTables: Record<CrmSubjectType, string> = { crm_contact: 'erp_crm_contacts', crm_lead: 'erp_crm_leads' };

async function historyRow(client: Query, kind: string, id: string, version: number, actorId: string, effect: CrmPrivacyEffect) {
  // The snapshot records the decision only, never the record's content.
  await client.query("INSERT INTO erp_record_history(entity_type,entity_id,version,action,actor_id,snapshot) VALUES($1,$2,$3,'privacy_action',$4,$5)", [kind, id, version, actorId, JSON.stringify({ effect })]);
}

/** Applies one effect inside the caller's transaction. The caller authorises it, checks holds and locks the subject row. */
export async function applyCrmPrivacy(client: Query, type: CrmSubjectType, id: string, effect: CrmPrivacyEffect, actorId: string) {
  await client.query("SELECT set_config('erp.privacy_action','on',true)");
  const restrict = effect !== 'RELEASE_RESTRICTION';
  // Pending previews may hold the subject's details; they are short-lived, so all of them are discarded.
  if (restrict) await client.query("UPDATE erp_crm_import_batches SET state='EXPIRED',staged='{}'::jsonb WHERE state='PREVIEWED'");
  if (type === 'crm_contact') {
    if (effect === 'MINIMISE') {
      await client.query('DELETE FROM erp_crm_addresses WHERE contact_id=$1', [id]);
      await client.query("UPDATE erp_crm_contacts SET display_name='Removed contact '||left(id::text,8),job_title='',email='',phone='',privacy_minimised_at=coalesce(privacy_minimised_at,now()) ,privacy_restricted=true,active=false,version=version+1,updated_by=$2,updated_at=now() WHERE id=$1", [id, actorId]);
    } else {
      // Releasing a restriction deliberately leaves the contact inactive until an authorised user reactivates it.
      await client.query('UPDATE erp_crm_contacts SET privacy_restricted=$2,active=false,version=version+1,updated_by=$3,updated_at=now() WHERE id=$1', [id, restrict, actorId]);
    }
  } else {
    if (effect === 'MINIMISE') {
      await client.query(`UPDATE erp_crm_leads SET display_name='Removed lead '||left(id::text,8),next_action='Removed',next_action_due=NULL,
        business_need=CASE WHEN business_need='' THEN '' ELSE 'Removed' END,status_reason=CASE WHEN status_reason IS NULL THEN NULL ELSE 'Removed' END,
        privacy_minimised_at=coalesce(privacy_minimised_at,now()),privacy_restricted=true,version=version+1,updated_by=$2,updated_at=now() WHERE id=$1`, [id, actorId]);
      const opportunities = (await client.query<{ id: string; version: number }>(`UPDATE erp_crm_opportunities SET description='Removed',outcome_note=CASE WHEN outcome_note='' THEN '' ELSE 'Removed' END,version=version+1,updated_by=$2,updated_at=now() WHERE lead_id=$1 RETURNING id,version`, [id, actorId])).rows;
      for (const row of opportunities) await historyRow(client, 'crm_opportunity', row.id, row.version, actorId, effect);
      const activities = (await client.query<{ id: string; version: number }>(`UPDATE erp_crm_activities SET subject='Removed',notes='',close_note=CASE WHEN close_note='' THEN '' ELSE 'Removed' END,version=version+1,updated_by=$2,updated_at=now()
        WHERE lead_id=$1 OR opportunity_id IN (SELECT id FROM erp_crm_opportunities WHERE lead_id=$1) RETURNING id,version`, [id, actorId])).rows;
      for (const row of activities) await historyRow(client, 'crm_activity', row.id, row.version, actorId, effect);
    } else {
      await client.query('UPDATE erp_crm_leads SET privacy_restricted=$2,version=version+1,updated_by=$3,updated_at=now() WHERE id=$1', [id, restrict, actorId]);
    }
    if (restrict) await client.query("UPDATE erp_crm_conversion_requests SET state='SUPERSEDED',decided_at=coalesce(decided_at,now()) WHERE lead_id=$1 AND state='PENDING'", [id]);
  }
  const version = (await client.query<{ version: number }>(`SELECT version FROM ${crmSubjectTables[type]} WHERE id=$1`, [id])).rows[0].version;
  await historyRow(client, type, id, version, actorId, effect);
  await client.query("SELECT set_config('erp.privacy_action','off',true)");
}

const LIMIT = 10001;
/** Operational extract for one verified subject. Other people's contact records are never included. */
export async function crmPrivacyExtract(client: Query, type: CrmSubjectType, id: string) {
  const rows = async (sql: string, values: unknown[] = [id]) => (await client.query(`${sql} LIMIT ${LIMIT}`, values)).rows;
  const leadIds = type === 'crm_lead' ? [id] : (await client.query<{ lead_id: string }>('SELECT lead_id FROM erp_crm_lead_contacts WHERE contact_id=$1', [id])).rows.map(r => r.lead_id);
  const record = type === 'crm_contact'
    ? (await client.query('SELECT id,display_name,job_title,email,phone,active,privacy_restricted,privacy_minimised_at,created_at,updated_at FROM erp_crm_contacts WHERE id=$1', [id])).rows[0]
    : (await client.query('SELECT id,number,display_name,source,status,status_reason,next_action,next_action_due::text,business_need,customer_code,privacy_restricted,privacy_minimised_at,created_at,updated_at FROM erp_crm_leads WHERE id=$1', [id])).rows[0];
  // Lead snapshots list the lead's contacts, who may be other people, so that list is removed.
  const history = await rows("SELECT version,action,occurred_at,snapshot - 'contacts' AS snapshot FROM erp_record_history WHERE entity_type=$1 AND entity_id=$2 ORDER BY id", [type, id]);
  const related: Record<string, unknown[]> = {
    addresses: type === 'crm_contact' ? await rows('SELECT label,line1,line2,city,region,postal_code,country_code FROM erp_crm_addresses WHERE contact_id=$1 ORDER BY position') : [],
    partyLinks: type === 'crm_contact' ? await rows('SELECT p.customer_code,s.code AS supplier_code,p.linked_at FROM erp_crm_contact_parties p LEFT JOIN erp_suppliers s ON s.id=p.supplier_id WHERE p.contact_id=$1 ORDER BY p.linked_at') : [],
    contactReferences: type === 'crm_lead' ? await rows('SELECT contact_id,added_at FROM erp_crm_lead_contacts WHERE lead_id=$1 ORDER BY added_at') : [],
    leads: type === 'crm_contact' ? await rows('SELECT id,number,display_name,status,business_need,next_action FROM erp_crm_leads WHERE id=ANY($1::uuid[]) ORDER BY number', [leadIds]) : [],
    opportunities: await rows('SELECT id,number,lead_id,description,stage,expected_close_date::text,outcome_reason,outcome_note FROM erp_crm_opportunities WHERE lead_id=ANY($1::uuid[]) ORDER BY number', [leadIds]),
    activities: await rows('SELECT id,number,type,subject,notes,state,due_date::text,close_note FROM erp_crm_activities WHERE lead_id=ANY($1::uuid[]) OR opportunity_id IN (SELECT id FROM erp_crm_opportunities WHERE lead_id=ANY($1::uuid[])) ORDER BY number', [leadIds]),
    handoffs: type === 'crm_lead'
      ? await rows("SELECT number,state,next_action,sent_at,ack_note,withdraw_reason,receiver_label,payload - 'contacts' AS payload FROM erp_crm_handoffs WHERE lead_id=$1 ORDER BY number")
      : await rows(`SELECT h.number,h.state,h.sent_at,h.receiver_label,x AS contact_in_payload FROM erp_crm_handoffs h CROSS JOIN LATERAL jsonb_array_elements(h.payload->'contacts') x WHERE x->>'id'=$1 ORDER BY h.number`),
    duplicateReviews: await rows('SELECT lead_id,decision,customer_code,rationale,created_at FROM erp_crm_duplicate_reviews WHERE lead_id=ANY($1::uuid[]) ORDER BY created_at', [leadIds]),
    conversionRequests: await rows('SELECT lead_id,customer_code,customer_name,rationale,state,decision_note,requested_at FROM erp_crm_conversion_requests WHERE lead_id=ANY($1::uuid[]) ORDER BY requested_at', [leadIds])
  };
  return { record, history, related, truncated: [history, ...Object.values(related)].some(list => list.length >= LIMIT) };
}

/** Candidate subjects for a verified request. A match is a suggestion only; the officer chooses one record. */
export async function crmPrivacyMatches(client: Query, term: string) {
  const text = term.trim().toLowerCase(), digits = /^[0-9+()\-. ]+$/.test(text) ? text.replace(/\D/g, '') : '';
  const found = (await client.query<{ subjectType: CrmSubjectType; subjectId: string; label: string; matchedOn: string; restricted: boolean }>(`
    SELECT 'crm_contact' AS "subjectType",c.id AS "subjectId",c.display_name || CASE WHEN c.email='' THEN '' ELSE ' <' || c.email || '>' END AS label,
      CASE WHEN c.email=$1 THEN 'Email' WHEN $2<>'' AND regexp_replace(c.phone,'\\D','','g')=$2 THEN 'Phone' ELSE 'Name' END AS "matchedOn",c.privacy_restricted AS restricted
    FROM erp_crm_contacts c WHERE c.email=$1 OR ($2<>'' AND regexp_replace(c.phone,'\\D','','g')=$2) OR strpos(lower(c.display_name),$1)>0
    UNION ALL
    SELECT 'crm_lead',l.id,l.number || ' · ' || l.display_name,'Lead name or number',l.privacy_restricted FROM erp_crm_leads l WHERE strpos(lower(l.display_name),$1)>0 OR lower(l.number)=$1
    ORDER BY 1,3,2 LIMIT 21`, [text, digits.length >= 7 ? digits : ''])).rows;
  return { items: found.slice(0, 20), truncated: found.length > 20 };
}
