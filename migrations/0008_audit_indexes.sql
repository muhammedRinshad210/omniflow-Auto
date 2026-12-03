-- ==============================================================================
-- OMNIFLOW D1 DATABASE MIGRATION: 0008_audit_indexes.sql
-- Description: Additional composite indexes identified by EXPLAIN QUERY PLAN audit
--              so every D1 query avoids full table scans (SCAN).
-- ==============================================================================

CREATE INDEX IF NOT EXISTS idx_conversations_tenant_contact
  ON conversations(tenant_id, contact_id);

CREATE INDEX IF NOT EXISTS idx_contacts_tenant_created
  ON contacts(tenant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_users_role
  ON users(role);

CREATE INDEX IF NOT EXISTS idx_tenants_demo_created
  ON tenants(is_demo, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_channel_connections_tenant_created
  ON channel_connections(tenant_id, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_automation_rules_tenant_priority
  ON automation_rules(tenant_id, priority DESC, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_messages_handover_lookup
  ON messages(tenant_id, conversation_id, sender_type, created_at DESC);
