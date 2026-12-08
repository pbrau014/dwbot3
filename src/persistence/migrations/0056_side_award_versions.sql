CREATE TABLE event_side_awards (
  award_id TEXT PRIMARY KEY NOT NULL,
  event_id TEXT NOT NULL REFERENCES events(event_id) ON DELETE RESTRICT,
  created_by TEXT NOT NULL CHECK (length(trim(created_by)) BETWEEN 1 AND 100),
  created_at TEXT NOT NULL
) STRICT;

CREATE UNIQUE INDEX idx_event_games_event_game_id ON event_games(event_id,game_id);

CREATE TABLE event_side_award_definition_versions (
  award_id TEXT NOT NULL REFERENCES event_side_awards(award_id) ON DELETE RESTRICT,
  definition_version INTEGER NOT NULL CHECK (definition_version >= 1),
  event_id TEXT NOT NULL REFERENCES events(event_id) ON DELETE RESTRICT,
  event_configuration_id TEXT NOT NULL REFERENCES event_configuration_versions(event_configuration_id) ON DELETE RESTRICT,
  award_scope TEXT NOT NULL CHECK (award_scope IN ('event_night','regular_season','postseason','grand_final','game_match_round','team_award')),
  tournament_phase TEXT CHECK (tournament_phase IS NULL OR tournament_phase IN ('pilot','single_event','regular_season','postseason','grand_yolo_final','custom')),
  scoring_night_key TEXT CHECK (scoring_night_key IS NULL OR (length(scoring_night_key)=10 AND scoring_night_key GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')),
  game_id TEXT REFERENCES event_games(game_id) ON DELETE RESTRICT,
  award_name TEXT NOT NULL CHECK (length(trim(award_name)) BETWEEN 1 AND 160),
  eligibility TEXT NOT NULL CHECK (length(trim(eligibility)) BETWEEN 1 AND 2000),
  achievement_condition TEXT NOT NULL CHECK (length(trim(achievement_condition)) BETWEEN 1 AND 2000),
  award_type TEXT NOT NULL CHECK (award_type IN ('cash','game_currency','item','recognition','other')),
  amount REAL CHECK (amount IS NULL OR amount >= 0),
  amount_unit TEXT CHECK (amount_unit IS NULL OR length(trim(amount_unit)) BETWEEN 1 AND 40),
  item_description TEXT CHECK (item_description IS NULL OR length(trim(item_description)) <= 1000),
  tie_handling TEXT NOT NULL CHECK (length(trim(tie_handling)) BETWEEN 1 AND 1000),
  fulfillment_owner TEXT NOT NULL CHECK (length(trim(fulfillment_owner)) BETWEEN 1 AND 160),
  fulfillment_method TEXT NOT NULL CHECK (length(trim(fulfillment_method)) BETWEEN 1 AND 1000),
  delivery_timing TEXT NOT NULL CHECK (length(trim(delivery_timing)) BETWEEN 1 AND 500),
  public_display_approved INTEGER NOT NULL CHECK (public_display_approved IN (0,1)),
  public_description TEXT CHECK (public_description IS NULL OR length(trim(public_description)) <= 1000),
  definition_sha256 TEXT NOT NULL CHECK (length(definition_sha256)=64 AND definition_sha256 NOT GLOB '*[^a-f0-9]*'),
  created_by TEXT NOT NULL CHECK (length(trim(created_by)) BETWEEN 1 AND 100),
  created_at TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 500),
  PRIMARY KEY (award_id,definition_version),
  FOREIGN KEY (event_id,game_id) REFERENCES event_games(event_id,game_id) ON DELETE RESTRICT,
  CHECK ((award_type IN ('cash','game_currency')) = (amount IS NOT NULL AND amount_unit IS NOT NULL)),
  CHECK ((award_type='item') = (item_description IS NOT NULL)),
  CHECK ((award_scope='event_night') = (scoring_night_key IS NOT NULL)),
  CHECK ((award_scope='game_match_round') = (game_id IS NOT NULL)),
  CHECK (public_display_approved=0 OR public_description IS NOT NULL)
) STRICT;

CREATE INDEX idx_event_side_awards_event ON event_side_awards(event_id,created_at,award_id);
CREATE INDEX idx_event_side_award_definitions_latest ON event_side_award_definition_versions(event_id,award_id,definition_version DESC);
CREATE INDEX idx_event_side_award_definitions_scope ON event_side_award_definition_versions(event_id,award_scope,tournament_phase,scoring_night_key,game_id);

CREATE TRIGGER trg_event_side_award_definition_configuration_scope
BEFORE INSERT ON event_side_award_definition_versions
WHEN NOT EXISTS (
  SELECT 1 FROM event_side_awards a JOIN event_configuration_versions c ON c.event_configuration_id=NEW.event_configuration_id
  WHERE a.award_id=NEW.award_id AND a.event_id=NEW.event_id AND c.event_id=NEW.event_id
)
BEGIN SELECT RAISE(ABORT,'side award and configuration must belong to the same event'); END;

CREATE TRIGGER trg_event_side_award_definition_immutable_update BEFORE UPDATE ON event_side_award_definition_versions
BEGIN SELECT RAISE(ABORT,'side award definition versions are immutable'); END;
CREATE TRIGGER trg_event_side_award_definition_immutable_delete BEFORE DELETE ON event_side_award_definition_versions
BEGIN SELECT RAISE(ABORT,'side award definition versions are immutable'); END;

CREATE TABLE event_side_award_fulfillment_versions (
  award_id TEXT NOT NULL REFERENCES event_side_awards(award_id) ON DELETE RESTRICT,
  fulfillment_version INTEGER NOT NULL CHECK (fulfillment_version >= 1),
  definition_version INTEGER NOT NULL CHECK (definition_version >= 1),
  event_id TEXT NOT NULL REFERENCES events(event_id) ON DELETE RESTRICT,
  fulfillment_state TEXT NOT NULL CHECK (fulfillment_state IN ('pending','awarded','void')),
  recipient_participant_id TEXT,
  private_fulfillment_note TEXT CHECK (private_fulfillment_note IS NULL OR length(private_fulfillment_note) <= 2000),
  public_status_approved INTEGER NOT NULL CHECK (public_status_approved IN (0,1)),
  fulfillment_sha256 TEXT NOT NULL CHECK (length(fulfillment_sha256)=64 AND fulfillment_sha256 NOT GLOB '*[^a-f0-9]*'),
  created_by TEXT NOT NULL CHECK (length(trim(created_by)) BETWEEN 1 AND 100),
  created_at TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 500),
  PRIMARY KEY (award_id,fulfillment_version),
  FOREIGN KEY (award_id,definition_version) REFERENCES event_side_award_definition_versions(award_id,definition_version) ON DELETE RESTRICT,
  FOREIGN KEY (event_id,recipient_participant_id) REFERENCES event_participants(event_id,participant_id) ON DELETE RESTRICT,
  CHECK ((fulfillment_state='awarded') = (recipient_participant_id IS NOT NULL))
) STRICT;

CREATE INDEX idx_event_side_award_fulfillment_latest ON event_side_award_fulfillment_versions(event_id,award_id,fulfillment_version DESC);
CREATE TRIGGER trg_event_side_award_fulfillment_scope
BEFORE INSERT ON event_side_award_fulfillment_versions
WHEN NOT EXISTS (SELECT 1 FROM event_side_awards a WHERE a.award_id=NEW.award_id AND a.event_id=NEW.event_id)
BEGIN SELECT RAISE(ABORT,'side award fulfillment must belong to its event'); END;
CREATE TRIGGER trg_event_side_award_fulfillment_immutable_update BEFORE UPDATE ON event_side_award_fulfillment_versions
BEGIN SELECT RAISE(ABORT,'side award fulfillment versions are immutable'); END;
CREATE TRIGGER trg_event_side_award_fulfillment_immutable_delete BEFORE DELETE ON event_side_award_fulfillment_versions
BEGIN SELECT RAISE(ABORT,'side award fulfillment versions are immutable'); END;
