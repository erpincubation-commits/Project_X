// CRM-13: privacy cases for CRM contacts and leads, with restrictions enforced in the database so that no ordinary
// write path (edit, conversion, import, transfer, handoff) can bypass them. Additive; no retention period or purge is introduced.
// Only the privacy action and the restore replay set erp.privacy_action for their own transaction.
export const crmPrivacyMigration={version:25,sql:`
ALTER TABLE erp_privacy_cases DROP CONSTRAINT erp_privacy_cases_subject_type_check;
ALTER TABLE erp_privacy_cases ADD CONSTRAINT erp_privacy_cases_subject_type_check CHECK(subject_type IN ('user','supplier','customer','crm_contact','crm_lead'));
ALTER TABLE erp_crm_contacts ADD COLUMN privacy_restricted BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE erp_crm_contacts ADD COLUMN privacy_minimised_at TIMESTAMPTZ;
ALTER TABLE erp_crm_contacts ADD CONSTRAINT erp_crm_contact_restriction CHECK((NOT privacy_restricted OR NOT active) AND (privacy_minimised_at IS NULL OR privacy_restricted));
ALTER TABLE erp_crm_leads ADD COLUMN privacy_restricted BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE erp_crm_leads ADD COLUMN privacy_minimised_at TIMESTAMPTZ;
ALTER TABLE erp_crm_leads ADD CONSTRAINT erp_crm_lead_restriction CHECK(privacy_minimised_at IS NULL OR privacy_restricted);

CREATE FUNCTION erp_crm_check_lead(subject UUID) RETURNS void LANGUAGE plpgsql AS $$
DECLARE restricted BOOLEAN;
BEGIN
  SELECT privacy_restricted INTO restricted FROM erp_crm_leads WHERE id=subject FOR SHARE;
  IF restricted THEN RAISE EXCEPTION 'CRM privacy restriction' USING ERRCODE='ERP01'; END IF;
END $$;
CREATE FUNCTION erp_crm_check_contact(subject UUID) RETURNS void LANGUAGE plpgsql AS $$
DECLARE restricted BOOLEAN;
BEGIN
  SELECT privacy_restricted INTO restricted FROM erp_crm_contacts WHERE id=subject FOR SHARE;
  IF restricted THEN RAISE EXCEPTION 'CRM privacy restriction' USING ERRCODE='ERP01'; END IF;
END $$;
CREATE FUNCTION erp_crm_privacy_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE item JSONB; linked UUID;
BEGIN
  IF current_setting('erp.privacy_action',true)='on' THEN
    IF TG_OP='DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP='DELETE' THEN item:=to_jsonb(OLD); ELSE item:=to_jsonb(NEW); END IF;
  IF TG_TABLE_NAME='erp_crm_contacts' THEN
    IF OLD.privacy_restricted THEN RAISE EXCEPTION 'CRM privacy restriction' USING ERRCODE='ERP01'; END IF;
  ELSIF TG_TABLE_NAME='erp_crm_leads' THEN
    IF OLD.privacy_restricted THEN RAISE EXCEPTION 'CRM privacy restriction' USING ERRCODE='ERP01'; END IF;
    IF NEW.status='CONVERTED' AND OLD.status<>'CONVERTED' THEN
      PERFORM erp_crm_check_contact(contact_id) FROM erp_crm_lead_contacts WHERE lead_id=NEW.id ORDER BY contact_id;
    END IF;
  ELSIF TG_TABLE_NAME IN ('erp_crm_addresses','erp_crm_contact_parties') THEN
    PERFORM erp_crm_check_contact((item->>'contact_id')::uuid);
  ELSIF TG_TABLE_NAME='erp_crm_lead_contacts' THEN
    PERFORM erp_crm_check_lead((item->>'lead_id')::uuid);
    PERFORM erp_crm_check_contact((item->>'contact_id')::uuid);
  ELSIF TG_TABLE_NAME='erp_crm_activities' THEN
    -- Cancelling open work only reduces processing, so it stays possible.
    IF TG_OP='UPDATE' AND item->>'state'='CANCELLED' AND to_jsonb(OLD)->>'state'='OPEN' THEN RETURN NEW; END IF;
    linked:=(item->>'lead_id')::uuid;
    IF linked IS NULL THEN SELECT lead_id INTO linked FROM erp_crm_opportunities WHERE id=(item->>'opportunity_id')::uuid; END IF;
    PERFORM erp_crm_check_lead(linked);
  ELSIF TG_TABLE_NAME='erp_crm_handoffs' THEN
    IF TG_OP='UPDATE' AND item->>'state'='WITHDRAWN' THEN RETURN NEW; END IF;
    PERFORM erp_crm_check_lead((item->>'lead_id')::uuid);
  ELSIF TG_TABLE_NAME='erp_crm_conversion_requests' THEN
    IF TG_OP='UPDATE' AND item->>'state' IN ('REJECTED','SUPERSEDED') THEN RETURN NEW; END IF;
    PERFORM erp_crm_check_lead((item->>'lead_id')::uuid);
  ELSE
    PERFORM erp_crm_check_lead((item->>'lead_id')::uuid);
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER erp_crm_privacy BEFORE UPDATE OR DELETE ON erp_crm_contacts FOR EACH ROW EXECUTE FUNCTION erp_crm_privacy_guard();
CREATE TRIGGER erp_crm_privacy BEFORE UPDATE ON erp_crm_leads FOR EACH ROW EXECUTE FUNCTION erp_crm_privacy_guard();
CREATE TRIGGER erp_crm_privacy BEFORE INSERT OR UPDATE OR DELETE ON erp_crm_addresses FOR EACH ROW EXECUTE FUNCTION erp_crm_privacy_guard();
CREATE TRIGGER erp_crm_privacy BEFORE INSERT OR UPDATE OR DELETE ON erp_crm_contact_parties FOR EACH ROW EXECUTE FUNCTION erp_crm_privacy_guard();
CREATE TRIGGER erp_crm_privacy BEFORE INSERT OR UPDATE OR DELETE ON erp_crm_lead_contacts FOR EACH ROW EXECUTE FUNCTION erp_crm_privacy_guard();
CREATE TRIGGER erp_crm_privacy BEFORE INSERT OR UPDATE ON erp_crm_opportunities FOR EACH ROW EXECUTE FUNCTION erp_crm_privacy_guard();
CREATE TRIGGER erp_crm_privacy BEFORE INSERT OR UPDATE ON erp_crm_activities FOR EACH ROW EXECUTE FUNCTION erp_crm_privacy_guard();
CREATE TRIGGER erp_crm_privacy BEFORE INSERT OR UPDATE ON erp_crm_handoffs FOR EACH ROW EXECUTE FUNCTION erp_crm_privacy_guard();
CREATE TRIGGER erp_crm_privacy BEFORE INSERT OR UPDATE ON erp_crm_conversion_requests FOR EACH ROW EXECUTE FUNCTION erp_crm_privacy_guard();
CREATE TRIGGER erp_crm_privacy BEFORE INSERT ON erp_crm_duplicate_reviews FOR EACH ROW EXECUTE FUNCTION erp_crm_privacy_guard();
`};
