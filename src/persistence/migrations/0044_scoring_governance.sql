ALTER TABLE event_games ADD COLUMN scoring_night_key TEXT
 CHECK (scoring_night_key IS NULL OR length(trim(scoring_night_key)) BETWEEN 1 AND 80);

ALTER TABLE event_games ADD COLUMN tournament_phase TEXT NOT NULL DEFAULT 'single_event'
 CHECK (tournament_phase IN ('pilot','single_event','regular_season','postseason','final_grand_yolo','custom'));

CREATE INDEX idx_event_games_scoring_night
 ON event_games(event_id,scoring_night_key,score_kind);

CREATE TRIGGER trg_event_games_scoring_night_formula_insert
BEFORE INSERT ON event_games
WHEN NEW.scoring_night_key IS NOT NULL AND EXISTS (
 SELECT 1 FROM event_games existing
 WHERE existing.event_id=NEW.event_id
   AND existing.scoring_night_key=NEW.scoring_night_key
   AND existing.score_kind<>NEW.score_kind
)
BEGIN SELECT RAISE(ABORT,'one scoring formula is required for every game in a scoring night'); END;

CREATE TRIGGER trg_event_games_scoring_phase_insert
BEFORE INSERT ON event_games
WHEN (NEW.score_kind='grand' AND NEW.tournament_phase<>'final_grand_yolo')
 OR (NEW.score_kind<>'grand' AND NEW.tournament_phase='final_grand_yolo')
BEGIN SELECT RAISE(ABORT,'Grand formula is reserved for the final Grand YOLO phase'); END;

CREATE TRIGGER trg_event_games_scoring_night_formula_update
BEFORE UPDATE OF scoring_night_key,score_kind ON event_games
WHEN NEW.scoring_night_key IS NOT NULL AND EXISTS (
 SELECT 1 FROM event_games existing
 WHERE existing.event_id=NEW.event_id
   AND existing.game_id<>NEW.game_id
   AND existing.scoring_night_key=NEW.scoring_night_key
   AND existing.score_kind<>NEW.score_kind
)
BEGIN SELECT RAISE(ABORT,'one scoring formula is required for every game in a scoring night'); END;

CREATE TRIGGER trg_event_games_scoring_phase_update
BEFORE UPDATE OF tournament_phase,score_kind ON event_games
WHEN (NEW.score_kind='grand' AND NEW.tournament_phase<>'final_grand_yolo')
 OR (NEW.score_kind<>'grand' AND NEW.tournament_phase='final_grand_yolo')
BEGIN SELECT RAISE(ABORT,'Grand formula is reserved for the final Grand YOLO phase'); END;
