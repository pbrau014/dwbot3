ALTER TABLE provider_requests
  ADD COLUMN original_sha256 TEXT CHECK (
    original_sha256 IS NULL OR (length(original_sha256) = 64 AND original_sha256 NOT GLOB '*[^a-f0-9]*')
  );

ALTER TABLE provider_requests
  ADD COLUMN upload_sha256 TEXT CHECK (
    upload_sha256 IS NULL OR (length(upload_sha256) = 64 AND upload_sha256 NOT GLOB '*[^a-f0-9]*')
  );
