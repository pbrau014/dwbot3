-- Bind new python.log candidates to the immutable event policy used to collect them.
-- Client build is explicitly unknown when the metadata-only arena anchor is used.
ALTER TABLE python_log_field_candidates
  ADD COLUMN event_configuration_id TEXT REFERENCES event_configuration_versions(event_configuration_id) ON DELETE RESTRICT;
ALTER TABLE python_log_field_candidates
  ADD COLUMN event_configuration_version INTEGER CHECK (event_configuration_version IS NULL OR event_configuration_version >= 1);
ALTER TABLE python_log_field_candidates
  ADD COLUMN event_configuration_sha256 TEXT CHECK (event_configuration_sha256 IS NULL OR (length(event_configuration_sha256) = 64 AND event_configuration_sha256 NOT GLOB '*[^a-f0-9]*'));
ALTER TABLE python_log_field_candidates
  ADD COLUMN client_build TEXT CHECK (client_build IS NULL OR length(client_build) BETWEEN 1 AND 80);
ALTER TABLE python_log_field_candidates
  ADD COLUMN client_build_status TEXT NOT NULL DEFAULT 'unavailable' CHECK (client_build_status IN ('provided', 'unavailable'));

CREATE INDEX idx_python_log_candidates_configuration
  ON python_log_field_candidates(event_configuration_id, event_configuration_version);
