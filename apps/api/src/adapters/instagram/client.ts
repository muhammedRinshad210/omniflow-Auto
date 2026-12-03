import type {
  ChannelAdapter,
  ChannelErrorMapping,
  ChannelLoginType,
  ChannelSendCredentials,
  ChannelSendResult,
  NormalizedInboundEvent,
  NormalizedOutboundMessage,
  NormalizedStatusEvent
} from '@omniflow/shared';
import { mapInstagramError } from './errors.ts';

export interface SendInstagramTextMessageParams {
  graphApiVersion?: string;
  instagramAccountId: string;
  accessToken: string;
  toIgsid: string;
  text: string;
  loginType?: ChannelLoginType;
  pageId?: string | null;
  useHumanAgentTag?: boolean;
  fetchFn?: typeof fetch;
}

export type SendInstagramResult = ChannelSendResult;

const INSTAGRAM_API_HOSTS: Record<ChannelLoginType, string> = {
  instagram_login: 'https://graph.instagram.com',
  facebook_login: 'https://graph.facebook.com'
};

/**
 * Single source of truth for Instagram Graph API base host & send path.
 * - instagram_login: https://graph.instagram.com/{version}/{ig_user_id}/messages
 * - facebook_login:  https://graph.facebook.com/{version}/{page_id}/messages
 */
export function resolveInstagramEndpoint(params: {
  graphApiVersion?: string;
  instagramAccountId: string;
  loginType?: ChannelLoginType;
  pageId?: string | null;
}): { ok: true; url: string; host: string } | { ok: false; errorMessage: string } {
  const version = params.graphApiVersion || 'v22.0';
  const loginType: ChannelLoginType = params.loginType || 'instagram_login';
  const host = INSTAGRAM_API_HOSTS[loginType];

  if (loginType === 'facebook_login') {
    const pageId = typeof params.pageId === 'string' ? params.pageId.trim() : '';
    if (!pageId) {
      return {
        ok: false,
        errorMessage:
          'Linked Facebook Page ID is missing. Please add your Facebook Page ID in Channels for Facebook Login mode.'
      };
    }
    return {
      ok: true,
      host,
      url: `${host}/${version}/${encodeURIComponent(pageId)}/messages`
    };
  }

  return {
    ok: true,
    host,
    url: `${host}/${version}/${encodeURIComponent(params.instagramAccountId)}/messages`
  };
}

function maskPlatformId(raw: string): string {
  if (!raw || raw.length < 8) return '****';
  return `${raw.slice(0, 2)}****${raw.slice(-2)}`;
}

function toIsoTimestamp(rawTs: unknown): string {
  const num = Number(rawTs);
  if (Number.isFinite(num) && num > 0) {
    const ms = num > 1e12 ? num : num * 1000;
    return new Date(ms).toISOString();
  }
  return new Date().toISOString();
}

/**
 * Meta Graph API Instagram Messaging Outbound Client
 */
