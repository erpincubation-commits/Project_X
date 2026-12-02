// CRM-06: append-only duplicate-review decisions. Additive; no customer, supplier or financial row is touched.
export const crmDuplicateReviewMigration={version:18,sql:`
CREATE TABLE erp_crm_duplicate_reviews (
  id UUID PRIMARY KEY, lead_id UUID NOT NULL REFERENCES erp_crm_leads(id), lead_version INTEGER NOT NULL CHECK(lead_version>0),
  decision TEXT NOT NULL CHECK(decision IN ('LINK_EXISTING','CREATE_NEW','ESCALATE')),
  customer_code VARCHAR(32) REFERENCES erp_customers(code), rationale VARCHAR(500) NOT NULL CHECK(length(btrim(rationale))>=3),
  digest CHAR(64) NOT NULL CHECK(digest ~ '^[a-f0-9]{64}$'), reviewer_id UUID NOT NULL REFERENCES erp_users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK((decision='LINK_EXISTING')=(customer_code IS NOT NULL))
);
CREATE INDEX erp_crm_duplicate_reviews_lead ON erp_crm_duplicate_reviews(lead_id,created_at DESC);
CREATE TRIGGER erp_crm_duplicate_reviews_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON erp_crm_duplicate_reviews FOR EACH STATEMENT EXECUTE FUNCTION erp_reject_audit_change();
`};
