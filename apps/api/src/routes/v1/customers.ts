import { Hono } from 'hono';
import type { AppHonoEnv } from '../../types/env.ts';
import { computeKeyedLookupHash, isValidLookupHashSecret } from '../../services/crypto.ts';
import { normalizePhoneNumber } from '../../services/masking.ts';
import { VALID_CHANNELS, parsePagination } from '../../services/validators.ts';

export function createCustomersRouter() {
  const router = new Hono<AppHonoEnv>();

  // ------------------------------------------------------------------
  // GET /api/v1/customers?q=&channel=&limit=&offset=
  // Name search + phone search via keyed HMAC lookup hash of normalized input.
  // Never exposes encrypted_platform_sender_id or lookup_hash.
  // ------------------------------------------------------------------
  router.get('/', async (c) => {
    const tenantId = c.get('tenantId');
    const db = c.env.DB;

    const channel = c.req.query('channel');
    if (channel && !(VALID_CHANNELS as readonly string[]).includes(channel)) {
      return c.json({ error: `channel must be one of: ${VALID_CHANNELS.join(', ')}` }, 400);
    }

    const q = (c.req.query('q') || '').trim();
    const { limit, offset } = parsePagination(c.req.query('limit'), c.req.query('offset'), 50, 100);

    const whereClauses: string[] = ['ct.tenant_id = ?'];
    const binds: any[] = [tenantId];

    if (channel) {
      whereClauses.push('ct.channel_type = ?');
      binds.push(channel);
    }

    if (q.length > 0) {
      const normalizedDigits = normalizePhoneNumber(q);
      const namePattern = `%${q.toLowerCase()}%`;

      if (normalizedDigits.length >= 6 && isValidLookupHashSecret(c.env.LOOKUP_HASH_SECRET)) {
        const phoneHash = await computeKeyedLookupHash(normalizedDigits, c.env.LOOKUP_HASH_SECRET as string);
        whereClauses.push("(ct.lookup_hash = ? OR LOWER(COALESCE(ct.display_name, '')) LIKE ?)");
        binds.push(phoneHash, namePattern);
      } else {
        whereClauses.push("LOWER(COALESCE(ct.display_name, '')) LIKE ?");
        binds.push(namePattern);
      }
    }

    binds.push(limit + 1, offset);

    const result = await db
      .prepare(
        `SELECT
           ct.id, ct.channel_type, ct.display_name, ct.phone_number_masked,
           ct.created_at,
           COUNT(DISTINCT conv.id) AS conversation_count,
           MAX(m.created_at) AS last_message_at
         FROM contacts ct
         LEFT JOIN conversations conv ON conv.contact_id = ct.id AND conv.tenant_id = ct.tenant_id
         LEFT JOIN messages m ON m.conversation_id = conv.id AND m.tenant_id = ct.tenant_id
         WHERE ${whereClauses.join(' AND ')}
         GROUP BY ct.id
         ORDER BY ct.created_at DESC
         LIMIT ? OFFSET ?`
      )
      .bind(...binds)
      .all<any>();

    const rows = result.results || [];
    const hasMore = rows.length > limit;
    const customers = hasMore ? rows.slice(0, limit) : rows;

    return c.json({ ok: true, customers, limit, offset, hasMore });
  });

  return router;
}