export async function sendInstagramTextMessage(
  params: SendInstagramTextMessageParams
): Promise<SendInstagramResult> {
  const endpoint = resolveInstagramEndpoint({
    graphApiVersion: params.graphApiVersion,
    instagramAccountId: params.instagramAccountId,
    loginType: params.loginType,
    pageId: params.pageId
  });

  if (!endpoint.ok) {
    return {
      success: false,
      errorMessage: endpoint.errorMessage,
      retryable: false
    };
  }

  const fetchImpl = params.fetchFn || fetch;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10_000);

  try {
    const payload: Record<string, unknown> = {
      recipient: { id: params.toIgsid },
      message: { text: params.text }
    };

    if (params.useHumanAgentTag) {
      payload.tag = 'HUMAN_AGENT';
    }

    const res = await fetchImpl(endpoint.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.accessToken}`
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    });

    clearTimeout(timeoutId);

    const data = (await res.json()) as {
      message_id?: string;
      error?: {
        message?: string;
        code?: number;
        error_subcode?: number;
        error_data?: { details?: string };
      };
    };

    if (res.ok && data.message_id) {
      return { success: true, messageId: data.message_id };
    }

    const mapped = mapInstagramError(data);
    return {
      success: false,
      errorCode: mapped.code,
      errorMessage: mapped.message,
      retryable: mapped.retryable
    };
  } catch (err: unknown) {
    clearTimeout(timeoutId);
    const mapped = mapInstagramError(err);
    return {
      success: false,
      errorMessage: mapped.message,
      retryable: mapped.retryable
    };
  }
}

/**
 * ChannelAdapter implementation for Instagram Messaging (Direct Messages).
 */
export const instagramAdapter: ChannelAdapter = {
  channelType: 'instagram',

  parseWebhook(rawPayload: unknown): NormalizedInboundEvent[] {
    const payload = rawPayload as any;
    const entries = payload?.entry;
    if (!Array.isArray(entries)) return [];

    const events: NormalizedInboundEvent[] = [];

    for (const entry of entries) {
      const accountId = entry?.id ? String(entry.id) : '';
      const messagingItems = entry?.messaging;
      if (!accountId || !Array.isArray(messagingItems)) continue;

      for (const item of messagingItems) {
        const senderId = item?.sender?.id ? String(item.sender.id) : '';
        const recipientId = item?.recipient?.id ? String(item.recipient.id) : accountId;
        if (!senderId || senderId === accountId || senderId === recipientId) continue;

        const message = item?.message;
        if (message) {
          if (message.is_echo === true) continue; // Prevent bot echo loops
          if (!message.mid) continue;

          const mid = String(message.mid);
          let body = '';
          let messageType: NormalizedInboundEvent['messageType'] = 'text';

          if (typeof message.text === 'string' && message.text.trim().length > 0) {
            body = message.text;
          } else if (Array.isArray(message.attachments) && message.attachments.length > 0) {
            const rawAttachType = String(message.attachments[0]?.type || 'attachment').toLowerCase();
            if (rawAttachType === 'image' || rawAttachType === 'video' || rawAttachType === 'audio') {
              messageType = rawAttachType;
            } else if (rawAttachType === 'file') {
              messageType = 'document';
            }
            body = `[${rawAttachType.toUpperCase()} received]`;
          }

          events.push({
            tenantId: '',
            channelType: 'instagram',
            channelAccountId: accountId,
            providerEventId: mid,
            dedupeKey: mid,
            senderRawId: senderId,
            messageType,
            body,
            timestampUtc: toIsoTimestamp(item?.timestamp),
            rawSummary: {
              type: 'message',
              fromMasked: maskPlatformId(senderId)
            }
          });
          continue;
        }

        const postback = item?.postback;
        if (postback) {
          const text = String(postback.title || postback.payload || '').trim();
          if (!text) continue;
          const ts = item?.timestamp !== undefined ? String(item.timestamp) : '';
          const dedupeKey = `postback:${senderId}:${ts}:${text}`;
          events.push({
            tenantId: '',
            channelType: 'instagram',
            channelAccountId: accountId,
            providerEventId: dedupeKey,
            dedupeKey,
            senderRawId: senderId,
            messageType: 'interactive',
            body: text,
            timestampUtc: toIsoTimestamp(item?.timestamp),
            rawSummary: {
              type: 'postback',
              fromMasked: maskPlatformId(senderId)
            }
          });
        }
      }
    }

    return events;
  },

  parseStatusEvents(rawPayload: unknown): NormalizedStatusEvent[] {
    const payload = rawPayload as any;
    const entries = payload?.entry;
    if (!Array.isArray(entries)) return [];

    const statuses: NormalizedStatusEvent[] = [];

    for (const entry of entries) {
      const accountId = entry?.id ? String(entry.id) : '';
      const messagingItems = entry?.messaging;
      if (!accountId || !Array.isArray(messagingItems)) continue;

      for (const item of messagingItems) {
        const senderId = item?.sender?.id ? String(item.sender.id) : undefined;

        if (item?.delivery && Array.isArray(item.delivery.mids)) {
          const watermark = item.delivery.watermark ?? item.timestamp ?? '';
          for (const mid of item.delivery.mids) {
            if (!mid) continue;
            const midStr = String(mid);
            statuses.push({
              channelType: 'instagram',
              channelAccountId: accountId,
              dedupeKey: `${midStr}:delivered:${watermark}`,
              providerMessageId: midStr,
              recipientId: senderId,
              status: 'delivered',
              timestampUtc: toIsoTimestamp(watermark || item.timestamp),
              rawSummary: { type: 'delivery', mid: midStr }
            });
          }
        }

        if (item?.read) {
          const watermark = Number(item.read.watermark || item.timestamp || 0);
          if (item.read.mid) {
            const midStr = String(item.read.mid);
            statuses.push({
              channelType: 'instagram',
              channelAccountId: accountId,
              dedupeKey: `${midStr}:read:${watermark}`,
              providerMessageId: midStr,
              recipientId: senderId,
              status: 'read',
              timestampUtc: toIsoTimestamp(watermark),
              rawSummary: { type: 'read', mid: midStr }
            });
          } else if (Number.isFinite(watermark) && watermark > 0 && senderId) {
            statuses.push({
              channelType: 'instagram',
              channelAccountId: accountId,
              dedupeKey: `read:${accountId}:${senderId}:${watermark}`,
              watermarkMs: watermark > 1e12 ? watermark : watermark * 1000,
              recipientId: senderId,
              status: 'read',
              timestampUtc: toIsoTimestamp(watermark),
              rawSummary: { type: 'read', watermark }
            });
          }
        }
      }
    }

    return statuses;
  },

  async send(
    message: NormalizedOutboundMessage,
    credentials: ChannelSendCredentials
  ): Promise<ChannelSendResult> {
    return sendInstagramTextMessage({
      graphApiVersion: credentials.graphApiVersion,
      instagramAccountId: message.channelAccountId,
      accessToken: credentials.accessToken,
      toIgsid: message.recipientRawId,
      text: message.body || '',
      loginType: credentials.loginType,
      pageId: credentials.pageId,
      useHumanAgentTag: message.useHumanAgentTag,
      fetchFn: credentials.fetchFn
    });
  },

  mapError(err: unknown): ChannelErrorMapping {
    return mapInstagramError(err);
  }
};
