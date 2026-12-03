import type { D1Database } from '@cloudflare/workers-types';

export const VALID_CHANNELS = ['whatsapp', 'instagram', 'messenger'] as const;
export const VALID_RULE_CHANNELS = ['all', 'whatsapp', 'instagram', 'messenger'] as const;
export const VALID_TRIGGER_TYPES = [
  'keyword',
  'keyword_exact',
  'keyword_contains',
  'keyword_starts_with',
  'default_fallback'
] as const;
export const VALID_MATCH_MODES = ['contains', 'exact', 'starts_with'] as const;
export const VALID_MODES = ['off', 'test', 'live'] as const;
export const VALID_LANGUAGES = ['en', 'ml'] as const;
export const VALID_ACCOUNT_STATUSES = ['active', 'disconnected', 'expired'] as const;
export const VALID_IG_LOGIN_TYPES = ['instagram_login', 'facebook_login'] as const;

export function parsePagination(
  limitParam: string | undefined,
  offsetParam: string | undefined,
  defaultLimit: number = 50,
  maxLimit: number = 100
): { limit: number; offset: number } {
  const parsedLimit = limitParam ? parseInt(limitParam, 10) : defaultLimit;
  const parsedOffset = offsetParam ? parseInt(offsetParam, 10) : 0;
  const limit = Number.isInteger(parsedLimit) && parsedLimit > 0 ? Math.min(parsedLimit, maxLimit) : defaultLimit;
  const offset = Number.isInteger(parsedOffset) && parsedOffset >= 0 ? parsedOffset : 0;
  return { limit, offset };
}

export interface RuleValidationResult {
  valid: boolean;
  error?: string;
  normalized?: {
    name: string;
    channel_type: string;
    trigger_type: string;
    trigger_config_json: string;
    response_type: string;
    response_content_json: string;
    priority: number;
    is_active: number;
  };
}

function validateTriggerConfig(cfg: any): string | null {
  if (Array.isArray(cfg)) {
    if (cfg.length === 0 || !cfg.every((k) => typeof k === 'string' && k.trim().length > 0)) {
      return 'trigger_config_json array must contain non-empty keyword strings';
    }
    return null;
  }
  if (cfg && typeof cfg === 'object' && !Array.isArray(cfg)) {
    if (
      !Array.isArray(cfg.keywords) ||
      cfg.keywords.length === 0 ||
      !cfg.keywords.every((k: any) => typeof k === 'string' && k.trim().length > 0)
    ) {
      return 'trigger_config_json.keywords must be a non-empty array of strings';
    }
    if (cfg.match !== undefined && !VALID_MATCH_MODES.includes(cfg.match)) {
      return `trigger_config_json.match must be one of: ${VALID_MATCH_MODES.join(', ')}`;
    }
    return null;
  }
  return 'trigger_config_json must be a keyword array or { keywords, match } object';
}

function validateResponseContent(content: any): string | null {
  if (!content || typeof content !== 'object' || Array.isArray(content)) {
    return 'response_content_json must be an object like { "en": "...", "ml": "..." }';
  }
  const hasText = Object.values(content).some((v) => typeof v === 'string' && v.trim().length > 0);
  if (!hasText) return 'response_content_json must contain at least one non-empty reply text';
  return null;
}

