CREATE TABLE release_preferences (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  channel TEXT NOT NULL CHECK (channel IN ('stable','beta'))
) STRICT;
INSERT INTO release_preferences VALUES (1, 'stable');
