CREATE TABLE event_scoring_phase_pool_versions (
  phase_pool_id TEXT PRIMARY KEY NOT NULL,
  event_id TEXT NOT NULL REFERENCES events(event_id) ON DELETE RESTRICT,
  event_configuration_id TEXT NOT NULL REFERENCES event_configuration_versions(event_configuration_id) ON DELETE RESTRICT,
  tournament_phase TEXT NOT NULL CHECK (tournament_phase IN ('pilot','single_event','regular_season','postseason','custom')),
  profile_version INTEGER NOT NULL CHECK (profile_version >= 1),
  pool_amount REAL NOT NULL CHECK (pool_amount >= 0 AND pool_amount <= 1000000000),
  profile_sha256 TEXT NOT NULL CHECK (length(profile_sha256) = 64 AND profile_sha256 NOT GLOB '*[^a-f0-9]*'),
  created_by TEXT NOT NULL CHECK (length(trim(created_by)) BETWEEN 1 AND 100),
  created_at TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 500),
  UNIQUE(event_id, tournament_phase, profile_version)
) STRICT;

CREATE INDEX idx_event_scoring_phase_pools_latest
  ON event_scoring_phase_pool_versions(event_id, tournament_phase, profile_version DESC);

CREATE TRIGGER trg_event_scoring_phase_pool_configuration_scope
BEFORE INSERT ON event_scoring_phase_pool_versions
WHEN NOT EXISTS (
  SELECT 1 FROM event_configuration_versions c
  WHERE c.event_configuration_id=NEW.event_configuration_id AND c.event_id=NEW.event_id
)
BEGIN SELECT RAISE(ABORT,'scoring phase pool configuration belongs to another event'); END;

CREATE TRIGGER trg_event_scoring_phase_pools_immutable_update
BEFORE UPDATE ON event_scoring_phase_pool_versions
BEGIN SELECT RAISE(ABORT,'scoring phase pool versions are immutable'); END;

CREATE TRIGGER trg_event_scoring_phase_pools_immutable_delete
BEFORE DELETE ON event_scoring_phase_pool_versions
BEGIN SELECT RAISE(ABORT,'scoring phase pool versions are immutable'); END;