export function validateRulePayload(body: any, allowAllChannel: boolean = true): RuleValidationResult {
  if (!body || typeof body !== 'object') return { valid: false, error: 'Body must be a JSON object' };

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (name.length < 1 || name.length > 100) {
    return { valid: false, error: 'Rule name must be 1-100 characters' };
  }

  const allowedChannels = allowAllChannel ? VALID_RULE_CHANNELS : VALID_CHANNELS;
  const channelType = body.channel_type;
  if (!(allowedChannels as readonly string[]).includes(channelType)) {
    return { valid: false, error: `channel_type must be one of: ${allowedChannels.join(', ')}` };
  }

  const triggerType = body.trigger_type;
  if (!(VALID_TRIGGER_TYPES as readonly string[]).includes(triggerType)) {
    return { valid: false, error: `trigger_type must be one of: ${VALID_TRIGGER_TYPES.join(', ')}` };
  }

  let triggerConfigJson = '[]';
  if (triggerType === 'default_fallback') {
    triggerConfigJson = '[]';
  } else {
    const cfg = body.trigger_config_json;
    if (typeof cfg === 'string') {
      try {
        const parsed = JSON.parse(cfg);
        const err = validateTriggerConfig(parsed);
        if (err) return { valid: false, error: err };
        triggerConfigJson = JSON.stringify(parsed);
      } catch {
        return { valid: false, error: 'trigger_config_json must be valid JSON' };
      }
    } else if (cfg && typeof cfg === 'object') {
      const err = validateTriggerConfig(cfg);
      if (err) return { valid: false, error: err };
      triggerConfigJson = JSON.stringify(cfg);
    } else {
      return { valid: false, error: 'trigger_config_json is required for keyword rules' };
    }
  }

  let responseContentJson: string;
  if (typeof body.response_content_json === 'string') {
    responseContentJson = body.response_content_json;
    try {
      const parsed = JSON.parse(responseContentJson);
      const err = validateResponseContent(parsed);
      if (err) return { valid: false, error: err };
    } catch {
      return { valid: false, error: 'response_content_json must be valid JSON' };
    }
  } else if (body.response_content_json && typeof body.response_content_json === 'object') {
    const err = validateResponseContent(body.response_content_json);
    if (err) return { valid: false, error: err };
    responseContentJson = JSON.stringify(body.response_content_json);
  } else {
    return { valid: false, error: 'response_content_json is required' };
  }

  const priority = Number.isInteger(body.priority) ? body.priority : parseInt(String(body.priority ?? 0), 10);
  if (!Number.isInteger(priority) || priority < 0 || priority > 1000) {
    return { valid: false, error: 'priority must be an integer between 0 and 1000' };
  }

  const isActive = body.is_active === 0 || body.is_active === false ? 0 : 1;

  return {
    valid: true,
    normalized: {
      name,
      channel_type: channelType,
      trigger_type: triggerType,
      trigger_config_json: triggerConfigJson,
      response_type: 'text',
      response_content_json: responseContentJson,
      priority,
      is_active: isActive
    }
  };
}

export interface ValidatedAutomationSettings {
  automation_mode: 'off' | 'test' | 'live';
  dry_run: number;
  allowlist_json: string;
  default_language: 'en' | 'ml';
  handover_timeout_minutes: number | null;
  business_hours_json: string | null;
  human_agent_tag_enabled: number;
}

