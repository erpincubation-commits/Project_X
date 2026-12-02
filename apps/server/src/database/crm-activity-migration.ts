// CRM-08: follow-up activities linked to a lead or an opportunity. Additive; no ledger, stock, customer or provider integration.
export const crmActivityMigration={version:20,sql:`
ALTER TABLE erp_record_history DROP CONSTRAINT erp_record_history_entity_type_check;
ALTER TABLE erp_record_history ADD CONSTRAINT erp_record_history_entity_type_check CHECK(entity_type IN ('supplier','item','purchase_request','account','period','journal','warehouse','stock_movement','bank_reconciliation','books','tax','purchase_order','goods_receipt','supplier_invoice','customer_invoice','payment','collection','service_acceptance','crm_contact','crm_lead','crm_opportunity','crm_activity'));
CREATE SEQUENCE erp_crm_activity_numbers;
CREATE TABLE erp_crm_activities (
  id UUID PRIMARY KEY, number TEXT UNIQUE NOT NULL DEFAULT ('ACT-' || nextval('erp_crm_activity_numbers')::text),
  type TEXT NOT NULL CHECK(type IN ('TASK','CALL','MEETING','NOTE')),
  subject VARCHAR(160) NOT NULL CHECK(length(btrim(subject))>=3), notes VARCHAR(500) NOT NULL DEFAULT '',
  lead_id UUID REFERENCES erp_crm_leads(id), opportunity_id UUID REFERENCES erp_crm_opportunities(id),
  assignee_id UUID NOT NULL REFERENCES erp_users(id), due_date DATE NOT NULL,
  state TEXT NOT NULL DEFAULT 'OPEN' CHECK(state IN ('OPEN','COMPLETED','CANCELLED')),
  closed_at TIMESTAMPTZ, closed_by UUID REFERENCES erp_users(id), close_note VARCHAR(500) NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),
  created_by UUID NOT NULL REFERENCES erp_users(id), updated_by UUID NOT NULL REFERENCES erp_users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK((lead_id IS NULL)<>(opportunity_id IS NULL)),
  CHECK((state='OPEN' AND closed_at IS NULL AND closed_by IS NULL) OR (state<>'OPEN' AND closed_at IS NOT NULL AND closed_by IS NOT NULL)),
  CHECK(state<>'CANCELLED' OR length(btrim(close_note))>=3)
);
CREATE INDEX erp_crm_activities_assignee ON erp_crm_activities(assignee_id,state,due_date);
CREATE INDEX erp_crm_activities_lead ON erp_crm_activities(lead_id,state) WHERE lead_id IS NOT NULL;
CREATE INDEX erp_crm_activities_opportunity ON erp_crm_activities(opportunity_id,state) WHERE opportunity_id IS NOT NULL;
`};
