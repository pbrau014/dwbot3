ALTER TABLE event_games ADD COLUMN replaces_game_id TEXT REFERENCES event_games(game_id);
CREATE UNIQUE INDEX event_game_replacement ON event_games(replaces_game_id);
