import { Hono } from 'hono';
import type { AppHonoEnv } from '../../types/env.ts';
import { requireOwner } from '../../middleware/auth.ts';
import {
  VALID_CHANNELS,
  parsePagination,
  validateRulePayload
} from '../../services/validators.ts';
import {
  checkRuleMatch,
  isWithinBusinessHours,
  resolveBilingualResponse,
  type AutomationRuleRow
} from '../../services/automation.ts';
import { detectLanguageFromScript } from '../../services/language.ts';

export function createRulesRouter() {
  const router = new Hono<AppHonoEnv>();

  // ------------------------------------------------------------------
  // GET /api/v1/rules — paginated list of automation rules
  // ------------------------------------------------------------------
  router.get('/', async (c) => {
    const tenantId = c.get('tenantId');
    const { limit, offset } = parsePagination(c.req.query('limit'), c.req.query('offset'), 50, 100);

    const result = await c.env.DB
      .prepare(
        `SELECT * FROM automation_rules
         WHERE tenant_id = ?
         ORDER BY priority DESC, created_at ASC
         LIMIT ? OFFSET ?`
      )
      .bind(tenantId, limit + 1, offset)
      .all<any>();

    const rows = result.results || [];
    const hasMore = rows.length > limit;
    const rules = hasMore ? rows.slice(0, limit) : rows;

    return c.json({ ok: true, rules, limit, offset, hasMore });
  });

  // ------------------------------------------------------------------
  // POST /api/v1/rules — create rule (owner-only)
  // ------------------------------------------------------------------
  router.post('/', requireOwner, async (c) => {
    const tenantId = c.get('tenantId');
    let body: any;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Please send valid JSON.' }, 400);
    }

    const check = validateRulePayload(body, true);
    if (!check.valid || !check.normalized) {
      return c.json({ error: check.error }, 400);
    }

    const id = `rule_${crypto.randomUUID()}`;
    await c.env.DB
      .prepare(
        `INSERT INTO automation_rules (
           id, tenant_id, name, channel_type, trigger_type, trigger_config_json,
           response_type, response_content_json, priority, is_active
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        id,
        tenantId,
        check.normalized.name,
        check.normalized.channel_type,
        check.normalized.trigger_type,
        check.normalized.trigger_config_json,
        check.normalized.response_type,
        check.normalized.response_content_json,
        check.normalized.priority,
        check.normalized.is_active
      )
      .run();

    const created = await c.env.DB
      .prepare('SELECT * FROM automation_rules WHERE id = ? AND tenant_id = ? LIMIT 1')
      .bind(id, tenantId)
      .first<any>();

    return c.json({ ok: true, rule: created }, 201);
  });

  // ------------------------------------------------------------------
  // PUT /api/v1/rules/:id — update rule (owner-only)
  // ------------------------------------------------------------------
  router.put('/:id', requireOwner, async (c) => {
    const tenantId = c.get('tenantId');
    const ruleId = c.req.param('id');

    const existing = await c.env.DB
      .prepare('SELECT id FROM automation_rules WHERE id = ? AND tenant_id = ? LIMIT 1')
      .bind(ruleId, tenantId)
      .first<{ id: string }>();
    if (!existing) {
      return c.json({ error: 'Rule not found' }, 404);
    }

    let body: any;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Please send valid JSON.' }, 400);
    }

    const check = validateRulePayload(body, true);
    if (!check.valid || !check.normalized) {
      return c.json({ error: check.error }, 400);
    }

    await c.env.DB
      .prepare(
        `UPDATE automation_rules
         SET name = ?, channel_type = ?, trigger_type = ?, trigger_config_json = ?,
             response_type = ?, response_content_json = ?, priority = ?, is_active = ?,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ? AND tenant_id = ?`
      )
      .bind(
        check.normalized.name,
        check.normalized.channel_type,
        check.normalized.trigger_type,
        check.normalized.trigger_config_json,
        check.normalized.response_type,
        check.normalized.response_content_json,
        check.normalized.priority,
        check.normalized.is_active,
        ruleId,
        tenantId
      )
      .run();

    const updated = await c.env.DB
      .prepare('SELECT * FROM automation_rules WHERE id = ? AND tenant_id = ? LIMIT 1')
      .bind(ruleId, tenantId)
      .first<any>();

    return c.json({ ok: true, rule: updated });
  });

  // ------------------------------------------------------------------
  // DELETE /api/v1/rules/:id — delete rule (owner-only)
  // ------------------------------------------------------------------
  router.delete('/:id', requireOwner, async (c) => {
    const tenantId = c.get('tenantId');
    const ruleId = c.req.param('id');

    const res = await c.env.DB
      .prepare('DELETE FROM automation_rules WHERE id = ? AND tenant_id = ?')
      .bind(ruleId, tenantId)
      .run();

    if ((res.meta.rows_written ?? 0) === 0) {
      return c.json({ error: 'Rule not found' }, 404);
    }

    return c.json({ ok: true });
  });

  // ------------------------------------------------------------------
  // POST /api/v1/rules/test — dry rule evaluation (never sends or logs messages)
  // ------------------------------------------------------------------
  router.post('/test', async (c) => {
    const tenantId = c.get('tenantId');
    const db = c.env.DB;

    let body: any;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Please send valid JSON.' }, 400);
    }

    const text = typeof body?.text === 'string' ? body.text.trim() : '';
    if (!text || text.length > 4096) {
      return c.json({ error: 'text must be 1-4096 characters' }, 400);
    }

    const channel = typeof body?.channel === 'string' ? body.channel : 'whatsapp';
    if (!(VALID_CHANNELS as readonly string[]).includes(channel)) {
      return c.json({ error: `channel must be one of: ${VALID_CHANNELS.join(', ')}` }, 400);
    }

    const settings = await db
      .prepare('SELECT default_language, business_hours_json FROM tenant_settings WHERE tenant_id = ? LIMIT 1')
      .bind(tenantId)
      .first<{ default_language: string; business_hours_json: string | null }>();

    const rulesRes = await db
      .prepare(
        `SELECT * FROM automation_rules
         WHERE tenant_id = ? AND is_active = 1 AND (channel_type = ? OR channel_type = 'all')
         ORDER BY priority DESC, created_at ASC
         LIMIT 100`
      )
      .bind(tenantId, channel)
      .all<AutomationRuleRow>();

    const activeRules = rulesRes.results || [];
    const defaultLang = settings?.default_language || 'ml';
    const detectedLanguage = detectLanguageFromScript(text, defaultLang);
    const withinBusinessHours = isWithinBusinessHours(settings?.business_hours_json, new Date());

    let matchedRule: AutomationRuleRow | null = null;
    let fallbackRule: AutomationRuleRow | null = null;

    for (const rule of activeRules) {
      if (rule.trigger_type === 'default_fallback') {
        if (!fallbackRule) fallbackRule = rule;
        continue;
      }
      if (!withinBusinessHours) continue;
      if (checkRuleMatch(rule, text)) {
        matchedRule = rule;
        break;
      }
    }

    const chosen = matchedRule || fallbackRule;
    if (!chosen) {
      return c.json({
        ok: true,
        matched: false,
        rule: null,
        replyText: null,
        detectedLanguage,
        withinBusinessHours,
        reason: activeRules.length === 0 ? 'No active rules for this channel' : 'No matching rule found'
      });
    }

    const replyText = resolveBilingualResponse(chosen.response_content_json, text, defaultLang);

    return c.json({
      ok: true,
      matched: true,
      rule: {
        id: chosen.id,
        name: chosen.name,
        channel_type: chosen.channel_type,
        trigger_type: chosen.trigger_type,
        priority: chosen.priority
      },
      replyText,
      detectedLanguage,
      withinBusinessHours,
      reason: matchedRule ? 'Matched keyword rule' : 'Matched default fallback rule'
    });
  });

  return router;
}
