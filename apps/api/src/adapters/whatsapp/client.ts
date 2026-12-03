import type {
  ChannelAdapter,
  ChannelErrorMapping,
  ChannelSendCredentials,
  ChannelSendResult,
  MessageType,
  NormalizedInboundEvent,
  NormalizedOutboundMessage,
  NormalizedStatusEvent
} from '@omniflow/shared';
import { maskPhoneNumber, normalizePhoneNumber } from '../../services/masking.ts';
import { mapWhatsAppError } from './errors.ts';

export interface SendWhatsAppTextMessageParams {
  graphApiVersion?: string;
  phoneNumberId: string;
  accessToken: string;
  toWaId: string;
  text: string;
  fetchFn?: typeof fetch;
}

export interface SendWhatsAppTemplateMessageParams {
  graphApiVersion?: string;
  phoneNumberId: string;
  accessToken: string;
  toWaId: string;
  templateName: string;
  languageCode: string;
  params?: string[];
  components?: unknown[];
  fetchFn?: typeof fetch;
}

export type SendWhatsAppResult = ChannelSendResult;

const SUPPORTED_MSG_TYPES = new Set<MessageType>([
  'text',
  'image',
  'video',
  'audio',
  'document',
  'interactive',
  'template'
]);

function toMessageType(raw: unknown): MessageType {
  if (typeof raw === 'string' && SUPPORTED_MSG_TYPES.has(raw as MessageType)) {
    return raw as MessageType;
  }
  return 'text';
}

function toIsoTimestamp(unixSeconds: unknown): string {
  const num = Number(unixSeconds);
  if (Number.isFinite(num) && num > 0) {
    return new Date(num * 1000).toISOString();
  }
  return new Date().toISOString();
}

