ALTER TABLE event_games ADD COLUMN primary_metric TEXT
 CHECK (primary_metric IS NULL OR primary_metric IN (
  'damage','kills','base_xp','warships_damaged','spotting_damage','potential_damage',
  'warships_spotted','squadrons_spotted','objective_points','key_area_defense',
  'fires','incapacitated','aircraft_damage','artillery_hits','artillery_damage',
  'he_hits','he_damage','ap_hits','ap_damage'
 ));

UPDATE event_games SET primary_metric=score_kind WHERE score_kind IN ('damage','kills');

CREATE TRIGGER trg_event_games_primary_metric_insert
BEFORE INSERT ON event_games
WHEN (NEW.score_kind IN ('damage','kills') AND (NEW.primary_metric IS NULL OR
      (NEW.score_kind='kills' AND NEW.primary_metric<>'kills') OR
      (NEW.score_kind='damage' AND NEW.primary_metric='kills')))
  OR (NEW.score_kind IN ('race','grand') AND NEW.primary_metric IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'event game formula and primary metric do not match'); END;

CREATE TRIGGER trg_event_games_primary_metric_update
BEFORE UPDATE OF score_kind,primary_metric ON event_games
WHEN (NEW.score_kind IN ('damage','kills') AND (NEW.primary_metric IS NULL OR
      (NEW.score_kind='kills' AND NEW.primary_metric<>'kills') OR
      (NEW.score_kind='damage' AND NEW.primary_metric='kills')))
  OR (NEW.score_kind IN ('race','grand') AND NEW.primary_metric IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'event game formula and primary metric do not match'); END;

CREATE TRIGGER trg_event_games_primary_metric_night_insert
BEFORE INSERT ON event_games
WHEN NEW.scoring_night_key IS NOT NULL AND EXISTS (
 SELECT 1 FROM event_games existing
 WHERE existing.event_id=NEW.event_id AND existing.scoring_night_key=NEW.scoring_night_key
   AND COALESCE(existing.primary_metric,existing.score_kind)<>COALESCE(NEW.primary_metric,NEW.score_kind)
)
BEGIN SELECT RAISE(ABORT,'one primary metric is required for every game in a scoring night'); END;

CREATE TRIGGER trg_event_games_primary_metric_night_update
BEFORE UPDATE OF scoring_night_key,score_kind,primary_metric ON event_games
WHEN NEW.scoring_night_key IS NOT NULL AND EXISTS (
 SELECT 1 FROM event_games existing
 WHERE existing.event_id=NEW.event_id AND existing.game_id<>NEW.game_id AND existing.scoring_night_key=NEW.scoring_night_key
   AND COALESCE(existing.primary_metric,existing.score_kind)<>COALESCE(NEW.primary_metric,NEW.score_kind)
)
BEGIN SELECT RAISE(ABORT,'one primary metric is required for every game in a scoring night'); END;
