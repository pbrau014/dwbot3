CREATE TABLE participants (
  participant_id TEXT PRIMARY KEY NOT NULL,
  discord_user_id TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL CHECK (length(trim(display_name)) BETWEEN 1 AND 120),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  consent_notice_version TEXT,
  consented_at TEXT,
  deletion_state TEXT NOT NULL DEFAULT 'active' CHECK (deletion_state IN ('active', 'anonymized', 'deletion_pending', 'deleted')),
  CHECK ((consent_notice_version IS NULL) = (consented_at IS NULL))
) STRICT;

CREATE TABLE events (
  event_id TEXT PRIMARY KEY NOT NULL,
  event_code TEXT NOT NULL UNIQUE CHECK (length(trim(event_code)) BETWEEN 1 AND 40),
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 160),
  format TEXT NOT NULL,
  timezone TEXT NOT NULL,
  starts_at TEXT,
  ends_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('draft', 'scheduled', 'active', 'paused', 'closed', 'archived')),
  rules_version TEXT NOT NULL,
  scoring_rule_set_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (ends_at IS NULL OR starts_at IS NULL OR ends_at >= starts_at),
  FOREIGN KEY (scoring_rule_set_id) REFERENCES scoring_rule_sets(rule_set_id) ON DELETE RESTRICT
) STRICT;

CREATE TABLE event_participants (
  event_id TEXT NOT NULL,
  participant_id TEXT NOT NULL,
  roster_assignment TEXT,
  team_assignment TEXT,
  event_role TEXT NOT NULL CHECK (event_role IN ('participant', 'captain', 'referee', 'administrator')),
  joined_at TEXT NOT NULL,
  PRIMARY KEY (event_id, participant_id),
  FOREIGN KEY (event_id) REFERENCES events(event_id) ON DELETE RESTRICT,
  FOREIGN KEY (participant_id) REFERENCES participants(participant_id) ON DELETE RESTRICT
) STRICT;
