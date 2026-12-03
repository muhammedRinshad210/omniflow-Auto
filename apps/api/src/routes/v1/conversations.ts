import { Hono } from 'hono';
import type { AppHonoEnv } from '../../types/env.ts';
import { VALID_CHANNELS, parsePagination } from '../../services/validators.ts';
import { dispatchStaffReply, dispatchWhatsAppTemplate } from '../../services/staffReply.ts';

const VALID_FILTERS = ['all', 'needs_human', 'unread'] as const;

function computeCareWindow(lastCustomerMessageAt: string | null): {
  care_window_expires_at: string | null;
  care_window_open: boolean;
} {
  if (!lastCustomerMessageAt) {
    return { care_window_expires_at: null, care_window_open: false };
  }
  const ms = Date.parse(lastCustomerMessageAt);
  if (isNaN(ms)) {
    return { care_window_expires_at: null, care_window_open: false };
  }
  const expiresMs = ms + 24 * 3600 * 1000;
  return {
    care_window_expires_at: new Date(expiresMs).toISOString(),
    care_window_open: Date.now() <= expiresMs
  };
}

function parseKeysetCursor(raw: string | undefined): { ts: string; id: string } | null {
  if (!raw) return null;
  const idx = raw.lastIndexOf('|');
  if (idx <= 0 || idx === raw.length - 1) return null;
  const ts = raw.slice(0, idx);
  const id = raw.slice(idx + 1);
  if (isNaN(Date.parse(ts))) return null;
  return { ts, id };
}

