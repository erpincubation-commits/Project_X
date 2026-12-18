export const approverAbsenceMigration={version:23,sql:`
CREATE TABLE erp_approver_absences (
 id UUID PRIMARY KEY,approver_id UUID NOT NULL REFERENCES erp_users(id),starts_at TIMESTAMPTZ NOT NULL,ends_at TIMESTAMPTZ NOT NULL,status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','CANCELLED')),version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),created_at TIMESTAMPTZ NOT NULL DEFAULT now(),cancelled_at TIMESTAMPTZ,
 CHECK(ends_at>starts_at AND ends_at-starts_at<=interval '90 days'),CHECK((status='ACTIVE' AND cancelled_at IS NULL) OR (status='CANCELLED' AND cancelled_at IS NOT NULL))
);
CREATE INDEX erp_approver_absences_lookup ON erp_approver_absences(approver_id,starts_at,ends_at) WHERE status='ACTIVE';
CREATE FUNCTION erp_guard_approver_absence() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Approver absence history is retained'; END IF;
 IF OLD.status<>'ACTIVE' OR NEW.id<>OLD.id OR NEW.approver_id<>OLD.approver_id OR NEW.starts_at<>OLD.starts_at OR NEW.ends_at<>OLD.ends_at OR NEW.created_at<>OLD.created_at OR NEW.status<>'CANCELLED' OR NEW.version<>OLD.version+1 THEN RAISE EXCEPTION 'Approver absence history is immutable'; END IF;
 RETURN NEW;
END; $$;
CREATE TRIGGER erp_approver_absence_guard BEFORE UPDATE OR DELETE ON erp_approver_absences FOR EACH ROW EXECUTE FUNCTION erp_guard_approver_absence();
CREATE TRIGGER erp_approver_absence_no_truncate BEFORE TRUNCATE ON erp_approver_absences FOR EACH STATEMENT EXECUTE FUNCTION erp_reject_audit_change();
`};
