CREATE TABLE organizer_setup_readiness_confirmations (
  confirmation_id TEXT PRIMARY KEY NOT NULL CHECK (length(trim(confirmation_id)) BETWEEN 1 AND 80 AND confirmation_id NOT GLOB '*[^A-Za-z0-9_-]*'),
  setup_draft_id TEXT NOT NULL REFERENCES organizer_setup_drafts(setup_draft_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  draft_revision INTEGER NOT NULL CHECK (draft_revision >= 1),
  registry_version TEXT NOT NULL CHECK (length(trim(registry_version)) BETWEEN 1 AND 80),
  source_rule_catalog_version TEXT NOT NULL CHECK (length(trim(source_rule_catalog_version)) BETWEEN 1 AND 80),
  artifact_sha256 TEXT NOT NULL CHECK (length(artifact_sha256) = 64 AND artifact_sha256 NOT GLOB '*[^a-f0-9]*'),
  review_id TEXT NOT NULL REFERENCES organizer_setup_reviews(review_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  readiness_fingerprint TEXT NOT NULL CHECK (length(readiness_fingerprint) = 64 AND readiness_fingerprint NOT GLOB '*[^a-f0-9]*'),
  confirmed_by TEXT NOT NULL CHECK (length(trim(confirmed_by)) BETWEEN 1 AND 100),
  confirmed_at TEXT NOT NULL,
  UNIQUE (setup_draft_id, draft_revision, readiness_fingerprint)
) STRICT;

CREATE INDEX idx_setup_readiness_latest
  ON organizer_setup_readiness_confirmations(setup_draft_id, draft_revision DESC, confirmed_at DESC);

CREATE TRIGGER trg_setup_readiness_no_update
BEFORE UPDATE ON organizer_setup_readiness_confirmations
BEGIN
  SELECT RAISE(ABORT, 'organizer setup readiness confirmations are immutable');
END;

CREATE TRIGGER trg_setup_readiness_no_delete
BEFORE DELETE ON organizer_setup_readiness_confirmations
BEGIN
  SELECT RAISE(ABORT, 'organizer setup readiness confirmations are immutable');
END;
