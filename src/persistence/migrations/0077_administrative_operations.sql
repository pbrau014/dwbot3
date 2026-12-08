CREATE TABLE administrative_operations (
  operation_id TEXT PRIMARY KEY,
  actor_identity TEXT NOT NULL,
  action TEXT NOT NULL,
  route_hash TEXT NOT NULL,
  trace_id TEXT NOT NULL UNIQUE,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  state TEXT NOT NULL CHECK (state IN ('pending','completed','rejected','interrupted')),
  response_status INTEGER
) STRICT;
CREATE INDEX administrative_operations_pending ON administrative_operations(started_at) WHERE state='pending';
