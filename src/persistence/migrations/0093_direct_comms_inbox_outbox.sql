CREATE TABLE direct_comms_outbox (
  message_id TEXT PRIMARY KEY,
  sender_device_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  envelope_json TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('PENDING','DELIVERED','PROCESSED','REJECTED')),
  retry_count INTEGER NOT NULL DEFAULT 0 CHECK(retry_count BETWEEN 0 AND 8),
  created_at TEXT NOT NULL,
  next_attempt_at TEXT NOT NULL,
  last_attempt_at TEXT,
  expires_at TEXT NOT NULL,
  UNIQUE(sender_device_id, idempotency_key)
);
CREATE INDEX direct_comms_outbox_ready_idx ON direct_comms_outbox(state, next_attempt_at);

CREATE TABLE direct_comms_inbox (
  message_id TEXT PRIMARY KEY,
  sender_device_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  result_json TEXT,
  received_at TEXT NOT NULL,
  UNIQUE(sender_device_id, idempotency_key)
);

CREATE TABLE direct_comms_enrollment_invites (
  code_digest TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  participant_id TEXT NOT NULL,
  challenge TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 5)
);

CREATE TABLE direct_comms_devices (
  device_id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  participant_id TEXT NOT NULL,
  public_key_pem TEXT NOT NULL,
  key_fingerprint TEXT NOT NULL,
  revoked_at TEXT,
  last_sequence INTEGER NOT NULL DEFAULT -1
);

CREATE TABLE direct_comms_sessions (
  token_digest TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES direct_comms_devices(device_id),
  expires_at INTEGER NOT NULL,
  revoked INTEGER NOT NULL DEFAULT 0 CHECK(revoked IN (0,1))
);

CREATE TABLE direct_comms_invite_issue_times (
  participant_id TEXT NOT NULL,
  issued_at INTEGER NOT NULL
);

CREATE TABLE direct_comms_rotation_challenges (
  device_id TEXT PRIMARY KEY REFERENCES direct_comms_devices(device_id),
  challenge TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE direct_comms_seen_messages (
  device_id TEXT NOT NULL REFERENCES direct_comms_devices(device_id),
  message_id TEXT NOT NULL,
  sequence INTEGER NOT NULL,
  received_at INTEGER NOT NULL,
  PRIMARY KEY(device_id, message_id),
  UNIQUE(device_id, sequence)
);
