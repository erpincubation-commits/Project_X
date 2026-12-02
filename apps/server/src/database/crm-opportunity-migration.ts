// CRM-07: opportunities. Additive; estimated values are INR forecasts, never revenue, and nothing here touches the ledger or stock.
export const crmOpportunityMigration={version:19,sql:`
ALTER TABLE erp_record_history DROP CONSTRAINT erp_record_history_entity_type_check;
ALTER TABLE erp_record_history ADD CONSTRAINT erp_record_history_entity_type_check CHECK(entity_type IN ('supplier','item','purchase_request','account','period','journal','warehouse','stock_movement','bank_reconciliation','books','tax','purchase_order','goods_receipt','supplier_invoice','customer_invoice','payment','collection','service_acceptance','crm_contact','crm_lead','crm_opportunity'));
CREATE SEQUENCE erp_crm_opportunity_numbers;
CREATE TABLE erp_crm_opportunities (
  id UUID PRIMARY KEY, number TEXT UNIQUE NOT NULL DEFAULT ('OPP-' || nextval('erp_crm_opportunity_numbers')::text),
  description VARCHAR(300) NOT NULL CHECK(length(btrim(description))>=3),
  lead_id UUID REFERENCES erp_crm_leads(id), customer_code VARCHAR(32) REFERENCES erp_customers(code),
  owner_id UUID NOT NULL REFERENCES erp_users(id),
  expected_close_date DATE NOT NULL,
  estimated_value NUMERIC(14,2) CHECK(estimated_value IS NULL OR estimated_value>=0), currency CHAR(3) NOT NULL DEFAULT 'INR' CHECK(currency='INR'),
  stage TEXT NOT NULL DEFAULT 'OPEN' CHECK(stage IN ('OPEN','WON','LOST')),
  outcome_reason TEXT, outcome_note VARCHAR(500) NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),
  created_by UUID NOT NULL REFERENCES erp_users(id), updated_by UUID NOT NULL REFERENCES erp_users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK((lead_id IS NULL)<>(customer_code IS NULL)),
  CHECK((stage='OPEN' AND outcome_reason IS NULL AND outcome_note='')
     OR (stage='WON' AND outcome_reason IN ('FIT_VALUE','EXISTING_RELATIONSHIP','OTHER'))
     OR (stage='LOST' AND outcome_reason IN ('PRICE','NO_FIT','TIMING','COMPETITOR','OTHER'))),
  CHECK(outcome_reason IS DISTINCT FROM 'OTHER' OR length(btrim(outcome_note))>=3)
);
CREATE INDEX erp_crm_opportunities_owner ON erp_crm_opportunities(owner_id,stage,created_at DESC);
CREATE INDEX erp_crm_opportunities_lead ON erp_crm_opportunities(lead_id,stage) WHERE lead_id IS NOT NULL;
CREATE INDEX erp_crm_opportunities_customer ON erp_crm_opportunities(customer_code) WHERE customer_code IS NOT NULL;
`};
