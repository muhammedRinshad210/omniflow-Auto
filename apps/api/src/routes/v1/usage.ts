import { Hono } from 'hono';
import type { AppHonoEnv } from '../../types/env.ts';

const DAILY_REQUEST_LIMIT = 100_000;
const DAILY_WRITE_LIMIT = 100_000;
const DB_SIZE_LIMIT_BYTES = 500 * 1024 * 1024; // 500 MB

export type QuotaLabel = 'plenty' | 'getting full' | 'almost full';

export function getQuotaLabel(used: number, limit: number): QuotaLabel {
  if (limit <= 0) return 'almost full';
  const ratio = used / limit;
  if (ratio >= 0.85) return 'almost full';
  if (ratio >= 0.6) return 'getting full';
  return 'plenty';
}

export function createUsageRouter() {
  const router = new Hono<AppHonoEnv>();

  // ------------------------------------------------------------------
  // GET /api/v1/usage — Cloudflare Free Tier usage estimates & headroom labels
  // ------------------------------------------------------------------
  router.get('/', async (c) => {
    const tenantId = c.get('tenantId');
    const db = c.env.DB;
    const todayStartUtc = new Date().toISOString().slice(0, 10) + 'T00:00:00.000Z';

    const webhookTodayRow = await db
      .prepare('SELECT COUNT(*) AS c FROM webhook_events WHERE tenant_id = ? AND created_at >= ?')
      .bind(tenantId, todayStartUtc)
      .first<{ c: number }>();

    const msgTodayRow = await db
      .prepare('SELECT COUNT(*) AS c FROM messages WHERE tenant_id = ? AND created_at >= ?')
      .bind(tenantId, todayStartUtc)
      .first<{ c: number }>();

    const totalMsgsRow = await db
      .prepare('SELECT COUNT(*) AS c FROM messages WHERE tenant_id = ?')
      .bind(tenantId)
      .first<{ c: number }>();

    const totalEventsRow = await db
      .prepare('SELECT COUNT(*) AS c FROM webhook_events WHERE tenant_id = ?')
      .bind(tenantId)
      .first<{ c: number }>();

    const webhooksToday = Number(webhookTodayRow?.c || 0);
    const messagesToday = Number(msgTodayRow?.c || 0);

    // Conservative estimates: each webhook triggers ~1 Worker request + 2 writes; each message adds ~2 writes
    const requestsTodayEstimate = webhooksToday + messagesToday;
    const rowsWrittenTodayEstimate = webhooksToday * 2 + messagesToday * 2;

    let dbSizeBytes = 0;
    try {
      const sizeRow = await db
        .prepare('SELECT page_count * page_size AS size_bytes FROM pragma_page_count(), pragma_page_size()')
        .first<{ size_bytes: number }>();
      dbSizeBytes = Number(sizeRow?.size_bytes || 0);
    } catch {
      // Fallback row-size estimate if pragma table-valued functions are unavailable
      const totalMsgs = Number(totalMsgsRow?.c || 0);
      const totalEvents = Number(totalEventsRow?.c || 0);
      dbSizeBytes = totalMsgs * 512 + totalEvents * 600;
    }

    const dbSizeMb = Number((dbSizeBytes / (1024 * 1024)).toFixed(2));
    const reqPct = Math.round((requestsTodayEstimate / DAILY_REQUEST_LIMIT) * 100);
    const writePct = Math.round((rowsWrittenTodayEstimate / DAILY_WRITE_LIMIT) * 100);
    const storagePct = Math.round((dbSizeBytes / DB_SIZE_LIMIT_BYTES) * 100);
    const maxPct = Math.max(reqPct, writePct, storagePct);
    const warningLevel = maxPct >= 95 ? '95' : maxPct >= 80 ? '80' : 'none';

    return c.json({
      ok: true,
      warningLevel,
      requests: {
        estimateToday: requestsTodayEstimate,
        dailyLimit: DAILY_REQUEST_LIMIT,
        percent: reqPct,
        label: getQuotaLabel(requestsTodayEstimate, DAILY_REQUEST_LIMIT)
      },
      writes: {
        estimateToday: rowsWrittenTodayEstimate,
        dailyLimit: DAILY_WRITE_LIMIT,
        percent: writePct,
        label: getQuotaLabel(rowsWrittenTodayEstimate, DAILY_WRITE_LIMIT)
      },
      storage: {
        bytes: dbSizeBytes,
        megabytes: dbSizeMb,
        limitMegabytes: 500,
        percent: storagePct,
        label: getQuotaLabel(dbSizeBytes, DB_SIZE_LIMIT_BYTES)
      }
    });
  });

  return router;
}
