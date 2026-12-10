CREATE TABLE event_schedule_items (
  schedule_item_id TEXT PRIMARY KEY NOT NULL,
  event_id TEXT NOT NULL,
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 160),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 1000),
  starts_at TEXT NOT NULL,
  ends_at TEXT,
  event_timezone TEXT NOT NULL,
  display_order INTEGER NOT NULL DEFAULT 0,
  visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'administrator')),
  status TEXT NOT NULL CHECK (status IN ('scheduled', 'active', 'completed', 'cancelled')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (ends_at IS NULL OR ends_at >= starts_at),
  FOREIGN KEY (event_id) REFERENCES events(event_id) ON DELETE RESTRICT
) STRICT;

CREATE INDEX idx_event_schedule_public_order ON event_schedule_items(event_id, visibility, status, starts_at, display_order);

CREATE TABLE participant_feed_targets (
  event_id TEXT PRIMARY KEY NOT NULL,
  endpoint TEXT NOT NULL CHECK (length(trim(endpoint)) BETWEEN 1 AND 500),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  source_version INTEGER NOT NULL DEFAULT 0 CHECK (source_version >= 0),
  published_version INTEGER NOT NULL DEFAULT 0 CHECK (published_version >= 0),
  status TEXT NOT NULL DEFAULT 'disabled' CHECK (status IN ('disabled', 'ready', 'pending', 'published', 'failed', 'stale')),
  last_published_at TEXT,
  last_error_code TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (event_id) REFERENCES events(event_id) ON DELETE RESTRICT
) STRICT;

CREATE TABLE participant_feed_outbox (
  feed_job_id TEXT PRIMARY KEY NOT NULL,
  event_id TEXT NOT NULL,
  source_version INTEGER NOT NULL CHECK (source_version > 0),
  idempotency_key TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL CHECK (state IN ('queued', 'processing', 'retry', 'sent', 'failed', 'superseded')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  next_attempt_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  completed_at TEXT,
  projection_sha256 TEXT CHECK (projection_sha256 IS NULL OR (length(projection_sha256) = 64 AND projection_sha256 NOT GLOB '*[^a-f0-9]*')),
  redacted_error_code TEXT,
  FOREIGN KEY (event_id) REFERENCES events(event_id) ON DELETE RESTRICT,
  UNIQUE (event_id, source_version)
) STRICT;

CREATE INDEX idx_participant_feed_due ON participant_feed_outbox(state, next_attempt_at, created_at);
CREATE INDEX idx_participant_feed_event ON participant_feed_outbox(event_id, source_version, state);

CREATE TABLE discord_publications (
  publication_id TEXT PRIMARY KEY NOT NULL,
  event_id TEXT NOT NULL,
  channel_id TEXT NOT NULL CHECK (length(channel_id) BETWEEN 17 AND 24 AND channel_id NOT GLOB '*[^0-9]*'),
  message_id TEXT CHECK (message_id IS NULL OR (length(message_id) BETWEEN 17 AND 24 AND message_id NOT GLOB '*[^0-9]*')),
  purpose TEXT NOT NULL CHECK (purpose IN ('participant_hub', 'status', 'standings', 'schedule', 'announcement', 'admin_operations')),
  visibility TEXT NOT NULL CHECK (visibility IN ('public', 'administrator')),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  source_version INTEGER NOT NULL DEFAULT 0 CHECK (source_version >= 0),
  published_version INTEGER NOT NULL DEFAULT 0 CHECK (published_version >= 0),
  content_sha256 TEXT CHECK (content_sha256 IS NULL OR (length(content_sha256) = 64 AND content_sha256 NOT GLOB '*[^a-f0-9]*')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'published', 'failed', 'stale', 'disabled')),
  last_published_at TEXT,
  last_error_code TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (event_id, channel_id, purpose),
  FOREIGN KEY (event_id) REFERENCES events(event_id) ON DELETE RESTRICT
) STRICT;

