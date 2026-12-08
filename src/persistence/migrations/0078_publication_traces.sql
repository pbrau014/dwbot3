CREATE TABLE publication_traces (
  destination TEXT NOT NULL CHECK (destination IN ('discord','feed')),
  job_id TEXT NOT NULL,
  trace_id TEXT NOT NULL CHECK (length(trace_id) BETWEEN 1 AND 120),
  PRIMARY KEY (destination, job_id)
) STRICT;
