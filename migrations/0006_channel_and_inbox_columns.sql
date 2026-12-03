-- ==============================================================================
-- OMNIFLOW D1 DATABASE MIGRATION: 0006_channel_and_inbox_columns.sql
-- Description: Additional channel diagnostics/metadata columns and O(1) inbox
--              unread, handover, customer search, and usage metering indexes.
-- ==============================================================================

ALTER TABLE channel_connections ADD COLUMN waba_id TEXT;
ALTER TABLE channel_connections ADD COLUMN display_name TEXT;
ALTER TABLE channel_connections ADD COLUMN display_phone_number TEXT;
ALTER TABLE channel_connections ADD COLUMN token_expires_at TEXT;
ALTER TABLE channel_connections ADD COLUMN last_checked_at TEXT;
ALTER TABLE channel_connections ADD COLUMN last_error_plain TEXT;
ALTER TABLE channel_connections ADD COLUMN webhook_last_received_at TEXT;

CREATE INDEX idx_conversations_unread_nonzero ON conversations(tenant_id, updated_at DESC) WHERE unread_count > 0;
CREATE INDEX idx_conversations_needs_human ON conversations(tenant_id, handover_state, updated_at DESC);
CREATE INDEX idx_contacts_display_name ON contacts(tenant_id, display_name);
CREATE INDEX idx_messages_tenant_created ON messages(tenant_id, created_at);
CREATE INDEX idx_webhook_events_tenant_created ON webhook_events(tenant_id, created_at);
