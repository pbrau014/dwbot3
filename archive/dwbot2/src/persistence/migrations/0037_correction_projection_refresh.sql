CREATE TRIGGER trg_feed_reconciled_record_update AFTER UPDATE OF status, selected_at ON reconciled_records
WHEN NEW.status <> OLD.status OR NEW.selected_at <> OLD.selected_at
BEGIN
  UPDATE participant_feed_outbox SET state = 'superseded', completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE event_id = (SELECT event_id FROM submissions WHERE submission_id = NEW.submission_id) AND state IN ('queued', 'retry');
  UPDATE participant_feed_targets SET source_version = source_version + 1, status = 'pending', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE event_id = (SELECT event_id FROM submissions WHERE submission_id = NEW.submission_id) AND enabled = 1;
  INSERT OR IGNORE INTO participant_feed_outbox (feed_job_id, event_id, source_version, idempotency_key, state, attempt_count, next_attempt_at, created_at)
    SELECT lower(hex(randomblob(16))), event_id, source_version, event_id || ':' || source_version, 'queued', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM participant_feed_targets WHERE event_id = (SELECT event_id FROM submissions WHERE submission_id = NEW.submission_id) AND enabled = 1;
END;

CREATE TRIGGER trg_discord_reconciled_record_update AFTER UPDATE OF status, selected_at ON reconciled_records
WHEN NEW.status <> OLD.status OR NEW.selected_at <> OLD.selected_at
BEGIN
  UPDATE discord_publication_outbox SET state = 'superseded', completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE publication_id IN (SELECT publication_id FROM discord_publications WHERE event_id = (SELECT event_id FROM submissions WHERE submission_id = NEW.submission_id) AND enabled = 1) AND state IN ('queued', 'retry');
  UPDATE discord_publications SET source_version = source_version + 1, status = 'pending', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE event_id = (SELECT event_id FROM submissions WHERE submission_id = NEW.submission_id) AND enabled = 1;
  INSERT OR IGNORE INTO discord_publication_outbox (outbox_id, publication_id, event_id, source_version, idempotency_key, state, attempt_count, next_attempt_at, created_at)
    SELECT lower(hex(randomblob(16))), publication_id, event_id, source_version, publication_id || ':' || source_version, 'queued', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM discord_publications WHERE event_id = (SELECT event_id FROM submissions WHERE submission_id = NEW.submission_id) AND enabled = 1;
END;
