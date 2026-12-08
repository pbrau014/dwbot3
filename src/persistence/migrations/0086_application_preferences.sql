CREATE TABLE application_preferences (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  revision INTEGER NOT NULL CHECK (revision > 0),
  default_timezone TEXT NOT NULL CHECK (length(default_timezone) BETWEEN 1 AND 100)
) STRICT;