export function validateAutomationSettingsPayload(
  body: any
): { valid: boolean; error?: string; normalized?: ValidatedAutomationSettings } {
  if (!body || typeof body !== 'object') {
    return { valid: false, error: 'Body must be a JSON object' };
  }

  if (body.automation_mode !== undefined && !(VALID_MODES as readonly string[]).includes(body.automation_mode)) {
    return { valid: false, error: `automation_mode must be one of: ${VALID_MODES.join(', ')}` };
  }

  if (body.dry_run !== undefined && ![0, 1, true, false].includes(body.dry_run)) {
    return { valid: false, error: 'dry_run must be 0 or 1' };
  }

  if (
    body.human_agent_tag_enabled !== undefined &&
    ![0, 1, true, false].includes(body.human_agent_tag_enabled)
  ) {
    return { valid: false, error: 'human_agent_tag_enabled must be 0 or 1' };
  }

  const allowlistSource = body.allowlist !== undefined ? body.allowlist : body.allowlist_json;
  if (allowlistSource !== undefined) {
    let list: any;
    try {
      list = typeof allowlistSource === 'string' ? JSON.parse(allowlistSource) : allowlistSource;
    } catch {
      return { valid: false, error: 'allowlist_json must be valid JSON' };
    }
    if (!Array.isArray(list) || !list.every((v) => typeof v === 'string' && v.trim().length > 0)) {
      return { valid: false, error: 'allowlist must be an array of non-empty strings' };
    }
  }

  if (body.default_language !== undefined && !(VALID_LANGUAGES as readonly string[]).includes(body.default_language)) {
    return { valid: false, error: 'default_language must be "en" or "ml"' };
  }

  if (body.handover_timeout_minutes !== undefined && body.handover_timeout_minutes !== null) {
    const t = Number(body.handover_timeout_minutes);
    if (!Number.isInteger(t) || t < 0 || t > 10080) {
      return { valid: false, error: 'handover_timeout_minutes must be an integer between 0 and 10080, or null' };
    }
  }

  const bhSource = body.business_hours !== undefined ? body.business_hours : body.business_hours_json;
  if (bhSource !== undefined && bhSource !== null) {
    let bh: any;
    try {
      bh = typeof bhSource === 'string' ? JSON.parse(bhSource) : bhSource;
    } catch {
      return { valid: false, error: 'business_hours_json must be valid JSON' };
    }
    const startHour = Number(bh?.startHour);
    const endHour = Number(bh?.endHour);
    if (
      !Number.isInteger(startHour) ||
      !Number.isInteger(endHour) ||
      startHour < 0 ||
      startHour > 23 ||
      endHour < 0 ||
      endHour > 24 ||
      startHour >= endHour
    ) {
      return { valid: false, error: 'business_hours_json requires integer startHour < endHour (0-24)' };
    }
    if (bh.timezone !== undefined && typeof bh.timezone !== 'string') {
      return { valid: false, error: 'business_hours_json.timezone must be a string' };
    }
  }

  const mode = (body.automation_mode ?? 'off') as 'off' | 'test' | 'live';
  const dryRun = body.dry_run === undefined ? 1 : body.dry_run === 1 || body.dry_run === true ? 1 : 0;
  const allowlistJson =
    allowlistSource !== undefined
      ? typeof allowlistSource === 'string'
        ? allowlistSource
        : JSON.stringify(allowlistSource)
      : '[]';
  const defaultLanguage = (body.default_language ?? 'ml') as 'en' | 'ml';
  const handoverTimeout =
    body.handover_timeout_minutes === undefined ? null : body.handover_timeout_minutes;
  const businessHoursJson =
    bhSource === undefined || bhSource === null
      ? null
      : typeof bhSource === 'string'
        ? bhSource
        : JSON.stringify(bhSource);
  const humanAgentTagEnabled =
    body.human_agent_tag_enabled === 1 || body.human_agent_tag_enabled === true ? 1 : 0;

  return {
    valid: true,
    normalized: {
      automation_mode: mode,
      dry_run: dryRun,
      allowlist_json: allowlistJson,
      default_language: defaultLanguage,
      handover_timeout_minutes: handoverTimeout,
      business_hours_json: businessHoursJson,
      human_agent_tag_enabled: humanAgentTagEnabled
    }
  };
}

export async function upsertTenantAutomationSettings(
  db: D1Database,
  tenantId: string,
  settings: ValidatedAutomationSettings
): Promise<any> {
  const existing = await db
    .prepare('SELECT tenant_id FROM tenant_settings WHERE tenant_id = ? LIMIT 1')
    .bind(tenantId)
    .first<{ tenant_id: string }>();

  if (existing) {
    await db
      .prepare(`
        UPDATE tenant_settings
        SET automation_mode = ?, dry_run = ?, allowlist_json = ?, default_language = ?,
            handover_timeout_minutes = ?, business_hours_json = ?, human_agent_tag_enabled = ?,
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE tenant_id = ?
      `)
      .bind(
        settings.automation_mode,
        settings.dry_run,
        settings.allowlist_json,
        settings.default_language,
        settings.handover_timeout_minutes,
        settings.business_hours_json,
        settings.human_agent_tag_enabled,
        tenantId
      )
      .run();
  } else {
    await db
      .prepare(`
        INSERT INTO tenant_settings (
          tenant_id, automation_mode, dry_run, allowlist_json, default_language,
          handover_timeout_minutes, business_hours_json, human_agent_tag_enabled
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .bind(
        tenantId,
        settings.automation_mode,
        settings.dry_run,
        settings.allowlist_json,
        settings.default_language,
        settings.handover_timeout_minutes,
        settings.business_hours_json,
        settings.human_agent_tag_enabled
      )
      .run();
  }

  return db
    .prepare('SELECT * FROM tenant_settings WHERE tenant_id = ? LIMIT 1')
    .bind(tenantId)
    .first<any>();
}
