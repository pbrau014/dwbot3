CREATE TABLE submission_trace_context (
  submission_id TEXT PRIMARY KEY NOT NULL REFERENCES submissions(submission_id) ON DELETE RESTRICT,
  trace_id TEXT NOT NULL CHECK (length(trace_id) BETWEEN 1 AND 120 AND trace_id NOT GLOB '*[^A-Za-z0-9_-]*'),
  created_at TEXT NOT NULL
) STRICT;

CREATE INDEX idx_submission_trace_context_trace ON submission_trace_context(trace_id, created_at);

INSERT INTO submission_trace_context (submission_id, trace_id, created_at)
SELECT submission_id, 'trace_' || submission_id, received_at
FROM submissions;

CREATE TRIGGER trg_submission_trace_context_immutable_update BEFORE UPDATE ON submission_trace_context
BEGIN SELECT RAISE(ABORT,'submission trace context is immutable'); END;
CREATE TRIGGER trg_submission_trace_context_immutable_delete BEFORE DELETE ON submission_trace_context
BEGIN SELECT RAISE(ABORT,'submission trace context is append-only'); END;
