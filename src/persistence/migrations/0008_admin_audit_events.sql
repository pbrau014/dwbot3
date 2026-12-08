CREATE TABLE admin_audit_events (
  audit_event_id TEXT PRIMARY KEY NOT NULL,
  actor_identity TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT,
  occurred_at TEXT NOT NULL,
  redacted_before_json TEXT CHECK (redacted_before_json IS NULL OR json_valid(redacted_before_json)),
  redacted_after_json TEXT CHECK (redacted_after_json IS NULL OR json_valid(redacted_after_json))
) STRICT;
