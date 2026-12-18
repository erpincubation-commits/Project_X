export const damageClaimsMigration={version:18,sql:`
ALTER TABLE erp_record_history DROP CONSTRAINT erp_record_history_entity_type_check;
ALTER TABLE erp_record_history ADD CONSTRAINT erp_record_history_entity_type_check CHECK(entity_type IN ('supplier','item','purchase_request','account','period','journal','warehouse','stock_movement','bank_reconciliation','books','tax','purchase_order','goods_receipt','supplier_invoice','customer_invoice','payment','collection','service_acceptance','damage_claim'));
CREATE SEQUENCE erp_damage_claim_numbers;
CREATE TABLE erp_damage_claims (
 id UUID PRIMARY KEY, number TEXT UNIQUE NOT NULL DEFAULT('CLM-'||nextval('erp_damage_claim_numbers')),
 receipt_line_id UUID NOT NULL REFERENCES erp_receipt_lines(id), quantity NUMERIC(24,6) NOT NULL CHECK(quantity>0),
 supplier_reference VARCHAR(160) NOT NULL, reason VARCHAR(1000) NOT NULL,
 status TEXT NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','RESOLVED','CANCELLED')),
 resolution VARCHAR(1000), version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),
 created_by UUID NOT NULL REFERENCES erp_users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 CHECK((status='OPEN' AND resolution IS NULL) OR (status<>'OPEN' AND resolution IS NOT NULL AND length(btrim(resolution))>=3))
);
CREATE INDEX erp_damage_claims_receipt_line ON erp_damage_claims(receipt_line_id);
`};
