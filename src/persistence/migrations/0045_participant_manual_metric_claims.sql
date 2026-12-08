CREATE TABLE participant_manual_metric_claims (
  claim_id TEXT PRIMARY KEY NOT NULL,
  event_id TEXT NOT NULL,
  participant_id TEXT NOT NULL,
  submission_id TEXT NOT NULL,
  metric_code TEXT NOT NULL CHECK (metric_code IN (
    'damage_received','warships_damaged','spotting_damage','potential_damage','warships_spotted','squadrons_spotted',
    'capture_points','defense_points','objective_points','key_area_defense','points_deduction','fires','incapacitated',
    'aircraft_lost','aircraft_damage','artillery_hits','artillery_damage','he_hits','he_damage','ap_hits','ap_damage',
    'battle_duration','time_spent_in_battle','distance_traveled'
  )),
  value_json TEXT NOT NULL CHECK (json_valid(value_json)),
  unit TEXT NOT NULL CHECK (unit IN ('damage','ships','squadrons','points_pair','points','fires','aircraft','hits','seconds','kilometers')),
  source_kind TEXT NOT NULL CHECK (source_kind = 'participant_entered_claim'),
  evidence_state TEXT NOT NULL CHECK (evidence_state IN ('self_reported_unverified','pending_required_screenshot')),
  actor_identity TEXT NOT NULL CHECK (length(actor_identity) BETWEEN 17 AND 24 AND actor_identity NOT GLOB '*[^0-9]*'),
  reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 500),
  request_id TEXT NOT NULL CHECK (length(request_id) = 36 AND substr(request_id, 1, 4) = 'act_' AND substr(request_id, 5) NOT GLOB '*[^A-Fa-f0-9]*'),
  idempotency_key TEXT NOT NULL CHECK (length(trim(idempotency_key)) BETWEEN 16 AND 100),
  request_hash TEXT NOT NULL CHECK (length(request_hash) = 64 AND request_hash NOT GLOB '*[^a-f0-9]*'),
  entered_at TEXT NOT NULL,
  UNIQUE (event_id, participant_id, submission_id, metric_code, idempotency_key),
  FOREIGN KEY (event_id, participant_id) REFERENCES event_participants(event_id, participant_id) ON DELETE RESTRICT,
  FOREIGN KEY (submission_id) REFERENCES submissions(submission_id) ON DELETE RESTRICT
) STRICT;

CREATE INDEX idx_manual_metric_claims_submission_time ON participant_manual_metric_claims(submission_id, metric_code, entered_at DESC);
CREATE INDEX idx_manual_metric_claims_event_time ON participant_manual_metric_claims(event_id, entered_at DESC);

CREATE TABLE participant_manual_metric_claim_reviews (
  claim_id TEXT PRIMARY KEY NOT NULL,
  review_state TEXT NOT NULL CHECK (review_state IN ('accepted_supplemental','rejected')),
  reviewer_identity TEXT NOT NULL CHECK (length(reviewer_identity) BETWEEN 17 AND 24 AND reviewer_identity NOT GLOB '*[^0-9]*'),
  reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 500),
  reviewed_at TEXT NOT NULL,
  FOREIGN KEY (claim_id) REFERENCES participant_manual_metric_claims(claim_id) ON DELETE RESTRICT
) STRICT;
CREATE INDEX idx_manual_metric_claim_reviews_state_time ON participant_manual_metric_claim_reviews(review_state, reviewed_at DESC);
