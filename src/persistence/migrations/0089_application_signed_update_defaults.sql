ALTER TABLE application_preferences ADD COLUMN default_signed_update_formats TEXT NOT NULL DEFAULT '["signed_file","signed_text"]'
  CHECK (json_valid(default_signed_update_formats) AND json_type(default_signed_update_formats) = 'array');
ALTER TABLE application_preferences ADD COLUMN default_signed_update_publish_location TEXT NOT NULL DEFAULT 'public_information_channel'
  CHECK (default_signed_update_publish_location IN ('public_information_channel', 'admin_download_manual_share'));
