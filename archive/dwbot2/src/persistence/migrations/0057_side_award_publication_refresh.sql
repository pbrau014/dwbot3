-- A new immutable award version changes the approved participant projection.
-- Publication still requires each separately configured destination to be enabled.
CREATE TRIGGER trg_side_award_definition_feed_refresh AFTER INSERT ON event_side_award_definition_versions
WHEN NEW.public_display_approved=1 OR EXISTS (
  SELECT 1 FROM event_side_award_definition_versions prior
  WHERE prior.award_id=NEW.award_id AND prior.definition_version<NEW.definition_version AND prior.public_display_approved=1
)
BEGIN
  UPDATE participant_feed_outbox SET state='superseded',completed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE event_id=NEW.event_id AND state IN ('queued','retry');
  UPDATE participant_feed_targets SET source_version=source_version+1,status='pending',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE event_id=NEW.event_id AND enabled=1;
  INSERT OR IGNORE INTO participant_feed_outbox(feed_job_id,event_id,source_version,idempotency_key,state,attempt_count,next_attempt_at,created_at)
    SELECT lower(hex(randomblob(16))),event_id,source_version,event_id||':'||source_version,'queued',0,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')
    FROM participant_feed_targets WHERE event_id=NEW.event_id AND enabled=1;
  UPDATE discord_publication_outbox SET state='superseded',completed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE publication_id IN (SELECT publication_id FROM discord_publications WHERE event_id=NEW.event_id AND enabled=1) AND state IN ('queued','retry');
  UPDATE discord_publications SET source_version=source_version+1,status='pending',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE event_id=NEW.event_id AND enabled=1;
  INSERT OR IGNORE INTO discord_publication_outbox(outbox_id,publication_id,event_id,source_version,idempotency_key,state,attempt_count,next_attempt_at,created_at)
    SELECT lower(hex(randomblob(16))),publication_id,event_id,source_version,publication_id||':'||source_version,'queued',0,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')
    FROM discord_publications WHERE event_id=NEW.event_id AND enabled=1;
END;

CREATE TRIGGER trg_side_award_fulfillment_feed_refresh AFTER INSERT ON event_side_award_fulfillment_versions
WHEN EXISTS (
  SELECT 1 FROM event_side_award_definition_versions d
  WHERE d.award_id=NEW.award_id AND d.definition_version=NEW.definition_version AND d.public_display_approved=1
) AND (NEW.public_status_approved=1 OR EXISTS (
  SELECT 1 FROM event_side_award_fulfillment_versions prior
  WHERE prior.award_id=NEW.award_id AND prior.definition_version=NEW.definition_version
    AND prior.fulfillment_version<NEW.fulfillment_version AND prior.public_status_approved=1
))
BEGIN
  UPDATE participant_feed_outbox SET state='superseded',completed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE event_id=NEW.event_id AND state IN ('queued','retry');
  UPDATE participant_feed_targets SET source_version=source_version+1,status='pending',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE event_id=NEW.event_id AND enabled=1;
  INSERT OR IGNORE INTO participant_feed_outbox(feed_job_id,event_id,source_version,idempotency_key,state,attempt_count,next_attempt_at,created_at)
    SELECT lower(hex(randomblob(16))),event_id,source_version,event_id||':'||source_version,'queued',0,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')
    FROM participant_feed_targets WHERE event_id=NEW.event_id AND enabled=1;
  UPDATE discord_publication_outbox SET state='superseded',completed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE publication_id IN (SELECT publication_id FROM discord_publications WHERE event_id=NEW.event_id AND enabled=1) AND state IN ('queued','retry');
  UPDATE discord_publications SET source_version=source_version+1,status='pending',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE event_id=NEW.event_id AND enabled=1;
  INSERT OR IGNORE INTO discord_publication_outbox(outbox_id,publication_id,event_id,source_version,idempotency_key,state,attempt_count,next_attempt_at,created_at)
    SELECT lower(hex(randomblob(16))),publication_id,event_id,source_version,publication_id||':'||source_version,'queued',0,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')
    FROM discord_publications WHERE event_id=NEW.event_id AND enabled=1;
END;
