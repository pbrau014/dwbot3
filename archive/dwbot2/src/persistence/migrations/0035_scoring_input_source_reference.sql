CREATE TRIGGER trg_scoring_aux_reference_required
BEFORE INSERT ON scoring_auxiliary_inputs
WHEN NEW.source_kind='administrator_entry' AND (NEW.source_reference IS NULL OR length(trim(NEW.source_reference))=0)
BEGIN SELECT RAISE(ABORT,'administrator scoring input requires a source reference'); END;
