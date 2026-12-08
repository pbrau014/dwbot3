CREATE TABLE organizer_setup_reviews (
  review_id TEXT PRIMARY KEY NOT NULL CHECK (length(trim(review_id)) BETWEEN 1 AND 80 AND review_id NOT GLOB '*[^A-Za-z0-9_-]*'),
  setup_draft_id TEXT NOT NULL REFERENCES organizer_setup_drafts(setup_draft_id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  draft_revision INTEGER NOT NULL CHECK (draft_revision >= 1),
  registry_version TEXT NOT NULL CHECK (length(trim(registry_version)) BETWEEN 1 AND 80),
  source_rule_catalog_version TEXT NOT NULL CHECK (length(trim(source_rule_catalog_version)) BETWEEN 1 AND 80),
  artifact_sha256 TEXT NOT NULL CHECK (length(artifact_sha256) = 64 AND artifact_sha256 NOT GLOB '*[^a-f0-9]*'),
  decision TEXT NOT NULL CHECK (decision IN ('approved_for_prerequisites', 'changes_requested')),
  reviewer_identity TEXT NOT NULL CHECK (length(trim(reviewer_identity)) BETWEEN 1 AND 100),
  reviewed_at TEXT NOT NULL,
  reason TEXT,
  UNIQUE (setup_draft_id, draft_revision),
  CHECK (reason IS NULL OR length(reason) <= 500),
  CHECK ((decision = 'changes_requested') = (reason IS NOT NULL AND length(trim(reason)) > 0))
) STRICT;

CREATE INDEX idx_organizer_setup_reviews_latest
  ON organizer_setup_reviews(setup_draft_id, draft_revision DESC, reviewed_at DESC);

CREATE TRIGGER trg_organizer_setup_reviews_no_update
BEFORE UPDATE ON organizer_setup_reviews
BEGIN
  SELECT RAISE(ABORT, 'organizer setup reviews are immutable');
END;

CREATE TRIGGER trg_organizer_setup_reviews_no_delete
BEFORE DELETE ON organizer_setup_reviews
BEGIN
  SELECT RAISE(ABORT, 'organizer setup reviews are immutable');
END;
