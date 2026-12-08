-- Immutable event configuration snapshots preserve questionnaire provenance.
CREATE TABLE event_configuration_versions (
  event_configuration_id TEXT PRIMARY KEY NOT NULL,
  event_id TEXT NOT NULL REFERENCES events(event_id) ON DELETE RESTRICT,
  configuration_version INTEGER NOT NULL CHECK (configuration_version >= 1),
  setup_confirmation_id TEXT NOT NULL REFERENCES organizer_setup_readiness_confirmations(confirmation_id) ON DELETE RESTRICT,
  configuration_json TEXT NOT NULL CHECK (json_valid(configuration_json) AND json_type(configuration_json) = 'object'),
  configuration_sha256 TEXT NOT NULL CHECK (length(configuration_sha256) = 64 AND configuration_sha256 NOT GLOB '*[^a-f0-9]*'),
  activated_by TEXT NOT NULL CHECK (length(trim(activated_by)) BETWEEN 1 AND 100),
  activated_at TEXT NOT NULL,
  amendment_reason TEXT NOT NULL CHECK (length(trim(amendment_reason)) BETWEEN 1 AND 500),
  UNIQUE(event_id, configuration_version)
) STRICT;
CREATE INDEX idx_event_configuration_latest ON event_configuration_versions(event_id, configuration_version DESC);
CREATE TRIGGER trg_event_configuration_no_update BEFORE UPDATE ON event_configuration_versions BEGIN SELECT RAISE(ABORT, 'event configuration versions are immutable'); END;
CREATE TRIGGER trg_event_configuration_no_delete BEFORE DELETE ON event_configuration_versions BEGIN SELECT RAISE(ABORT, 'event configuration versions are immutable'); END;
