CREATE TABLE pilot_starter_preparations (
  starter_id TEXT PRIMARY KEY CHECK (starter_id = 'owner-authorized-v1'),
  setup_draft_id TEXT NOT NULL REFERENCES organizer_setup_drafts(setup_draft_id),
  draft_revision INTEGER NOT NULL,
  event_id TEXT NOT NULL REFERENCES events(event_id),
  authorization_ref TEXT NOT NULL,
  created_at TEXT NOT NULL,
  started_at TEXT
);
