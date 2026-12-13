// CRM-12: protected staging for reviewed CRM CSV imports. Additive.
// Staged rows hold personal data only while a preview is pending; every other state must have them cleared.
export const crmImportMigration={version:24,sql:`
CREATE TABLE erp_crm_import_batches (
  id UUID PRIMARY KEY, actor_id UUID NOT NULL REFERENCES erp_users(id), kind TEXT NOT NULL CHECK(kind IN ('LEAD','CONTACT')),
  content_digest TEXT NOT NULL CHECK(content_digest ~ '^[a-f0-9]{64}$'), review_digest TEXT NOT NULL CHECK(review_digest ~ '^[a-f0-9]{64}$'),
  staged JSONB NOT NULL, row_count INTEGER NOT NULL CHECK(row_count BETWEEN 1 AND 100), warning_count INTEGER NOT NULL CHECK(warning_count>=0),
  state TEXT NOT NULL DEFAULT 'PREVIEWED' CHECK(state IN ('PREVIEWED','COMMITTED','DISCARDED','EXPIRED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), expires_at TIMESTAMPTZ NOT NULL DEFAULT now()+interval '30 minutes',
  committed_at TIMESTAMPTZ, result JSONB,
  CHECK((state='COMMITTED')=(committed_at IS NOT NULL AND result IS NOT NULL)),
  CHECK(state='PREVIEWED' OR staged='{}'::jsonb)
);
CREATE UNIQUE INDEX erp_crm_import_committed ON erp_crm_import_batches(content_digest) WHERE state='COMMITTED';
CREATE INDEX erp_crm_import_actor ON erp_crm_import_batches(actor_id,created_at DESC);
CREATE INDEX erp_crm_import_expiry ON erp_crm_import_batches(expires_at) WHERE state='PREVIEWED';
`};
