export const authorityReviewMigration={version:22,sql:`
CREATE TABLE erp_request_authority_proposals (
 id UUID PRIMARY KEY,policy_version INTEGER NOT NULL CHECK(policy_version>0),payload JSONB NOT NULL,proposed_by UUID NOT NULL REFERENCES erp_users(id),proposed_at TIMESTAMPTZ NOT NULL DEFAULT now(),status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','APPROVED','REJECTED','CANCELLED')),decided_by UUID REFERENCES erp_users(id),decision_reason TEXT,decided_at TIMESTAMPTZ,
 CHECK ((status='PENDING' AND decided_by IS NULL AND decision_reason IS NULL AND decided_at IS NULL) OR (status<>'PENDING' AND decided_by IS NOT NULL AND decision_reason IS NOT NULL AND length(btrim(decision_reason))>=3 AND decided_at IS NOT NULL)),
 CHECK (status='PENDING' OR (status='CANCELLED' AND decided_by=proposed_by) OR (status IN ('APPROVED','REJECTED') AND decided_by<>proposed_by))
);
CREATE UNIQUE INDEX erp_one_pending_authority_change ON erp_request_authority_proposals((1)) WHERE status='PENDING';
CREATE FUNCTION erp_guard_authority_proposal() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Authority proposals are retained'; END IF;
 IF OLD.status<>'PENDING' OR NEW.id<>OLD.id OR NEW.policy_version<>OLD.policy_version OR NEW.payload<>OLD.payload OR NEW.proposed_by<>OLD.proposed_by OR NEW.proposed_at<>OLD.proposed_at OR NEW.status='PENDING' THEN RAISE EXCEPTION 'Authority proposal history is immutable'; END IF;
 RETURN NEW;
END; $$;
CREATE TRIGGER erp_authority_proposal_guard BEFORE UPDATE OR DELETE ON erp_request_authority_proposals FOR EACH ROW EXECUTE FUNCTION erp_guard_authority_proposal();
CREATE TRIGGER erp_authority_proposal_no_truncate BEFORE TRUNCATE ON erp_request_authority_proposals FOR EACH STATEMENT EXECUTE FUNCTION erp_reject_audit_change();
`};
