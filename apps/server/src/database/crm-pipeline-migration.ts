// CRM-11: the pipeline report counts Won/Lost opportunities by the date they were closed, so record that moment explicitly.
// Additive: existing closed opportunities are backfilled from their last update (closed opportunities cannot be edited, so this is the closing time).
export const crmPipelineMigration={version:23,sql:`
ALTER TABLE erp_crm_opportunities ADD COLUMN closed_at TIMESTAMPTZ;
UPDATE erp_crm_opportunities SET closed_at=updated_at WHERE stage<>'OPEN';
ALTER TABLE erp_crm_opportunities ADD CONSTRAINT erp_crm_opportunities_closed CHECK((stage='OPEN')=(closed_at IS NULL));
CREATE INDEX erp_crm_opportunities_closed ON erp_crm_opportunities(closed_at) WHERE closed_at IS NOT NULL;
`};
