-- Keep the native workbook equation and the selected measurement distinct.
-- An exception to the legacy mapping must be explicit in the same saved night.
DROP TRIGGER trg_event_games_primary_metric_insert;
DROP TRIGGER trg_event_games_primary_metric_update;

CREATE TRIGGER trg_event_games_primary_metric_insert
BEFORE INSERT ON event_games
WHEN (NEW.score_kind IN ('race','grand') AND NEW.primary_metric IS NOT NULL)
  OR (NEW.score_kind IN ('damage','kills') AND NEW.primary_metric IS NULL)
  OR (((NEW.score_kind='kills' AND NEW.primary_metric<>'kills') OR
       (NEW.score_kind='damage' AND NEW.primary_metric='kills'))
      AND NOT EXISTS (
        SELECT 1 FROM event_configuration_versions c,
          json_each(c.configuration_json,'$.rulePackage.metricCollectionPolicy.occurrences') n
        WHERE c.event_configuration_id=NEW.event_configuration_id AND c.event_id=NEW.event_id
          AND json_extract(c.configuration_json,'$.rulePackage.metricCollectionPolicy.scope')='per_occurrence_override'
          AND json_extract(n.value,'$.occurrenceId')=NEW.scoring_night_key
          AND json_extract(n.value,'$.primaryMetric')=NEW.primary_metric
          AND json_extract(n.value,'$.formulaInputs.' || NEW.score_kind)=NEW.primary_metric
          AND json_extract(n.value,'$.effective.' || NEW.primary_metric)='required'
      ))
BEGIN SELECT RAISE(ABORT,'event game formula and primary metric do not match'); END;

CREATE TRIGGER trg_event_games_primary_metric_update
BEFORE UPDATE OF score_kind,primary_metric,event_configuration_id,event_id,scoring_night_key ON event_games
WHEN (NEW.score_kind IN ('race','grand') AND NEW.primary_metric IS NOT NULL)
  OR (NEW.score_kind IN ('damage','kills') AND NEW.primary_metric IS NULL)
  OR (((NEW.score_kind='kills' AND NEW.primary_metric<>'kills') OR
       (NEW.score_kind='damage' AND NEW.primary_metric='kills'))
      AND NOT EXISTS (
        SELECT 1 FROM event_configuration_versions c,
          json_each(c.configuration_json,'$.rulePackage.metricCollectionPolicy.occurrences') n
        WHERE c.event_configuration_id=NEW.event_configuration_id AND c.event_id=NEW.event_id
          AND json_extract(c.configuration_json,'$.rulePackage.metricCollectionPolicy.scope')='per_occurrence_override'
          AND json_extract(n.value,'$.occurrenceId')=NEW.scoring_night_key
          AND json_extract(n.value,'$.primaryMetric')=NEW.primary_metric
          AND json_extract(n.value,'$.formulaInputs.' || NEW.score_kind)=NEW.primary_metric
          AND json_extract(n.value,'$.effective.' || NEW.primary_metric)='required'
      ))
BEGIN SELECT RAISE(ABORT,'event game formula and primary metric do not match'); END;

