-- ==============================================================================
-- OMNIFLOW D1 DATABASE MIGRATION: 0007_channels_human_agent_and_idempotency.sql
-- Description: Instagram login_type + page_id, tenant HUMAN_AGENT tag toggle,
--              and client_request_id idempotency for human-agent replies.
-- ==============================================================================

-- 1. Instagram dual-auth support ('instagram_login' vs 'facebook_login' + linked page_id)
ALTER TABLE channel_connections ADD COLUMN login_type TEXT NOT NULL DEFAULT 'instagram_login' CHECK (login_type IN ('instagram_login', 'facebook_login'));
ALTER TABLE channel_connections ADD COLUMN page_id TEXT;

-- 2. Opt-in 7-day HUMAN_AGENT tag support for Instagram and Messenger staff replies
-- Requires Meta App Review approval for the Human Agent feature before enabling in live mode.
ALTER TABLE tenant_settings ADD COLUMN human_agent_tag_enabled INTEGER NOT NULL DEFAULT 0;

-- 3. Idempotent staff replies via client-supplied request key
ALTER TABLE messages ADD COLUMN client_request_id TEXT;
CREATE UNIQUE INDEX idx_messages_client_request_id ON messages(tenant_id, conversation_id, client_request_id) WHERE client_request_id IS NOT NULL;
