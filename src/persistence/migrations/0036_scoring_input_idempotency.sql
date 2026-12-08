ALTER TABLE scoring_auxiliary_inputs ADD COLUMN idempotency_key TEXT;
CREATE UNIQUE INDEX idx_scoring_aux_idempotency ON scoring_auxiliary_inputs(idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE TRIGGER trg_scoring_aux_idempotency_required
BEFORE INSERT ON scoring_auxiliary_inputs
WHEN NEW.idempotency_key IS NULL OR length(trim(NEW.idempotency_key)) NOT BETWEEN 1 AND 80
BEGIN SELECT RAISE(ABORT,'administrator scoring input requires an idempotency key'); END;
