export const bankGroupMatchMigration={version:19,sql:`
CREATE TABLE erp_bank_statement_matches (
 statement_line_id UUID NOT NULL REFERENCES erp_bank_statement_lines(id) ON DELETE CASCADE,
 journal_line_id UUID NOT NULL UNIQUE REFERENCES erp_journal_lines(id),
 PRIMARY KEY(statement_line_id,journal_line_id)
);
INSERT INTO erp_bank_statement_matches(statement_line_id,journal_line_id)
 SELECT id,journal_line_id FROM erp_bank_statement_lines WHERE journal_line_id IS NOT NULL;
ALTER TABLE erp_bank_statement_lines DROP COLUMN journal_line_id;
CREATE FUNCTION erp_guard_bank_statement_match() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM erp_bank_statement_lines s JOIN erp_bank_reconciliations r ON r.id=s.reconciliation_id WHERE s.id=CASE WHEN TG_OP='DELETE' THEN OLD.statement_line_id ELSE NEW.statement_line_id END AND r.status='FINALISED')
 OR (TG_OP='UPDATE' AND EXISTS(SELECT 1 FROM erp_bank_statement_lines s JOIN erp_bank_reconciliations r ON r.id=s.reconciliation_id WHERE s.id=OLD.statement_line_id AND r.status='FINALISED')) THEN RAISE EXCEPTION 'Finalised statement matches are immutable'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END; $$;
CREATE TRIGGER erp_bank_matches_immutable BEFORE INSERT OR UPDATE OR DELETE ON erp_bank_statement_matches FOR EACH ROW EXECUTE FUNCTION erp_guard_bank_statement_match();
CREATE TRIGGER erp_bank_matches_no_truncate BEFORE TRUNCATE ON erp_bank_statement_matches FOR EACH STATEMENT EXECUTE FUNCTION erp_reject_audit_change();
`};
