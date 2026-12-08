-- Existing records retain the original all-ten-required completeness contract.
ALTER TABLE reconciled_records ADD COLUMN required_fields_json TEXT NOT NULL DEFAULT '["result","player","map","mode","battleStart","credits","freeXp","damage","xp","kills"]' CHECK (json_valid(required_fields_json) AND json_type(required_fields_json) = 'array');
