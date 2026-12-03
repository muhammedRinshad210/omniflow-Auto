import type { D1Database } from '@cloudflare/workers-types';
import { decryptAesGcm, isValidEncryptionKey } from './crypto.ts';
import { resolvePrimaryTenant } from './auth.ts';
import type { Env } from '../types/env.ts';

export const APP_CREDENTIALS_CACHE_TTL_MS = 60_000;

interface CachedD1AppSecrets {
  metaAppId: string;
  appSecret: string | null;
  verifyToken: string | null;
  expiresAt: number;
}

const appSecretsCache = new Map<string, CachedD1AppSecrets>();

export function invalidateAppCredentialsCache(tenantId: string): void {
  appSecretsCache.delete(tenantId);
}

export function clearAppCredentialsCache(): void {
  appSecretsCache.clear();
}

export interface ResolvedWebhookSecrets {
  tenantId: string | null;
  appSecret: string | null;
  verifyToken: string | null;
  fromD1: boolean;
  cacheHit: boolean;
}

/**
 * Loads Meta App Secret and Webhook Verify Token from D1 (decrypted via AES-256-GCM)
 * for the default tenant, caching the decrypted values in module memory for 60 seconds
 * to stay within Workers Free Tier CPU and D1 read budgets.
 * Falls back to Worker env secrets (META_APP_SECRET, META_WEBHOOK_VERIFY_TOKEN).
 */
export async function resolveWebhookSecrets(
  db: D1Database,
  env: Env,
  explicitTenantId?: string
): Promise<ResolvedWebhookSecrets> {
  let tenantId: string | null = explicitTenantId || null;
  if (!tenantId) {
    try {
      const tenant = await resolvePrimaryTenant(db, env.DEFAULT_TENANT_ID);
      tenantId = tenant?.id || null;
    } catch {
      tenantId = env.DEFAULT_TENANT_ID || null;
    }
  }

  let d1Secret: string | null = null;
  let d1VerifyToken: string | null = null;
  let cacheHit = false;

  if (tenantId) {
    const now = Date.now();
    const cached = appSecretsCache.get(tenantId);
    if (cached && now < cached.expiresAt) {
      d1Secret = cached.appSecret;
      d1VerifyToken = cached.verifyToken;
      cacheHit = true;
    } else {
      let row: {
        meta_app_id: string;
        encrypted_app_secret: string | null;
        webhook_verify_token: string;
      } | null = null;

      try {
        row = await db
          .prepare(
            `SELECT meta_app_id, encrypted_app_secret, webhook_verify_token
             FROM app_credentials
             WHERE tenant_id = ?
             LIMIT 1`
          )
          .bind(tenantId)
          .first<{
            meta_app_id: string;
            encrypted_app_secret: string | null;
            webhook_verify_token: string;
          }>();
      } catch {
        row = null;
      }

      if (row) {
        if (row.encrypted_app_secret) {
          if (!isValidEncryptionKey(env.ENCRYPTION_KEY)) {
            throw new Error('ENCRYPTION_KEY is missing or invalid while decrypting app_credentials.');
          }
          d1Secret = await decryptAesGcm(row.encrypted_app_secret, env.ENCRYPTION_KEY as string);
        }
        d1VerifyToken = row.webhook_verify_token ? row.webhook_verify_token.trim() : null;
        appSecretsCache.set(tenantId, {
          metaAppId: row.meta_app_id,
          appSecret: d1Secret,
          verifyToken: d1VerifyToken,
          expiresAt: now + APP_CREDENTIALS_CACHE_TTL_MS
        });
      } else {
        appSecretsCache.set(tenantId, {
          metaAppId: '',
          appSecret: null,
          verifyToken: null,
          expiresAt: now + APP_CREDENTIALS_CACHE_TTL_MS
        });
      }
    }
  }

  const appSecret = d1Secret || env.META_APP_SECRET || null;
  const verifyToken = d1VerifyToken || env.META_WEBHOOK_VERIFY_TOKEN || null;

  return {
    tenantId,
    appSecret,
    verifyToken,
    fromD1: Boolean(d1Secret || d1VerifyToken),
    cacheHit
  };
}
