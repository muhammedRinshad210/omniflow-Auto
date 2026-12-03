-- ==============================================================================
-- OMNIFLOW D1 DATABASE MIGRATION: 0005_app_credentials.sql
-- Description: App-level Meta credentials (App ID, AES-GCM encrypted App Secret,
--              and server-generated Webhook Verify Token) shared across WhatsApp,
--              Instagram, and Messenger for a tenant.
-- ==============================================================================

CREATE TABLE app_credentials (
    tenant_id TEXT PRIMARY KEY,
    meta_app_id TEXT NOT NULL DEFAULT '',
    encrypted_app_secret TEXT,
    webhook_verify_token TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);