CREATE TABLE discord_publication_outbox (
  outbox_id TEXT PRIMARY KEY NOT NULL,
  publication_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  source_version INTEGER NOT NULL CHECK (source_version > 0),
  idempotency_key TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL CHECK (state IN ('queued', 'processing', 'retry', 'sent', 'failed', 'superseded')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  next_attempt_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  completed_at TEXT,
  projection_sha256 TEXT CHECK (projection_sha256 IS NULL OR (length(projection_sha256) = 64 AND projection_sha256 NOT GLOB '*[^a-f0-9]*')),
  redacted_error_code TEXT,
  UNIQUE (publication_id, source_version),
  FOREIGN KEY (publication_id) REFERENCES discord_publications(publication_id) ON DELETE RESTRICT,
  FOREIGN KEY (event_id) REFERENCES events(event_id) ON DELETE RESTRICT
) STRICT;

CREATE INDEX idx_discord_publication_due ON discord_publication_outbox(state, next_attempt_at, created_at);
CREATE INDEX idx_discord_publication_event ON discord_publication_outbox(event_id, source_version, state);

CREATE TRIGGER trg_feed_score_result_insert AFTER INSERT ON score_results
BEGIN
  UPDATE participant_feed_outbox SET state = 'superseded', completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE event_id = NEW.event_id AND state IN ('queued', 'retry');
  UPDATE participant_feed_targets SET source_version = source_version + 1, status = 'pending', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE event_id = NEW.event_id AND enabled = 1;
  INSERT OR IGNORE INTO participant_feed_outbox (feed_job_id, event_id, source_version, idempotency_key, state, attempt_count, next_attempt_at, created_at)
    SELECT lower(hex(randomblob(16))), event_id, source_version, event_id || ':' || source_version, 'queued', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM participant_feed_targets WHERE event_id = NEW.event_id AND enabled = 1;
END;

CREATE TRIGGER trg_feed_event_update AFTER UPDATE ON events
BEGIN
  UPDATE participant_feed_outbox SET state = 'superseded', completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE event_id = NEW.event_id AND state IN ('queued', 'retry');
  UPDATE participant_feed_targets SET source_version = source_version + 1, status = 'pending', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE event_id = NEW.event_id AND enabled = 1;
  INSERT OR IGNORE INTO participant_feed_outbox (feed_job_id, event_id, source_version, idempotency_key, state, attempt_count, next_attempt_at, created_at)
    SELECT lower(hex(randomblob(16))), event_id, source_version, event_id || ':' || source_version, 'queued', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM participant_feed_targets WHERE event_id = NEW.event_id AND enabled = 1;
END;

CREATE TRIGGER trg_feed_roster_insert AFTER INSERT ON event_participants
BEGIN
  UPDATE participant_feed_outbox SET state = 'superseded', completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE event_id = NEW.event_id AND state IN ('queued', 'retry');
  UPDATE participant_feed_targets SET source_version = source_version + 1, status = 'pending', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE event_id = NEW.event_id AND enabled = 1;
  INSERT OR IGNORE INTO participant_feed_outbox (feed_job_id, event_id, source_version, idempotency_key, state, attempt_count, next_attempt_at, created_at)
    SELECT lower(hex(randomblob(16))), event_id, source_version, event_id || ':' || source_version, 'queued', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM participant_feed_targets WHERE event_id = NEW.event_id AND enabled = 1;
END;

CREATE TRIGGER trg_feed_roster_update AFTER UPDATE ON event_participants
BEGIN
  UPDATE participant_feed_outbox SET state = 'superseded', completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE event_id = NEW.event_id AND state IN ('queued', 'retry');
  UPDATE participant_feed_targets SET source_version = source_version + 1, status = 'pending', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE event_id = NEW.event_id AND enabled = 1;
  INSERT OR IGNORE INTO participant_feed_outbox (feed_job_id, event_id, source_version, idempotency_key, state, attempt_count, next_attempt_at, created_at)
    SELECT lower(hex(randomblob(16))), event_id, source_version, event_id || ':' || source_version, 'queued', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM participant_feed_targets WHERE event_id = NEW.event_id AND enabled = 1;
END;

CREATE TRIGGER trg_feed_schedule_insert AFTER INSERT ON event_schedule_items
BEGIN
  UPDATE participant_feed_outbox SET state = 'superseded', completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE event_id = NEW.event_id AND state IN ('queued', 'retry');
  UPDATE participant_feed_targets SET source_version = source_version + 1, status = 'pending', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE event_id = NEW.event_id AND enabled = 1;
  INSERT OR IGNORE INTO participant_feed_outbox (feed_job_id, event_id, source_version, idempotency_key, state, attempt_count, next_attempt_at, created_at)
    SELECT lower(hex(randomblob(16))), event_id, source_version, event_id || ':' || source_version, 'queued', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM participant_feed_targets WHERE event_id = NEW.event_id AND enabled = 1;
END;

CREATE TRIGGER trg_feed_schedule_update AFTER UPDATE ON event_schedule_items
BEGIN
  UPDATE participant_feed_outbox SET state = 'superseded', completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE event_id = NEW.event_id AND state IN ('queued', 'retry');
  UPDATE participant_feed_targets SET source_version = source_version + 1, status = 'pending', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE event_id = NEW.event_id AND enabled = 1;
  INSERT OR IGNORE INTO participant_feed_outbox (feed_job_id, event_id, source_version, idempotency_key, state, attempt_count, next_attempt_at, created_at)
    SELECT lower(hex(randomblob(16))), event_id, source_version, event_id || ':' || source_version, 'queued', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM participant_feed_targets WHERE event_id = NEW.event_id AND enabled = 1;
END;

CREATE TRIGGER trg_feed_schedule_delete AFTER DELETE ON event_schedule_items
BEGIN
  UPDATE participant_feed_outbox SET state = 'superseded', completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE event_id = OLD.event_id AND state IN ('queued', 'retry');
  UPDATE participant_feed_targets SET source_version = source_version + 1, status = 'pending', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE event_id = OLD.event_id AND enabled = 1;
  INSERT OR IGNORE INTO participant_feed_outbox (feed_job_id, event_id, source_version, idempotency_key, state, attempt_count, next_attempt_at, created_at)
    SELECT lower(hex(randomblob(16))), event_id, source_version, event_id || ':' || source_version, 'queued', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM participant_feed_targets WHERE event_id = OLD.event_id AND enabled = 1;
END;

CREATE TRIGGER trg_discord_score_result_insert AFTER INSERT ON score_results
BEGIN
  UPDATE discord_publication_outbox SET state = 'superseded', completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE publication_id IN (SELECT publication_id FROM discord_publications WHERE event_id = NEW.event_id AND enabled = 1) AND state IN ('queued', 'retry');
  UPDATE discord_publications SET source_version = source_version + 1, status = 'pending', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE event_id = NEW.event_id AND enabled = 1;
  INSERT OR IGNORE INTO discord_publication_outbox (outbox_id, publication_id, event_id, source_version, idempotency_key, state, attempt_count, next_attempt_at, created_at)
    SELECT lower(hex(randomblob(16))), publication_id, event_id, source_version, publication_id || ':' || source_version, 'queued', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM discord_publications WHERE event_id = NEW.event_id AND enabled = 1;
END;

CREATE TRIGGER trg_discord_event_update AFTER UPDATE ON events
BEGIN
  UPDATE discord_publication_outbox SET state = 'superseded', completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE publication_id IN (SELECT publication_id FROM discord_publications WHERE event_id = NEW.event_id AND enabled = 1) AND state IN ('queued', 'retry');
  UPDATE discord_publications SET source_version = source_version + 1, status = 'pending', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE event_id = NEW.event_id AND enabled = 1;
  INSERT OR IGNORE INTO discord_publication_outbox (outbox_id, publication_id, event_id, source_version, idempotency_key, state, attempt_count, next_attempt_at, created_at)
    SELECT lower(hex(randomblob(16))), publication_id, event_id, source_version, publication_id || ':' || source_version, 'queued', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM discord_publications WHERE event_id = NEW.event_id AND enabled = 1;
END;

CREATE TRIGGER trg_discord_roster_insert AFTER INSERT ON event_participants
BEGIN
  UPDATE discord_publication_outbox SET state = 'superseded', completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE publication_id IN (SELECT publication_id FROM discord_publications WHERE event_id = NEW.event_id AND enabled = 1) AND state IN ('queued', 'retry');
  UPDATE discord_publications SET source_version = source_version + 1, status = 'pending', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE event_id = NEW.event_id AND enabled = 1;
  INSERT OR IGNORE INTO discord_publication_outbox (outbox_id, publication_id, event_id, source_version, idempotency_key, state, attempt_count, next_attempt_at, created_at)
    SELECT lower(hex(randomblob(16))), publication_id, event_id, source_version, publication_id || ':' || source_version, 'queued', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM discord_publications WHERE event_id = NEW.event_id AND enabled = 1;
END;

CREATE TRIGGER trg_discord_roster_update AFTER UPDATE ON event_participants
BEGIN
  UPDATE discord_publication_outbox SET state = 'superseded', completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE publication_id IN (SELECT publication_id FROM discord_publications WHERE event_id = NEW.event_id AND enabled = 1) AND state IN ('queued', 'retry');
  UPDATE discord_publications SET source_version = source_version + 1, status = 'pending', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE event_id = NEW.event_id AND enabled = 1;
  INSERT OR IGNORE INTO discord_publication_outbox (outbox_id, publication_id, event_id, source_version, idempotency_key, state, attempt_count, next_attempt_at, created_at)
    SELECT lower(hex(randomblob(16))), publication_id, event_id, source_version, publication_id || ':' || source_version, 'queued', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM discord_publications WHERE event_id = NEW.event_id AND enabled = 1;
END;

CREATE TRIGGER trg_discord_schedule_insert AFTER INSERT ON event_schedule_items
BEGIN
  UPDATE discord_publication_outbox SET state = 'superseded', completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE publication_id IN (SELECT publication_id FROM discord_publications WHERE event_id = NEW.event_id AND enabled = 1) AND state IN ('queued', 'retry');
  UPDATE discord_publications SET source_version = source_version + 1, status = 'pending', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE event_id = NEW.event_id AND enabled = 1;
  INSERT OR IGNORE INTO discord_publication_outbox (outbox_id, publication_id, event_id, source_version, idempotency_key, state, attempt_count, next_attempt_at, created_at)
    SELECT lower(hex(randomblob(16))), publication_id, event_id, source_version, publication_id || ':' || source_version, 'queued', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM discord_publications WHERE event_id = NEW.event_id AND enabled = 1;
END;

CREATE TRIGGER trg_discord_schedule_update AFTER UPDATE ON event_schedule_items
BEGIN
  UPDATE discord_publication_outbox SET state = 'superseded', completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE publication_id IN (SELECT publication_id FROM discord_publications WHERE event_id = NEW.event_id AND enabled = 1) AND state IN ('queued', 'retry');
  UPDATE discord_publications SET source_version = source_version + 1, status = 'pending', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE event_id = NEW.event_id AND enabled = 1;
  INSERT OR IGNORE INTO discord_publication_outbox (outbox_id, publication_id, event_id, source_version, idempotency_key, state, attempt_count, next_attempt_at, created_at)
    SELECT lower(hex(randomblob(16))), publication_id, event_id, source_version, publication_id || ':' || source_version, 'queued', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM discord_publications WHERE event_id = NEW.event_id AND enabled = 1;
END;

CREATE TRIGGER trg_discord_schedule_delete AFTER DELETE ON event_schedule_items
BEGIN
  UPDATE discord_publication_outbox SET state = 'superseded', completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE publication_id IN (SELECT publication_id FROM discord_publications WHERE event_id = OLD.event_id AND enabled = 1) AND state IN ('queued', 'retry');
  UPDATE discord_publications SET source_version = source_version + 1, status = 'pending', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE event_id = OLD.event_id AND enabled = 1;
  INSERT OR IGNORE INTO discord_publication_outbox (outbox_id, publication_id, event_id, source_version, idempotency_key, state, attempt_count, next_attempt_at, created_at)
    SELECT lower(hex(randomblob(16))), publication_id, event_id, source_version, publication_id || ':' || source_version, 'queued', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM discord_publications WHERE event_id = OLD.event_id AND enabled = 1;
END;

CREATE TRIGGER trg_feed_participant_update AFTER UPDATE ON participants
BEGIN
  UPDATE participant_feed_outbox SET state = 'superseded', completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE event_id IN (SELECT event_id FROM event_participants WHERE participant_id = NEW.participant_id) AND state IN ('queued', 'retry');
  UPDATE participant_feed_targets SET source_version = source_version + 1, status = 'pending', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE enabled = 1 AND event_id IN (SELECT event_id FROM event_participants WHERE participant_id = NEW.participant_id);
  INSERT OR IGNORE INTO participant_feed_outbox (feed_job_id, event_id, source_version, idempotency_key, state, attempt_count, next_attempt_at, created_at)
    SELECT lower(hex(randomblob(16))), event_id, source_version, event_id || ':' || source_version, 'queued', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM participant_feed_targets WHERE enabled = 1 AND event_id IN (SELECT event_id FROM event_participants WHERE participant_id = NEW.participant_id);
  UPDATE discord_publication_outbox SET state = 'superseded', completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE publication_id IN (SELECT publication_id FROM discord_publications WHERE enabled = 1 AND event_id IN (SELECT event_id FROM event_participants WHERE participant_id = NEW.participant_id)) AND state IN ('queued', 'retry');
  UPDATE discord_publications SET source_version = source_version + 1, status = 'pending', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE enabled = 1 AND event_id IN (SELECT event_id FROM event_participants WHERE participant_id = NEW.participant_id);
  INSERT OR IGNORE INTO discord_publication_outbox (outbox_id, publication_id, event_id, source_version, idempotency_key, state, attempt_count, next_attempt_at, created_at)
    SELECT lower(hex(randomblob(16))), publication_id, event_id, source_version, publication_id || ':' || source_version, 'queued', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM discord_publications WHERE enabled = 1 AND event_id IN (SELECT event_id FROM event_participants WHERE participant_id = NEW.participant_id);
END;

CREATE TRIGGER trg_feed_roster_delete AFTER DELETE ON event_participants
BEGIN
  UPDATE participant_feed_outbox SET state = 'superseded', completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE event_id = OLD.event_id AND state IN ('queued', 'retry');
  UPDATE participant_feed_targets SET source_version = source_version + 1, status = 'pending', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE event_id = OLD.event_id AND enabled = 1;
  INSERT OR IGNORE INTO participant_feed_outbox (feed_job_id, event_id, source_version, idempotency_key, state, attempt_count, next_attempt_at, created_at)
    SELECT lower(hex(randomblob(16))), event_id, source_version, event_id || ':' || source_version, 'queued', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM participant_feed_targets WHERE event_id = OLD.event_id AND enabled = 1;
  UPDATE discord_publication_outbox SET state = 'superseded', completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE publication_id IN (SELECT publication_id FROM discord_publications WHERE event_id = OLD.event_id AND enabled = 1) AND state IN ('queued', 'retry');
  UPDATE discord_publications SET source_version = source_version + 1, status = 'pending', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE event_id = OLD.event_id AND enabled = 1;
  INSERT OR IGNORE INTO discord_publication_outbox (outbox_id, publication_id, event_id, source_version, idempotency_key, state, attempt_count, next_attempt_at, created_at)
    SELECT lower(hex(randomblob(16))), publication_id, event_id, source_version, publication_id || ':' || source_version, 'queued', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM discord_publications WHERE event_id = OLD.event_id AND enabled = 1;
END;

CREATE TRIGGER trg_feed_submission_status_update AFTER UPDATE OF status ON submissions
BEGIN
  UPDATE participant_feed_outbox SET state = 'superseded', completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE event_id = NEW.event_id AND state IN ('queued', 'retry');
  UPDATE participant_feed_targets SET source_version = source_version + 1, status = 'pending', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE event_id = NEW.event_id AND enabled = 1;
  INSERT OR IGNORE INTO participant_feed_outbox (feed_job_id, event_id, source_version, idempotency_key, state, attempt_count, next_attempt_at, created_at)
    SELECT lower(hex(randomblob(16))), event_id, source_version, event_id || ':' || source_version, 'queued', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM participant_feed_targets WHERE event_id = NEW.event_id AND enabled = 1;
  UPDATE discord_publication_outbox SET state = 'superseded', completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE publication_id IN (SELECT publication_id FROM discord_publications WHERE event_id = NEW.event_id AND enabled = 1) AND state IN ('queued', 'retry');
  UPDATE discord_publications SET source_version = source_version + 1, status = 'pending', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE event_id = NEW.event_id AND enabled = 1;
  INSERT OR IGNORE INTO discord_publication_outbox (outbox_id, publication_id, event_id, source_version, idempotency_key, state, attempt_count, next_attempt_at, created_at)
    SELECT lower(hex(randomblob(16))), publication_id, event_id, source_version, publication_id || ':' || source_version, 'queued', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM discord_publications WHERE event_id = NEW.event_id AND enabled = 1;
END;

