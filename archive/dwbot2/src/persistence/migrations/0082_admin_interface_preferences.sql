CREATE TABLE admin_interface_preferences (
  actor_identity TEXT NOT NULL,
  panel TEXT NOT NULL CHECK (panel IN ('health', 'governance', 'submission-quarantine')),
  expanded INTEGER NOT NULL CHECK (expanded IN (0, 1)),
  PRIMARY KEY (actor_identity, panel)
) STRICT;
