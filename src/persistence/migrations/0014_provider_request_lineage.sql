ALTER TABLE provider_requests
  ADD COLUMN endpoint_url TEXT CHECK (
    endpoint_url IS NULL OR (
      length(endpoint_url) BETWEEN 9 AND 2048 AND substr(endpoint_url, 1, 8) = 'https://'
    )
  );

ALTER TABLE provider_requests
  ADD COLUMN input_sha256 TEXT CHECK (input_sha256 IS NULL OR (length(input_sha256) = 64 AND input_sha256 NOT GLOB '*[^a-f0-9]*'));

ALTER TABLE provider_requests
  ADD COLUMN response_sha256 TEXT CHECK (response_sha256 IS NULL OR (length(response_sha256) = 64 AND response_sha256 NOT GLOB '*[^a-f0-9]*'));
