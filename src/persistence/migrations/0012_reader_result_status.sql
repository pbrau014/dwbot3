ALTER TABLE reader_results
  ADD COLUMN result_status TEXT NOT NULL DEFAULT 'succeeded'
  CHECK (result_status IN ('succeeded', 'no_text', 'failed', 'timed_out', 'interrupted', 'unavailable', 'unusable_response'));
