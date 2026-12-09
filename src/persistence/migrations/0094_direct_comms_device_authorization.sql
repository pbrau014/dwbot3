ALTER TABLE direct_comms_devices
  ADD COLUMN authorization_state TEXT NOT NULL DEFAULT 'approved'
  CHECK(authorization_state IN ('pending', 'approved', 'suspended', 'revoked'));

UPDATE direct_comms_devices
  SET authorization_state = 'revoked'
  WHERE revoked_at IS NOT NULL;
