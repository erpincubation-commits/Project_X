// CRM increment 1 (CRM-02/03/04): new CRM roles, contacts/addresses, party links and leads.
// Additive only: existing customer codes, supplier IDs, financial references and role assignments are unchanged.
export const crmFoundationMigration={version:17,sql:`
ALTER TABLE erp_users DROP CONSTRAINT erp_users_role_check;
ALTER TABLE erp_users ADD CONSTRAINT erp_users_role_check CHECK (role IN ('admin','reader','identity_admin','auditor','requester','business_approver','purchasing','accountant','inventory_manager','sales_representative','sales_manager','customer_data_steward'));
ALTER TABLE erp_record_history DROP CONSTRAINT erp_record_history_entity_type_check;
ALTER TABLE erp_record_history ADD CONSTRAINT erp_record_history_entity_type_check CHECK(entity_type IN ('supplier','item','purchase_request','account','period','journal','warehouse','stock_movement','bank_reconciliation','books','tax','purchase_order','goods_receipt','supplier_invoice','customer_invoice','payment','collection','service_acceptance','crm_contact','crm_lead'));
CREATE TABLE erp_crm_contacts (
  id UUID PRIMARY KEY, display_name VARCHAR(160) NOT NULL CHECK(length(btrim(display_name))>0),
  job_title VARCHAR(120) NOT NULL DEFAULT '', email VARCHAR(254) NOT NULL DEFAULT '', phone VARCHAR(40) NOT NULL DEFAULT '',
  active BOOLEAN NOT NULL DEFAULT true, version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),
  created_by UUID NOT NULL REFERENCES erp_users(id), updated_by UUID NOT NULL REFERENCES erp_users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE erp_crm_addresses (
  contact_id UUID NOT NULL REFERENCES erp_crm_contacts(id), position SMALLINT NOT NULL CHECK(position BETWEEN 1 AND 5),
  label VARCHAR(40) NOT NULL DEFAULT '', line1 VARCHAR(160) NOT NULL CHECK(length(btrim(line1))>0), line2 VARCHAR(160) NOT NULL DEFAULT '',
  city VARCHAR(100) NOT NULL CHECK(length(btrim(city))>0), region VARCHAR(100) NOT NULL DEFAULT '', postal_code VARCHAR(20) NOT NULL DEFAULT '',
  country_code CHAR(2) NOT NULL CHECK(country_code ~ '^[A-Z]{2}$'), PRIMARY KEY(contact_id,position)
);
CREATE TABLE erp_crm_contact_parties (
  id UUID PRIMARY KEY, contact_id UUID NOT NULL REFERENCES erp_crm_contacts(id),
  customer_code VARCHAR(32) REFERENCES erp_customers(code), supplier_id UUID REFERENCES erp_suppliers(id),
  linked_by UUID NOT NULL REFERENCES erp_users(id), linked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK((customer_code IS NULL)<>(supplier_id IS NULL))
);
CREATE UNIQUE INDEX erp_crm_contact_customer ON erp_crm_contact_parties(contact_id,customer_code) WHERE customer_code IS NOT NULL;
CREATE UNIQUE INDEX erp_crm_contact_supplier ON erp_crm_contact_parties(contact_id,supplier_id) WHERE supplier_id IS NOT NULL;
CREATE SEQUENCE erp_crm_lead_numbers;
CREATE TABLE erp_crm_leads (
  id UUID PRIMARY KEY, number TEXT UNIQUE NOT NULL DEFAULT ('LEAD-' || nextval('erp_crm_lead_numbers')::text),
  display_name VARCHAR(160) NOT NULL CHECK(length(btrim(display_name))>0),
  source TEXT CHECK(source IN ('REFERRAL','DIRECT_ENQUIRY','OTHER')),
  owner_id UUID NOT NULL REFERENCES erp_users(id),
  next_action VARCHAR(300) NOT NULL CHECK(length(btrim(next_action))>=3), next_action_due DATE,
  business_need VARCHAR(1000) NOT NULL DEFAULT '', identity_confirmed BOOLEAN NOT NULL DEFAULT false,
  status TEXT NOT NULL DEFAULT 'NEW' CHECK(status IN ('NEW','QUALIFIED','DISQUALIFIED')),
  status_reason VARCHAR(500), qualified_at TIMESTAMPTZ,
  version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),
  created_by UUID NOT NULL REFERENCES erp_users(id), updated_by UUID NOT NULL REFERENCES erp_users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK(status<>'QUALIFIED' OR (identity_confirmed AND length(btrim(business_need))>=3 AND qualified_at IS NOT NULL)),
  CHECK(status<>'DISQUALIFIED' OR length(btrim(coalesce(status_reason,'')))>=3)
);
CREATE INDEX erp_crm_leads_owner ON erp_crm_leads(owner_id,status,created_at DESC);
CREATE INDEX erp_crm_leads_status ON erp_crm_leads(status,created_at DESC);
CREATE TABLE erp_crm_lead_contacts (
  lead_id UUID NOT NULL REFERENCES erp_crm_leads(id), contact_id UUID NOT NULL REFERENCES erp_crm_contacts(id),
  added_by UUID NOT NULL REFERENCES erp_users(id), added_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY(lead_id,contact_id)
);
CREATE INDEX erp_crm_lead_contacts_contact ON erp_crm_lead_contacts(contact_id);
`};
