CREATE TABLE organizer_setup_drafts (
  setup_draft_id TEXT PRIMARY KEY NOT NULL CHECK (length(trim(setup_draft_id)) BETWEEN 1 AND 80 AND setup_draft_id NOT GLOB '*[^A-Za-z0-9_-]*'),
  registry_version TEXT NOT NULL CHECK (length(trim(registry_version)) BETWEEN 1 AND 80),
  answers_json TEXT NOT NULL CHECK (length(answers_json) <= 32768 AND json_valid(answers_json) AND json_type(answers_json) = 'object'),
  status TEXT NOT NULL CHECK (status IN ('in_progress', 'complete_for_host_review', 'abandoned')),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_by TEXT NOT NULL CHECK (length(trim(created_by)) BETWEEN 1 AND 100),
  updated_by TEXT NOT NULL CHECK (length(trim(updated_by)) BETWEEN 1 AND 100),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_for_review_at TEXT,
  CHECK ((status = 'complete_for_host_review') = (completed_for_review_at IS NOT NULL))
) STRICT;

CREATE INDEX idx_organizer_setup_drafts_latest ON organizer_setup_drafts(status, updated_at DESC, setup_draft_id);
