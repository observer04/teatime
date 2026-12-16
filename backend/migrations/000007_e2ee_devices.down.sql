DROP TRIGGER IF EXISTS messages_encryption_guard ON messages;
DROP FUNCTION IF EXISTS enforce_teatime_message_encryption();
ALTER TABLE messages DROP CONSTRAINT IF EXISTS messages_encryption_version_check;
ALTER TABLE messages DROP COLUMN IF EXISTS encryption_version;
DROP TABLE IF EXISTS user_devices;
