ALTER TABLE event_participants ADD COLUMN registration_sequence INTEGER;
CREATE UNIQUE INDEX event_registration_order ON event_participants(event_id, registration_sequence);
CREATE TRIGGER assign_registration_sequence AFTER INSERT ON event_participants
WHEN NEW.registration_sequence IS NULL
BEGIN
  UPDATE event_participants SET registration_sequence = (
    SELECT COALESCE(MAX(registration_sequence), 0) + 1 FROM event_participants WHERE event_id = NEW.event_id
  ) WHERE event_id = NEW.event_id AND participant_id = NEW.participant_id;
END;
