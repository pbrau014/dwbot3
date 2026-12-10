CREATE TABLE participant_appeal_deadline_grace (
  appeal_id TEXT PRIMARY KEY NOT NULL REFERENCES participant_appeal_cases(appeal_id) ON DELETE RESTRICT,
  original_deadline_at TEXT NOT NULL,
  deadline_grace_ms INTEGER NOT NULL CHECK (deadline_grace_ms > 0 AND deadline_grace_ms <= 15552000000),
  outage_ids_json TEXT NOT NULL CHECK (json_valid(outage_ids_json) AND length(outage_ids_json) <= 50000)
) STRICT;

CREATE TRIGGER trg_appeal_deadline_grace_immutable_update BEFORE UPDATE ON participant_appeal_deadline_grace
BEGIN SELECT RAISE(ABORT,'appeal deadline-grace evidence is immutable'); END;
CREATE TRIGGER trg_appeal_deadline_grace_immutable_delete BEFORE DELETE ON participant_appeal_deadline_grace
BEGIN SELECT RAISE(ABORT,'appeal deadline-grace evidence is append-only'); END;
