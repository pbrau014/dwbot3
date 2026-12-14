-- Association only: official results remain in the existing fixture revisions.
CREATE TABLE fixture_game_bindings (
 event_id TEXT NOT NULL,
 game_id TEXT NOT NULL,
 fixture_key TEXT NOT NULL CHECK(length(fixture_key)=64 AND fixture_key NOT GLOB '*[^0-9a-f]*'),
 configuration_id TEXT NOT NULL REFERENCES event_configuration_versions(event_configuration_id) ON DELETE RESTRICT,
 origin_revision INTEGER NOT NULL CHECK(origin_revision>0),
 selection_revision INTEGER NOT NULL CHECK(selection_revision>=origin_revision),
 stage_index INTEGER NOT NULL CHECK(stage_index>=0),
 round_index INTEGER NOT NULL CHECK(round_index>=0),
 fixture_index INTEGER NOT NULL CHECK(fixture_index>=0),
 identity_json TEXT NOT NULL CHECK(json_valid(identity_json) AND json_type(identity_json)='array' AND json_array_length(identity_json)=5),
 PRIMARY KEY(event_id,game_id,fixture_key),
 UNIQUE(event_id,game_id,stage_index,round_index,fixture_index),
 FOREIGN KEY(event_id,game_id) REFERENCES event_games(event_id,game_id) ON DELETE RESTRICT,
 FOREIGN KEY(event_id,origin_revision) REFERENCES published_fixture_revisions(event_id,revision) ON DELETE RESTRICT,
 FOREIGN KEY(event_id,selection_revision) REFERENCES published_fixture_revisions(event_id,revision) ON DELETE RESTRICT
) STRICT;
CREATE TRIGGER fixture_game_binding_scope BEFORE INSERT ON fixture_game_bindings
WHEN NOT EXISTS(SELECT 1 FROM event_games g WHERE g.event_id=NEW.event_id AND g.game_id=NEW.game_id AND g.event_configuration_id=NEW.configuration_id AND g.status='planned')
BEGIN SELECT RAISE(ABORT,'fixture binding requires a planned same-configuration game'); END;
CREATE TRIGGER fixture_game_binding_no_overlap BEFORE INSERT ON fixture_game_bindings
WHEN EXISTS(SELECT 1 FROM fixture_game_bindings b WHERE b.event_id=NEW.event_id AND b.game_id=NEW.game_id AND (
 json_extract(b.identity_json,'$[0]')<>json_extract(NEW.identity_json,'$[0]') OR
 json_extract(b.identity_json,'$[1]') IN (json_extract(NEW.identity_json,'$[1]'),json_extract(NEW.identity_json,'$[2]')) OR
 json_extract(b.identity_json,'$[2]') IN (json_extract(NEW.identity_json,'$[1]'),json_extract(NEW.identity_json,'$[2]'))))
BEGIN SELECT RAISE(ABORT,'entrant already has a fixture for this game'); END;
CREATE TRIGGER fixture_game_binding_immutable_update BEFORE UPDATE ON fixture_game_bindings
BEGIN SELECT RAISE(ABORT,'fixture binding is immutable'); END;
CREATE TRIGGER fixture_game_binding_immutable_delete BEFORE DELETE ON fixture_game_bindings
BEGIN SELECT RAISE(ABORT,'fixture binding is immutable'); END;
