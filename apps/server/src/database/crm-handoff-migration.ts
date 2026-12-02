// CRM-10: manual Sales handoff records. Additive. A handoff is a CRM record with a frozen information snapshot for a later Sales workflow;
// it is not an order, invoice, cash receipt or revenue, and it never writes to the ledger, stock or customer master.
export const crmHandoffMigration={version:22,sql:`
ALTER TABLE erp_record_history DROP CONSTRAINT erp_record_history_entity_type_check;
ALTER TABLE erp_record_history ADD CONSTRAINT erp_record_history_entity_type_check CHECK(entity_type IN ('supplier','item','purchase_request','account','period','journal','warehouse','stock_movement','bank_reconciliation','books','tax','purchase_order','goods_receipt','supplier_invoice','customer_invoice','payment','collection','service_acceptance','crm_contact','crm_lead','crm_opportunity','crm_activity','crm_handoff'));
CREATE SEQUENCE erp_crm_handoff_numbers;
CREATE TABLE erp_crm_handoffs (
  id UUID PRIMARY KEY, number TEXT UNIQUE NOT NULL DEFAULT ('HND-' || nextval('erp_crm_handoff_numbers')::text),
  opportunity_id UUID NOT NULL REFERENCES erp_crm_opportunities(id), opportunity_version INTEGER NOT NULL CHECK(opportunity_version>0),
  lead_id UUID REFERENCES erp_crm_leads(id), customer_code VARCHAR(32) NOT NULL REFERENCES erp_customers(code),
  next_action VARCHAR(300) NOT NULL CHECK(length(btrim(next_action))>=3), payload JSONB NOT NULL,
  receiver_label TEXT NOT NULL DEFAULT 'Sales (manual handoff)',
  state TEXT NOT NULL DEFAULT 'PENDING' CHECK(state IN ('PENDING','ACKNOWLEDGED','WITHDRAWN')),
  sent_by UUID NOT NULL REFERENCES erp_users(id), sent_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  acknowledged_by UUID REFERENCES erp_users(id), acknowledged_at TIMESTAMPTZ, ack_note VARCHAR(500) NOT NULL DEFAULT '',
  withdrawn_by UUID REFERENCES erp_users(id), withdrawn_at TIMESTAMPTZ, withdraw_reason VARCHAR(500) NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK((state='ACKNOWLEDGED')=(acknowledged_by IS NOT NULL AND acknowledged_at IS NOT NULL)),
  CHECK((state='WITHDRAWN')=(withdrawn_by IS NOT NULL AND withdrawn_at IS NOT NULL)),
  CHECK(state<>'WITHDRAWN' OR length(btrim(withdraw_reason))>=3),
  CHECK(acknowledged_by IS NULL OR acknowledged_by<>sent_by)
);
CREATE UNIQUE INDEX erp_crm_handoff_active ON erp_crm_handoffs(opportunity_id) WHERE state IN ('PENDING','ACKNOWLEDGED');
CREATE INDEX erp_crm_handoffs_state ON erp_crm_handoffs(state,sent_at DESC);
CREATE INDEX erp_crm_handoffs_sender ON erp_crm_handoffs(sent_by,state);
`};
