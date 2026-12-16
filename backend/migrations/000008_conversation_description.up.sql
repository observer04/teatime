-- 000008_conversation_description.up.sql
-- Optional group "about" text shown in the group info panel.
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS description TEXT;
