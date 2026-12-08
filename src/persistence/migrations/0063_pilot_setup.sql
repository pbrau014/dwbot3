CREATE TABLE pilot_setup (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision INTEGER NOT NULL,
  draft_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  accepted_json TEXT,
  accepted_by TEXT,
  accepted_at TEXT,
  event_id TEXT UNIQUE,
  setup_draft_id TEXT REFERENCES organizer_setup_drafts(setup_draft_id),
  workspace_applied_at TEXT,
  completed_at TEXT
);
