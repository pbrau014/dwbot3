CREATE TABLE event_scoring_coefficient_versions (
  scoring_profile_id TEXT PRIMARY KEY NOT NULL,
  event_id TEXT NOT NULL REFERENCES events(event_id) ON DELETE RESTRICT,
  event_configuration_id TEXT NOT NULL REFERENCES event_configuration_versions(event_configuration_id) ON DELETE RESTRICT,
  scoring_night_key TEXT NOT NULL CHECK (length(trim(scoring_night_key)) BETWEEN 1 AND 80),
  score_kind TEXT NOT NULL CHECK (score_kind IN ('damage','kills','race','grand')),
  profile_version INTEGER NOT NULL CHECK (profile_version >= 1),
  settings_json TEXT NOT NULL CHECK (json_valid(settings_json)),
  class_weights_json TEXT NOT NULL CHECK (json_valid(class_weights_json)),
  profile_sha256 TEXT NOT NULL CHECK (length(profile_sha256) = 64 AND profile_sha256 NOT GLOB '*[^a-f0-9]*'),
  created_by TEXT NOT NULL CHECK (length(trim(created_by)) BETWEEN 1 AND 100),
  created_at TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 500),
  UNIQUE(event_id, scoring_night_key, profile_version)
) STRICT;

CREATE INDEX idx_event_scoring_coefficients_latest
  ON event_scoring_coefficient_versions(event_id, scoring_night_key, profile_version DESC);

CREATE TRIGGER trg_event_scoring_coefficients_configuration_scope
BEFORE INSERT ON event_scoring_coefficient_versions
WHEN NOT EXISTS (
  SELECT 1 FROM event_configuration_versions c
  WHERE c.event_configuration_id=NEW.event_configuration_id AND c.event_id=NEW.event_id
)
BEGIN SELECT RAISE(ABORT,'scoring profile configuration belongs to another event'); END;

CREATE TRIGGER trg_event_scoring_coefficients_immutable_update
BEFORE UPDATE ON event_scoring_coefficient_versions
BEGIN SELECT RAISE(ABORT,'scoring coefficient versions are immutable'); END;

CREATE TRIGGER trg_event_scoring_coefficients_immutable_delete
BEFORE DELETE ON event_scoring_coefficient_versions
BEGIN SELECT RAISE(ABORT,'scoring coefficient versions are immutable'); END;
