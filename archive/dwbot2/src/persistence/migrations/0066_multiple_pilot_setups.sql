ALTER TABLE pilot_setup RENAME TO pilot_setup_previous;
CREATE TABLE pilot_setup (
  id INTEGER PRIMARY KEY,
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

INSERT INTO pilot_setup SELECT * FROM pilot_setup_previous;
DROP TABLE pilot_setup_previous;
