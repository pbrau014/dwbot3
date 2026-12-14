-- Record the first observed opening, not an inferred history for older games.
CREATE TABLE game_opening_snapshots (
 event_id TEXT NOT NULL,
 game_id TEXT PRIMARY KEY NOT NULL,
 configuration_id TEXT NOT NULL REFERENCES event_configuration_versions(event_configuration_id) ON DELETE RESTRICT,
 fixture_revision INTEGER CHECK(fixture_revision IS NULL OR fixture_revision>0),
 opened_at TEXT NOT NULL,
 snapshot_json TEXT NOT NULL CHECK(json_valid(snapshot_json) AND json_type(snapshot_json)='object'),
 snapshot_sha256 TEXT NOT NULL CHECK(length(snapshot_sha256)=64 AND snapshot_sha256 NOT GLOB '*[^0-9a-f]*'),
 FOREIGN KEY(event_id,game_id) REFERENCES event_games(event_id,game_id) ON DELETE RESTRICT,
 FOREIGN KEY(event_id,fixture_revision) REFERENCES published_fixture_revisions(event_id,revision) ON DELETE RESTRICT
) STRICT;
CREATE TRIGGER game_opening_snapshot_scope BEFORE INSERT ON game_opening_snapshots
WHEN NOT EXISTS(SELECT 1 FROM event_games g JOIN event_configuration_versions c
 ON c.event_configuration_id=g.event_configuration_id AND c.event_id=g.event_id
 WHERE g.event_id=NEW.event_id AND g.game_id=NEW.game_id AND g.event_configuration_id=NEW.configuration_id AND g.status='planned')
 OR json_extract(NEW.snapshot_json,'$.eventId') IS NOT NEW.event_id
 OR json_extract(NEW.snapshot_json,'$.gameId') IS NOT NEW.game_id
 OR json_extract(NEW.snapshot_json,'$.configurationId') IS NOT NEW.configuration_id
 OR json_extract(NEW.snapshot_json,'$.fixtureRevision') IS NOT NEW.fixture_revision
 OR json_extract(NEW.snapshot_json,'$.openedAt') IS NOT NEW.opened_at
BEGIN SELECT RAISE(ABORT,'opening snapshot requires a planned same-configuration game'); END;
CREATE TRIGGER game_opening_snapshot_immutable_update BEFORE UPDATE ON game_opening_snapshots
BEGIN SELECT RAISE(ABORT,'opening snapshot is immutable'); END;
CREATE TRIGGER game_opening_snapshot_immutable_delete BEFORE DELETE ON game_opening_snapshots
BEGIN SELECT RAISE(ABORT,'opening snapshot is immutable'); END;
-- New fixture-bound games must not bypass the capture step. Preserve legacy
-- open/closed games and existing unbound compatibility paths without backfill.
CREATE TRIGGER fixture_game_requires_opening_snapshot BEFORE UPDATE OF status ON event_games
WHEN OLD.status='planned' AND NEW.status='open'
 AND EXISTS(SELECT 1 FROM fixture_game_bindings b WHERE b.event_id=OLD.event_id AND b.game_id=OLD.game_id)
 AND NOT EXISTS(SELECT 1 FROM game_opening_snapshots s WHERE s.event_id=OLD.event_id AND s.game_id=OLD.game_id AND s.configuration_id=NEW.event_configuration_id)
BEGIN SELECT RAISE(ABORT,'fixture-bound game requires an opening snapshot'); END;
