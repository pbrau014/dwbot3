CREATE TABLE published_fixture_revisions (
  event_id TEXT NOT NULL REFERENCES events(event_id),
  revision INTEGER NOT NULL CHECK(revision > 0),
  state_json TEXT NOT NULL CHECK(json_valid(state_json)),
  PRIMARY KEY(event_id, revision)
) STRICT;
CREATE TRIGGER published_fixture_no_update BEFORE UPDATE ON published_fixture_revisions
BEGIN SELECT RAISE(ABORT, 'Fixture history is immutable'); END;
CREATE TRIGGER published_fixture_no_delete BEFORE DELETE ON published_fixture_revisions
BEGIN SELECT RAISE(ABORT, 'Fixture history is immutable'); END;
