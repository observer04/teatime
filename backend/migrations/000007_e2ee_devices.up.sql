-- Public device identity directory for TeaTime E2EE v1.
-- Private keys never enter this table; they remain on the user's device.
CREATE TABLE IF NOT EXISTS user_devices (
    id UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_name VARCHAR(100) NOT NULL,
    encryption_public_key JSONB NOT NULL,
    signing_public_key JSONB NOT NULL,
    key_fingerprint CHAR(64) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    revoked_at TIMESTAMPTZ,
    CONSTRAINT user_devices_fingerprint_format
        CHECK (key_fingerprint ~ '^[0-9a-f]{64}$')
);

CREATE INDEX IF NOT EXISTS idx_user_devices_active_user
    ON user_devices(user_id, created_at)
    WHERE revoked_at IS NULL;

-- A revoked key may not be smuggled back as a new device ID.
CREATE UNIQUE INDEX IF NOT EXISTS idx_user_devices_user_fingerprint
    ON user_devices(user_id, key_fingerprint);

-- Keep an explicit protocol marker for auditing and migrations. Existing
-- plaintext history remains readable, but every new direct-message row must be
-- a TeaTime encrypted envelope. Groups stay on the existing plaintext path
-- until sender-key group encryption is introduced.
ALTER TABLE messages
    ADD COLUMN IF NOT EXISTS encryption_version SMALLINT NOT NULL DEFAULT 0;

ALTER TABLE messages
    DROP CONSTRAINT IF EXISTS messages_encryption_version_check;
ALTER TABLE messages
    ADD CONSTRAINT messages_encryption_version_check
        CHECK (encryption_version IN (0, 1));

CREATE OR REPLACE FUNCTION enforce_teatime_message_encryption()
RETURNS TRIGGER AS $$
DECLARE
    conversation_kind conversation_type;
BEGIN
    SELECT type INTO conversation_kind
    FROM conversations
    WHERE id = NEW.conversation_id;

    IF conversation_kind = 'dm' THEN
        IF LEFT(NEW.body_text, 4) <> 'TT1.' THEN
            RAISE EXCEPTION 'direct messages require a TeaTime E2EE envelope'
                USING ERRCODE = '23514';
        END IF;
        NEW.encryption_version := 1;
    ELSIF LEFT(NEW.body_text, 4) = 'TT1.' THEN
        NEW.encryption_version := 1;
    ELSE
        NEW.encryption_version := 0;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS messages_encryption_guard ON messages;
CREATE TRIGGER messages_encryption_guard
    BEFORE INSERT OR UPDATE OF body_text, conversation_id
    ON messages
    FOR EACH ROW
    EXECUTE FUNCTION enforce_teatime_message_encryption();
