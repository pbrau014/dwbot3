CREATE TABLE tournament_decisions (
  event_id TEXT NOT NULL REFERENCES events(event_id),
  revision INTEGER NOT NULL CHECK(revision > 0),
  kind TEXT NOT NULL CHECK(kind IN ('override','disqualify','drop_round','tie_note','anonymize')),
  subject TEXT NOT NULL,
  enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
  score_microunits INTEGER CHECK(score_microunits >= 0),
  public_note TEXT NOT NULL,
  decided_at TEXT NOT NULL,
  PRIMARY KEY(event_id,revision)
) STRICT;
CREATE INDEX tournament_decisions_subject ON tournament_decisions(event_id,kind,subject,revision DESC);
CREATE VIEW current_tournament_decisions AS
SELECT d.* FROM tournament_decisions d WHERE d.enabled=1 AND NOT EXISTS (
  SELECT 1 FROM tournament_decisions newer WHERE newer.event_id=d.event_id AND newer.kind=d.kind
    AND newer.subject=d.subject AND newer.revision>d.revision
);
CREATE TRIGGER tournament_decisions_immutable BEFORE UPDATE ON tournament_decisions BEGIN
  SELECT RAISE(ABORT,'Tournament decisions are append-only');
END;
CREATE TRIGGER tournament_decisions_keep BEFORE DELETE ON tournament_decisions BEGIN
  SELECT RAISE(ABORT,'Tournament decisions are append-only');
END;
