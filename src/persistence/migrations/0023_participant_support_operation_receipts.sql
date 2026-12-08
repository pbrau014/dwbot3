CREATE TABLE participant_action_receipts_replacement (
  action_id TEXT PRIMARY KEY NOT NULL CHECK (length(action_id) = 36 AND substr(action_id, 1, 4) = 'act_' AND substr(action_id, 5) NOT GLOB '*[^A-Fa-f0-9]*'),
  event_id TEXT NOT NULL,
  participant_id TEXT NOT NULL,
  operation_id TEXT NOT NULL CHECK (operation_id IN ('send-tournament-chat', 'submit-support-request')),
  idempotency_key TEXT NOT NULL CHECK (length(trim(idempotency_key)) BETWEEN 16 AND 100),
  request_hash TEXT NOT NULL CHECK (length(request_hash) = 64 AND request_hash NOT GLOB '*[^a-f0-9]*'),
  status TEXT NOT NULL CHECK (status IN ('completed', 'declined')),
  outcome_code TEXT NOT NULL CHECK (outcome_code IN ('posted', 'event_inactive', 'participant_inactive', 'workspace_unavailable', 'not_authorized', 'invalid_request')),
  discord_message_id TEXT UNIQUE CHECK (discord_message_id IS NULL OR (length(discord_message_id) BETWEEN 17 AND 24 AND discord_message_id NOT GLOB '*[^0-9]*')),
  created_at TEXT NOT NULL,
  UNIQUE (event_id, participant_id, operation_id, idempotency_key),
  CHECK ((status = 'completed' AND outcome_code = 'posted' AND discord_message_id IS NOT NULL) OR
         (status = 'declined' AND outcome_code <> 'posted' AND discord_message_id IS NULL)),
  FOREIGN KEY (event_id, participant_id) REFERENCES event_participants(event_id, participant_id) ON DELETE RESTRICT
) STRICT;

INSERT INTO participant_action_receipts_replacement
  (action_id,event_id,participant_id,operation_id,idempotency_key,request_hash,status,outcome_code,discord_message_id,created_at)
SELECT action_id,event_id,participant_id,operation_id,idempotency_key,request_hash,status,outcome_code,discord_message_id,created_at
FROM participant_action_receipts;

DROP TABLE participant_action_receipts;
ALTER TABLE participant_action_receipts_replacement RENAME TO participant_action_receipts;

CREATE INDEX idx_participant_action_receipts_event_time ON participant_action_receipts(event_id, created_at DESC);
CREATE INDEX idx_participant_action_receipts_participant_time ON participant_action_receipts(participant_id, created_at DESC);
