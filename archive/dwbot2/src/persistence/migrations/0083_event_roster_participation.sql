ALTER TABLE event_participants ADD COLUMN first_eligible_round INTEGER NOT NULL DEFAULT 1 CHECK(first_eligible_round >= 1);
ALTER TABLE event_participants ADD COLUMN withdrawn_from_round INTEGER CHECK(withdrawn_from_round >= first_eligible_round);
ALTER TABLE event_participants ADD COLUMN checked_in_at TEXT;

CREATE TRIGGER event_roster_late_entry AFTER INSERT ON event_participants
WHEN EXISTS(SELECT 1 FROM event_games WHERE event_id=NEW.event_id AND status='closed')
BEGIN
  UPDATE event_participants SET first_eligible_round=(
    SELECT MAX(round_number)+1 FROM event_games WHERE event_id=NEW.event_id AND status='closed'
  ) WHERE event_id=NEW.event_id AND participant_id=NEW.participant_id;
END;

CREATE TRIGGER scoring_assignment_round_eligibility BEFORE INSERT ON submission_game_assignments
WHEN EXISTS (
  SELECT 1 FROM submissions s JOIN event_participants ep USING(event_id,participant_id)
  JOIN event_games g ON g.game_id=NEW.game_id WHERE s.submission_id=NEW.submission_id
  AND (g.round_number<ep.first_eligible_round OR g.round_number>=ep.withdrawn_from_round)
)
BEGIN SELECT RAISE(ABORT,'Participant is ineligible for this round'); END;

CREATE TRIGGER evidence_link_round_eligibility BEFORE INSERT ON evidence_occurrence_links
WHEN EXISTS (
  SELECT 1 FROM event_participants ep JOIN event_games g ON g.game_id=NEW.game_id
  WHERE ep.event_id=NEW.event_id AND ep.participant_id=NEW.participant_id
  AND (g.round_number<ep.first_eligible_round OR g.round_number>=ep.withdrawn_from_round)
)
BEGIN SELECT RAISE(ABORT,'Participant is ineligible for this round'); END;

CREATE TABLE event_participation_limits (
  event_id TEXT PRIMARY KEY REFERENCES events(event_id),
  revision INTEGER NOT NULL CHECK(revision>0),
  submission_cap INTEGER CHECK(submission_cap>0),
  deadline_at TEXT,
  check_in_opens_at TEXT,
  check_in_closes_at TEXT,
  policy_reference TEXT NOT NULL,
  CHECK(check_in_closes_at IS NULL OR check_in_opens_at IS NOT NULL AND check_in_closes_at>=check_in_opens_at)
) STRICT;
