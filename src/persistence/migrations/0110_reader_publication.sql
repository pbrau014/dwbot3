-- A signed Reader snapshot is distinct from the appeal clock for the last changed result.
ALTER TABLE reader_result_posts ADD COLUMN snapshot_sha256 TEXT CHECK (snapshot_sha256 IS NULL OR length(snapshot_sha256) = 64);
ALTER TABLE reader_result_posts ADD COLUMN snapshot_at TEXT;
