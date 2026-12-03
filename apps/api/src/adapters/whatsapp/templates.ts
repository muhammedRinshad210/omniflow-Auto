import { mapWhatsAppError } from './errors.ts';

export interface WhatsAppTemplateSummary {
  id: string;
  name: string;
  language: string;
  category: string;
  status: string;
  components: unknown[];
}

export interface ListTemplatesResult {
  ok: boolean;
  templates: WhatsAppTemplateSummary[];
  cached: boolean;
  errorCode?: number;
  errorMessage?: string;
}

export const TEMPLATE_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes

interface CachedTemplates {
  templates: WhatsAppTemplateSummary[];
  expiresAt: number;
}

const templateCache = new Map<string, CachedTemplates>();

export function invalidateTemplateCache(channelId?: string): void {
  if (!channelId) {
    templateCache.clear();
    return;
  }
  for (const key of templateCache.keys()) {
    if (key.includes(`:${channelId}:`)) {
      templateCache.delete(key);
    }
  }
}

export function clearTemplateCache(): void {
  templateCache.clear();
}

/**
 * Fetches approved WhatsApp message templates from the WABA via Graph API:
 * GET https://graph.facebook.com/{version}/{waba_id}/message_templates?status=APPROVED
 * Caches approved templates in module memory for 10 minutes per tenant/channel/waba.
 */
export async function listApprovedWhatsAppTemplates(params: {
  tenantId: string;
  channelId: string;
  wabaId: string;
  accessToken: string;
  graphApiVersion?: string;
  fetchFn?: typeof fetch;
}): Promise<ListTemplatesResult> {
  const cacheKey = `${params.tenantId}:${params.channelId}:${params.wabaId}`;
  const now = Date.now();
  const cached = templateCache.get(cacheKey);
  if (cached && now < cached.expiresAt) {
    return { ok: true, templates: cached.templates, cached: true };
  }

  const version = params.graphApiVersion || 'v22.0';
  const url = `https://graph.facebook.com/${version}/${encodeURIComponent(params.wabaId)}/message_templates?status=APPROVED&limit=100`;
  const fetchImpl = params.fetchFn || fetch;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10_000);

  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${params.accessToken}`
      },
      signal: controller.signal
    });
    clearTimeout(timeoutId);

    const data = (await res.json()) as {
      data?: Array<{
        id?: string;
        name?: string;
        language?: string;
        category?: string;
        status?: string;
        components?: unknown[];
      }>;
      error?: {
        code?: number;
        error_subcode?: number;
        message?: string;
        error_data?: { details?: string };
      };
    };

    if (!res.ok || data.error) {
      const mapped = mapWhatsAppError(data);
      return {
        ok: false,
        templates: [],
        cached: false,
        errorCode: mapped.code,
        errorMessage: mapped.message
      };
    }

    const templates: WhatsAppTemplateSummary[] = (data.data || [])
      .filter((t) => !t.status || t.status.toUpperCase() === 'APPROVED')
      .map((t) => ({
        id: String(t.id || t.name || ''),
        name: String(t.name || ''),
        language: String(t.language || 'en_US'),
        category: String(t.category || 'UTILITY'),
        status: String(t.status || 'APPROVED'),
        components: Array.isArray(t.components) ? t.components : []
      }))
      .filter((t) => t.name.length > 0);

    templateCache.set(cacheKey, {
      templates,
      expiresAt: now + TEMPLATE_CACHE_TTL_MS
    });

    return { ok: true, templates, cached: false };
  } catch (err: unknown) {
    clearTimeout(timeoutId);
    const mapped = mapWhatsAppError(err);
    return {
      ok: false,
      templates: [],
      cached: false,
      errorMessage: mapped.message
    };
  }
}