export function createConversationsRouter() {
  const router = new Hono<AppHonoEnv>();

  // ------------------------------------------------------------------
  // GET /api/v1/conversations?filter=all|needs_human|unread&channel=&cursor=
  // ------------------------------------------------------------------
  router.get('/', async (c) => {
    const tenantId = c.get('tenantId');
    const db = c.env.DB;

    const filter = (c.req.query('filter') || 'all') as string;
    if (!(VALID_FILTERS as readonly string[]).includes(filter)) {
      return c.json({ error: `filter must be one of: ${VALID_FILTERS.join(', ')}` }, 400);
    }

    const channel = c.req.query('channel');
    if (channel && !(VALID_CHANNELS as readonly string[]).includes(channel)) {
      return c.json({ error: `channel must be one of: ${VALID_CHANNELS.join(', ')}` }, 400);
    }

    const { limit } = parsePagination(c.req.query('limit'), undefined, 25, 100);
    const cursorRaw = c.req.query('cursor');
    const cursor = parseKeysetCursor(cursorRaw);
    if (cursorRaw && !cursor) {
      return c.json({ error: 'Invalid pagination cursor' }, 400);
    }

    const whereClauses: string[] = ['conv.tenant_id = ?'];
    const binds: any[] = [tenantId];

    if (filter === 'needs_human') {
      whereClauses.push("conv.handover_state = 'human_requested'");
    } else if (filter === 'unread') {
      whereClauses.push('conv.unread_count > 0');
    }

    if (channel) {
      whereClauses.push('cc.channel_type = ?');
      binds.push(channel);
    }

    if (cursor) {
      whereClauses.push('(conv.updated_at < ? OR (conv.updated_at = ? AND conv.id < ?))');
      binds.push(cursor.ts, cursor.ts, cursor.id);
    }

    binds.push(limit + 1);

    const rowsRes = await db
      .prepare(
        `SELECT
           conv.id, conv.handover_state, conv.last_message_preview, conv.unread_count,
           conv.last_customer_message_at, conv.updated_at,
           cc.channel_type, cc.name AS account_name,
           ct.display_name, ct.phone_number_masked
         FROM conversations conv
         JOIN channel_connections cc ON cc.id = conv.channel_connection_id AND cc.tenant_id = conv.tenant_id
         LEFT JOIN contacts ct ON ct.id = conv.contact_id AND ct.tenant_id = conv.tenant_id
         WHERE ${whereClauses.join(' AND ')}
         ORDER BY conv.updated_at DESC, conv.id DESC
         LIMIT ?`
      )
      .bind(...binds)
      .all<any>();

    const allRows = rowsRes.results || [];
    const hasMore = allRows.length > limit;
    const pageRows = hasMore ? allRows.slice(0, limit) : allRows;

    const conversations = pageRows.map((row) => ({
      ...row,
      ...computeCareWindow(row.last_customer_message_at)
    }));

    const last = pageRows[pageRows.length - 1];
    const nextCursor = hasMore && last ? `${last.updated_at}|${last.id}` : null;

    // Indexed O(1) summary counts for UI badges
    const needsHumanRow = await db
      .prepare("SELECT COUNT(*) AS c FROM conversations WHERE tenant_id = ? AND handover_state = 'human_requested'")
      .bind(tenantId)
      .first<{ c: number }>();

    const unreadRow = await db
      .prepare('SELECT COUNT(*) AS c FROM conversations WHERE tenant_id = ? AND unread_count > 0')
      .bind(tenantId)
      .first<{ c: number }>();

    return c.json({
      ok: true,
      conversations,
      nextCursor,
      hasMore,
      counts: {
        needs_human: Number(needsHumanRow?.c || 0),
        unread: Number(unreadRow?.c || 0)
      }
    });
  });

  // ------------------------------------------------------------------
  // GET /api/v1/conversations/:id/messages?before=
  // ------------------------------------------------------------------
  router.get('/:id/messages', async (c) => {
    const tenantId = c.get('tenantId');
    const conversationId = c.req.param('id');
    const db = c.env.DB;

    const conv = await db
      .prepare('SELECT id, last_customer_message_at, handover_state FROM conversations WHERE id = ? AND tenant_id = ? LIMIT 1')
      .bind(conversationId, tenantId)
      .first<{ id: string; last_customer_message_at: string | null; handover_state: string }>();
    if (!conv) {
      return c.json({ error: 'Conversation not found' }, 404);
    }

    const { limit } = parsePagination(c.req.query('limit'), undefined, 50, 100);
    const beforeRaw = c.req.query('before');

    const whereClauses: string[] = ['tenant_id = ?', 'conversation_id = ?'];
    const binds: any[] = [tenantId, conversationId];

    if (beforeRaw) {
      const composite = parseKeysetCursor(beforeRaw);
      if (composite) {
        whereClauses.push('(created_at < ? OR (created_at = ? AND id < ?))');
        binds.push(composite.ts, composite.ts, composite.id);
      } else if (!isNaN(Date.parse(beforeRaw))) {
        whereClauses.push('created_at < ?');
        binds.push(beforeRaw);
      } else {
        return c.json({ error: 'Invalid before cursor' }, 400);
      }
    }

    binds.push(limit + 1);

    const res = await db
      .prepare(
        `SELECT id, direction, sender_type, message_type, body, delivery_status,
                is_simulated, error_message, created_at
         FROM messages
         WHERE ${whereClauses.join(' AND ')}
         ORDER BY created_at DESC, id DESC
         LIMIT ?`
      )
      .bind(...binds)
      .all<any>();

    const rowsDesc = res.results || [];
    const hasMore = rowsDesc.length > limit;
    const slicedDesc = hasMore ? rowsDesc.slice(0, limit) : rowsDesc;
    const oldest = slicedDesc[slicedDesc.length - 1];
    const nextBefore = hasMore && oldest ? `${oldest.created_at}|${oldest.id}` : null;

    // Return oldest -> newest for chat thread rendering
    const messages = slicedDesc.slice().reverse();

    return c.json({
      ok: true,
      messages,
      hasMore,
      nextBefore,
      ...computeCareWindow(conv.last_customer_message_at),
      handover_state: conv.handover_state
    });
  });

  // ------------------------------------------------------------------
  // POST /api/v1/conversations/:id/handover/resolve -> sets 'bot'
  // ------------------------------------------------------------------
  router.post('/:id/handover/resolve', async (c) => {
    const tenantId = c.get('tenantId');
    const id = c.req.param('id');

    const res = await c.env.DB
      .prepare(
        `UPDATE conversations
         SET handover_state = 'bot', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ? AND tenant_id = ?`
      )
      .bind(id, tenantId)
      .run();

    if ((res.meta.rows_written ?? 0) === 0) {
      return c.json({ error: 'Conversation not found' }, 404);
    }

    return c.json({ ok: true, state: 'bot' });
  });

  // ------------------------------------------------------------------
  // POST /api/v1/conversations/:id/handover/assign -> sets 'human_assigned'
  // ------------------------------------------------------------------
  router.post('/:id/handover/assign', async (c) => {
    const tenantId = c.get('tenantId');
    const id = c.req.param('id');

    const res = await c.env.DB
      .prepare(
        `UPDATE conversations
         SET handover_state = 'human_assigned', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ? AND tenant_id = ?`
      )
      .bind(id, tenantId)
      .run();

    if ((res.meta.rows_written ?? 0) === 0) {
      return c.json({ error: 'Conversation not found' }, 404);
    }

    return c.json({ ok: true, state: 'human_assigned' });
  });

  // ------------------------------------------------------------------
  // POST /api/v1/conversations/:id/read — reset unread_count to 0
  // ------------------------------------------------------------------
  router.post('/:id/read', async (c) => {
    const tenantId = c.get('tenantId');
    const id = c.req.param('id');

    const res = await c.env.DB
      .prepare(
        `UPDATE conversations
         SET unread_count = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ? AND tenant_id = ?`
      )
      .bind(id, tenantId)
      .run();

    if ((res.meta.rows_written ?? 0) === 0) {
      return c.json({ error: 'Conversation not found' }, 404);
    }

    return c.json({ ok: true });
  });

  // ------------------------------------------------------------------
  // POST /api/v1/conversations/:id/messages — canonical staff reply (idempotent)
  // ------------------------------------------------------------------
  router.post('/:id/messages', async (c) => {
    const tenantId = c.get('tenantId');
    const conversationId = c.req.param('id');

    let body: any;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Please send valid JSON.' }, 400);
    }

    const clientRequestId = body?.client_request_id ?? c.req.header('Idempotency-Key');
    const result = await dispatchStaffReply({
      env: c.env,
      tenantId,
      conversationId,
      text: body?.text,
      clientRequestId
    });

    return c.json(result.body, result.status as any);
  });

  // ------------------------------------------------------------------
  // POST /api/v1/conversations/:id/reply — alias delegating to same service
  // ------------------------------------------------------------------
  router.post('/:id/reply', async (c) => {
    const tenantId = c.get('tenantId');
    const conversationId = c.req.param('id');

    let body: any;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Please send valid JSON.' }, 400);
    }

    const clientRequestId = body?.client_request_id ?? c.req.header('Idempotency-Key');
    const result = await dispatchStaffReply({
      env: c.env,
      tenantId,
      conversationId,
      text: body?.text,
      clientRequestId
    });

    return c.json(result.body, result.status as any);
  });

  // ------------------------------------------------------------------
  // POST /api/v1/conversations/:id/send-template — approved WhatsApp template
  // ------------------------------------------------------------------
  router.post('/:id/send-template', async (c) => {
    const tenantId = c.get('tenantId');
    const conversationId = c.req.param('id');

    let body: any;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Please send valid JSON.' }, 400);
    }

    const clientRequestId = body?.client_request_id ?? c.req.header('Idempotency-Key');
    const result = await dispatchWhatsAppTemplate({
      env: c.env,
      tenantId,
      conversationId,
      templateName: body?.template_name,
      languageCode: body?.language_code,
      templateParams: Array.isArray(body?.params) ? body.params : undefined,
      templateComponents: Array.isArray(body?.components) ? body.components : undefined,
      clientRequestId
    });

    return c.json(result.body, result.status as any);
  });

  return router;
}
