import type {
  ChannelAdapter,
  ChannelErrorMapping,
  ChannelSendCredentials,
  ChannelSendResult,
  NormalizedInboundEvent,
  NormalizedOutboundMessage,
  NormalizedStatusEvent
} from '@omniflow/shared';
import { mapMessengerError } from './errors.ts';

export interface SendMessengerTextMessageParams {
  graphApiVersion?: string;
  pageId: string;
  accessToken: string;
  toPsid: string;
  text: string;
  useHumanAgentTag?: boolean;
  fetchFn?: typeof fetch;
}

export type SendMessengerResult = ChannelSendResult;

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
 * Meta Graph API Messenger (Facebook Page) Outbound Client
 * Endpoint: POST https://graph.facebook.com/{version}/{page_id}/messages
 * Requires a Page access token with pages_messaging permission.
 */
export async function sendMessengerTextMessage(
  params: SendMessengerTextMessageParams
): Promise<SendMessengerResult> {
  const version = params.graphApiVersion || 'v22.0';
  const url = `https://graph.facebook.com/${version}/${encodeURIComponent(params.pageId)}/messages`;
  const fetchImpl = params.fetchFn || fetch;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10_000);

  try {
    const payload: Record<string, unknown> = params.useHumanAgentTag
      ? {
          recipient: { id: params.toPsid },
          messaging_type: 'MESSAGE_TAG',
          tag: 'HUMAN_AGENT',
          message: { text: params.text }
        }
      : {
          recipient: { id: params.toPsid },
          messaging_type: 'RESPONSE',
          message: { text: params.text }
        };

    const res = await fetchImpl(url, {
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

    const mapped = mapMessengerError(data);
    return {
      success: false,
      errorCode: mapped.code,
      errorMessage: mapped.message,
      retryable: mapped.retryable
    };
  } catch (err: unknown) {
    clearTimeout(timeoutId);
    const mapped = mapMessengerError(err);
    return {
      success: false,
      errorMessage: mapped.message,
      retryable: mapped.retryable
    };
  }
}

/**
 * ChannelAdapter implementation for Facebook Messenger (Page DMs).
 */
export const messengerAdapter: ChannelAdapter = {
  channelType: 'messenger',

  parseWebhook(rawPayload: unknown): NormalizedInboundEvent[] {
    const payload = rawPayload as any;
    const entries = payload?.entry;
    if (!Array.isArray(entries)) return [];

    const events: NormalizedInboundEvent[] = [];

    for (const entry of entries) {
      const pageId = entry?.id ? String(entry.id) : '';
      const messagingItems = entry?.messaging;
      if (!pageId || !Array.isArray(messagingItems)) continue;

      for (const item of messagingItems) {
        const senderId = item?.sender?.id ? String(item.sender.id) : '';
        if (!senderId || senderId === pageId) continue;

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
            channelType: 'messenger',
            channelAccountId: pageId,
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
            channelType: 'messenger',
            channelAccountId: pageId,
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
      const pageId = entry?.id ? String(entry.id) : '';
      const messagingItems = entry?.messaging;
      if (!pageId || !Array.isArray(messagingItems)) continue;

      for (const item of messagingItems) {
        const senderId = item?.sender?.id ? String(item.sender.id) : undefined;

        if (item?.delivery && Array.isArray(item.delivery.mids)) {
          const watermark = item.delivery.watermark ?? item.timestamp ?? '';
          for (const mid of item.delivery.mids) {
            if (!mid) continue;
            const midStr = String(mid);
            statuses.push({
              channelType: 'messenger',
              channelAccountId: pageId,
              dedupeKey: `${midStr}:delivered:${watermark}`,
              providerMessageId: midStr,
              recipientId: senderId,
              status: 'delivered',
              timestampUtc: toIsoTimestamp(watermark || item.timestamp),
              rawSummary: { type: 'delivery', mid: midStr }
            });
          }
        }

        if (item?.read && typeof item.read.watermark === 'number') {
          const watermarkRaw = item.read.watermark;
          const watermarkMs = watermarkRaw > 1e12 ? watermarkRaw : watermarkRaw * 1000;
          if (senderId) {
            statuses.push({
              channelType: 'messenger',
              channelAccountId: pageId,
              dedupeKey: `read:${pageId}:${senderId}:${watermarkRaw}`,
              watermarkMs,
              recipientId: senderId,
              status: 'read',
              timestampUtc: toIsoTimestamp(watermarkRaw),
              rawSummary: { type: 'read', watermark: watermarkRaw }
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
    return sendMessengerTextMessage({
      graphApiVersion: credentials.graphApiVersion,
      pageId: message.channelAccountId,
      accessToken: credentials.accessToken,
      toPsid: message.recipientRawId,
      text: message.body || '',
      useHumanAgentTag: message.useHumanAgentTag,
      fetchFn: credentials.fetchFn
    });
  },

  mapError(err: unknown): ChannelErrorMapping {
    return mapMessengerError(err);
  }
};
