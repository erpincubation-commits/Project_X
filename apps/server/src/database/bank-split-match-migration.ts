export const bankSplitMatchMigration={version:20,sql:`
ALTER TABLE erp_bank_statement_matches DROP CONSTRAINT erp_bank_statement_matches_journal_line_id_key;
CREATE INDEX erp_bank_statement_matches_journal_idx ON erp_bank_statement_matches(journal_line_id);
CREATE FUNCTION erp_guard_bank_match_shape() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('bank-match:' || NEW.journal_line_id::text,0));
 IF EXISTS(SELECT 1 FROM erp_bank_statement_matches m JOIN erp_bank_statement_lines existing_line ON existing_line.id=m.statement_line_id JOIN erp_bank_statement_lines target_line ON target_line.id=NEW.statement_line_id WHERE m.journal_line_id=NEW.journal_line_id AND m.statement_line_id<>NEW.statement_line_id AND existing_line.reconciliation_id<>target_line.reconciliation_id) THEN RAISE EXCEPTION 'Bank match cannot span statements'; END IF;
 IF EXISTS(SELECT 1 FROM erp_bank_statement_matches m WHERE m.journal_line_id=NEW.journal_line_id AND m.statement_line_id<>NEW.statement_line_id) AND EXISTS(SELECT 1 FROM erp_bank_statement_matches m WHERE m.statement_line_id=NEW.statement_line_id AND m.journal_line_id<>NEW.journal_line_id) THEN RAISE EXCEPTION 'Bank matches cannot mix split and combined groups'; END IF;
 IF EXISTS(SELECT 1 FROM erp_bank_statement_matches m JOIN erp_bank_statement_matches sibling ON sibling.statement_line_id=m.statement_line_id AND sibling.journal_line_id<>m.journal_line_id WHERE m.journal_line_id=NEW.journal_line_id AND m.statement_line_id<>NEW.statement_line_id) THEN RAISE EXCEPTION 'Bank matches cannot mix split and combined groups'; END IF;
 IF EXISTS(SELECT 1 FROM erp_bank_statement_matches m JOIN erp_bank_statement_matches sibling ON sibling.journal_line_id=m.journal_line_id AND sibling.statement_line_id<>m.statement_line_id WHERE m.statement_line_id=NEW.statement_line_id AND m.journal_line_id<>NEW.journal_line_id) THEN RAISE EXCEPTION 'Bank matches cannot mix split and combined groups'; END IF;
 RETURN NEW;
END; $$;
CREATE TRIGGER erp_bank_matches_shape BEFORE INSERT OR UPDATE ON erp_bank_statement_matches FOR EACH ROW EXECUTE FUNCTION erp_guard_bank_match_shape();

`};
