CREATE TABLE admin_audit_trace_context (
  audit_event_id TEXT PRIMARY KEY NOT NULL REFERENCES admin_audit_events(audit_event_id) ON DELETE RESTRICT,
  trace_id TEXT NOT NULL CHECK (length(trace_id) BETWEEN 1 AND 120 AND trace_id NOT GLOB '*[^A-Za-z0-9_-]*'),
  created_at TEXT NOT NULL
) STRICT;

CREATE INDEX idx_admin_audit_trace_context_trace ON admin_audit_trace_context(trace_id, created_at);

INSERT INTO admin_audit_trace_context (audit_event_id, trace_id, created_at)
SELECT audit_event_id, 'trace_' || audit_event_id, occurred_at
FROM admin_audit_events;

CREATE TRIGGER trg_admin_audit_trace_context_immutable_update BEFORE UPDATE ON admin_audit_trace_context
BEGIN SELECT RAISE(ABORT,'administrator audit trace context is immutable'); END;
CREATE TRIGGER trg_admin_audit_trace_context_immutable_delete BEFORE DELETE ON admin_audit_trace_context
BEGIN SELECT RAISE(ABORT,'administrator audit trace context is append-only'); END;
