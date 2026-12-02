// CRM-09: lead conversion. Additive: a Converted lead status with one durable customer association, and a review queue for new-customer requests.
// Existing customer codes, supplier IDs and financial references are untouched; a conversion never writes to the ledger, stock or invoices.
export const crmConversionMigration={version:21,sql:`
ALTER TABLE erp_crm_leads DROP CONSTRAINT erp_crm_leads_status_check;
ALTER TABLE erp_crm_leads ADD CONSTRAINT erp_crm_leads_status_check CHECK(status IN ('NEW','QUALIFIED','DISQUALIFIED','CONVERTED'));
ALTER TABLE erp_crm_leads ADD COLUMN customer_code VARCHAR(32) REFERENCES erp_customers(code);
ALTER TABLE erp_crm_leads ADD COLUMN converted_at TIMESTAMPTZ;
ALTER TABLE erp_crm_leads ADD COLUMN converted_by UUID REFERENCES erp_users(id);
ALTER TABLE erp_crm_leads ADD COLUMN conversion_mode TEXT CHECK(conversion_mode IN ('LINK_EXISTING','CREATE_NEW'));
ALTER TABLE erp_crm_leads ADD CONSTRAINT erp_crm_leads_conversion CHECK((status='CONVERTED')=(customer_code IS NOT NULL AND converted_at IS NOT NULL AND converted_by IS NOT NULL AND conversion_mode IS NOT NULL));
CREATE INDEX erp_crm_leads_customer ON erp_crm_leads(customer_code) WHERE customer_code IS NOT NULL;
CREATE TABLE erp_crm_conversion_requests (
  id UUID PRIMARY KEY, lead_id UUID NOT NULL REFERENCES erp_crm_leads(id), lead_version INTEGER NOT NULL CHECK(lead_version>0),
  customer_code VARCHAR(32) NOT NULL CHECK(customer_code ~ '^[A-Z0-9][A-Z0-9_-]{0,31}$'), customer_name VARCHAR(160) NOT NULL CHECK(length(btrim(customer_name))>0),
  rationale VARCHAR(500) NOT NULL CHECK(length(btrim(rationale))>=3),
  state TEXT NOT NULL DEFAULT 'PENDING' CHECK(state IN ('PENDING','APPROVED','REJECTED','SUPERSEDED')),
  requested_by UUID NOT NULL REFERENCES erp_users(id), requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_by UUID REFERENCES erp_users(id), decided_at TIMESTAMPTZ, decision_note VARCHAR(500) NOT NULL DEFAULT '',
  CHECK((state='PENDING')=(decided_at IS NULL) OR state='SUPERSEDED'),
  CHECK(state<>'REJECTED' OR length(btrim(decision_note))>=3)
);
CREATE UNIQUE INDEX erp_crm_conversion_pending ON erp_crm_conversion_requests(lead_id) WHERE state='PENDING';
CREATE INDEX erp_crm_conversion_requests_state ON erp_crm_conversion_requests(state,requested_at);
`};