async function postWhatsAppGraph(params: {
  graphApiVersion?: string;
  phoneNumberId: string;
  accessToken: string;
  payload: Record<string, unknown>;
  fetchFn?: typeof fetch;
}): Promise<SendWhatsAppResult> {
  const version = params.graphApiVersion || 'v22.0';
  const url = `https://graph.facebook.com/${version}/${params.phoneNumberId}/messages`;
  const fetchImpl = params.fetchFn || fetch;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10_000);

  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.accessToken}`
      },
      body: JSON.stringify(params.payload),
      signal: controller.signal
    });

    clearTimeout(timeoutId);

    const data = (await res.json()) as {
      messages?: Array<{ id: string }>;
      error?: {
        message?: string;
        code?: number;
        error_subcode?: number;
        error_data?: { details?: string };
      };
    };

    if (res.ok && data.messages && data.messages.length > 0) {
      return {
        success: true,
        messageId: data.messages[0].id
      };
    }

    const mapped = mapWhatsAppError(data);
    return {
      success: false,
      errorCode: mapped.code,
      errorMessage: mapped.message,
      retryable: mapped.retryable
    };
  } catch (err: unknown) {
    clearTimeout(timeoutId);
    const mapped = mapWhatsAppError(err);
    return {
      success: false,
      errorMessage: mapped.message,
      retryable: mapped.retryable
    };
  }
}

/**
 * Meta Graph API Outbound Text Message Client
 * Endpoint: POST https://graph.facebook.com/{version}/{phone_number_id}/messages
 */
export async function sendWhatsAppTextMessage(
  params: SendWhatsAppTextMessageParams
): Promise<SendWhatsAppResult> {
  return postWhatsAppGraph({
    graphApiVersion: params.graphApiVersion,
    phoneNumberId: params.phoneNumberId,
    accessToken: params.accessToken,
    fetchFn: params.fetchFn,
    payload: {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: params.toWaId,
      type: 'text',
      text: {
        preview_url: false,
        body: params.text
      }
    }
  });
}

/**
 * Meta Graph API Outbound Approved Template Client
 * Endpoint: POST https://graph.facebook.com/{version}/{phone_number_id}/messages
 */
export async function sendWhatsAppTemplateMessage(
  params: SendWhatsAppTemplateMessageParams
): Promise<SendWhatsAppResult> {
  const components =
    Array.isArray(params.components) && params.components.length > 0
      ? params.components
      : Array.isArray(params.params) && params.params.length > 0
        ? [
            {
              type: 'body',
              parameters: params.params.map((text) => ({ type: 'text', text: String(text) }))
            }
          ]
        : undefined;

  return postWhatsAppGraph({
    graphApiVersion: params.graphApiVersion,
    phoneNumberId: params.phoneNumberId,
    accessToken: params.accessToken,
    fetchFn: params.fetchFn,
    payload: {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: params.toWaId,
      type: 'template',
      template: {
        name: params.templateName,
        language: { code: params.languageCode || 'en_US' },
        ...(components ? { components } : {})
      }
    }
  });
}

/**
 * ChannelAdapter implementation for WhatsApp Business Cloud API.
 */
export const whatsappAdapter: ChannelAdapter = {
  channelType: 'whatsapp',

  parseWebhook(rawPayload: unknown): NormalizedInboundEvent[] {
    const payload = rawPayload as any;
    const entries = payload?.entry;
    if (!Array.isArray(entries)) return [];

    const events: NormalizedInboundEvent[] = [];

    for (const entry of entries) {
      const changes = entry?.changes;
      if (!Array.isArray(changes)) continue;

      for (const change of changes) {
        if (change?.field !== 'messages') continue;
        const value = change?.value;
        const phoneNumberId = value?.metadata?.phone_number_id ? String(value.metadata.phone_number_id) : '';
        if (!phoneNumberId || !Array.isArray(value?.messages)) continue;

        const profileName = value?.contacts?.[0]?.profile?.name
          ? String(value.contacts[0].profile.name)
          : undefined;

        for (const msg of value.messages) {
          const wamid = msg?.id ? String(msg.id) : '';
          if (!wamid) continue;

          const rawFrom = String(msg?.from || '');
          const normalizedFrom = normalizePhoneNumber(rawFrom);
          if (!normalizedFrom) continue;

          const rawType = String(msg?.type || 'text');
          const messageType = toMessageType(rawType);
          const body =
            rawType === 'text'
              ? String(msg?.text?.body || '')
              : rawType === 'button'
                ? String(msg?.button?.text || '[BUTTON received]')
                : rawType === 'interactive'
                  ? String(
                      msg?.interactive?.button_reply?.title ||
                        msg?.interactive?.list_reply?.title ||
                        '[INTERACTIVE received]'
                    )
                  : `[${rawType.toUpperCase()} received]`;

          events.push({
            tenantId: '',
            channelType: 'whatsapp',
            channelAccountId: phoneNumberId,
            providerEventId: wamid,
            dedupeKey: wamid,
            senderRawId: normalizedFrom,
            senderDisplayName: profileName,
            messageType,
            body,
            timestampUtc: toIsoTimestamp(msg?.timestamp),
            rawSummary: {
              type: 'message',
              messageType: rawType,
              fromMasked: maskPhoneNumber(rawFrom),
              timestamp: msg?.timestamp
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
    const validStatuses = new Set(['sent', 'delivered', 'read', 'failed']);

    for (const entry of entries) {
      const changes = entry?.changes;
      if (!Array.isArray(changes)) continue;

      for (const change of changes) {
        if (change?.field !== 'messages') continue;
        const value = change?.value;
        const phoneNumberId = value?.metadata?.phone_number_id ? String(value.metadata.phone_number_id) : '';
        if (!phoneNumberId || !Array.isArray(value?.statuses)) continue;

        for (const st of value.statuses) {
          const wamid = st?.id ? String(st.id) : '';
          const status = st?.status ? String(st.status) : '';
          if (!wamid || !validStatuses.has(status)) continue;

          const dedupeKey = `${wamid}:${status}:${st?.timestamp ?? ''}`;
          statuses.push({
            channelType: 'whatsapp',
            channelAccountId: phoneNumberId,
            dedupeKey,
            providerMessageId: wamid,
            status: status as NormalizedStatusEvent['status'],
            timestampUtc: toIsoTimestamp(st?.timestamp),
            errorCode: typeof st?.errors?.[0]?.code === 'number' ? st.errors[0].code : undefined,
            errorDetails:
              st?.errors?.[0]?.error_data?.details || st?.errors?.[0]?.title || undefined,
            rawSummary: {
              type: 'status',
              status,
              wamid,
              timestamp: st?.timestamp
            }
          });
        }
      }
    }

    return statuses;
  },

  async send(
    message: NormalizedOutboundMessage,
    credentials: ChannelSendCredentials
  ): Promise<ChannelSendResult> {
    if (message.messageType === 'template' && message.templateName) {
      return sendWhatsAppTemplateMessage({
        graphApiVersion: credentials.graphApiVersion,
        phoneNumberId: message.channelAccountId,
        accessToken: credentials.accessToken,
        toWaId: message.recipientRawId,
        templateName: message.templateName,
        languageCode: message.templateLanguage || 'en_US',
        params: message.templateParams,
        components: message.templateComponents,
        fetchFn: credentials.fetchFn
      });
    }

    return sendWhatsAppTextMessage({
      graphApiVersion: credentials.graphApiVersion,
      phoneNumberId: message.channelAccountId,
      accessToken: credentials.accessToken,
      toWaId: message.recipientRawId,
      text: message.body || '',
      fetchFn: credentials.fetchFn
    });
  },

  mapError(err: unknown): ChannelErrorMapping {
    return mapWhatsAppError(err);
  }
};
