/**
 * OmniFlow Shared Core Types & Interfaces
 * Channel-agnostic data transfer objects (DTOs), domain models, and ChannelAdapter contract.
 */

export type ChannelType = 'whatsapp' | 'instagram' | 'messenger';

export type ChannelLoginType = 'instagram_login' | 'facebook_login';

export type MessageDirection = 'inbound' | 'outbound';

export type SenderType = 'customer' | 'bot' | 'human_agent';

export type MessageType =
  | 'text'
  | 'image'
  | 'video'
  | 'audio'
  | 'document'
  | 'interactive'
  | 'template';

export type DeliveryStatus = 'pending' | 'sent' | 'delivered' | 'read' | 'failed';

export type ConversationStatus = 'open' | 'closed' | 'archived';

export type HandoverState = 'bot' | 'human_requested' | 'human_assigned';

export type TriggerType =
  | 'keyword_exact'
  | 'keyword_contains'
  | 'greeting'
  | 'default_fallback'
  | 'out_of_hours';

export type ResponseType = 'text' | 'template' | 'handover';

/**
 * Normalized Inbound Event DTO produced by channel adapters.
 * The shared automation engine consumes only this normalized format.
 */
export interface NormalizedInboundEvent {
  tenantId: string;
  channelType: ChannelType;
  channelAccountId: string;
  providerEventId: string;
  dedupeKey: string;
  senderRawId: string; // The raw recipient ID (wa_id, IGSID, PSID) to be encrypted at rest
  senderDisplayName?: string;
  messageType: MessageType;
  body?: string;
  mediaUrl?: string;
  mediaMimeType?: string;
  timestampUtc: string; // ISO-8601 with Z
  rawSummary: Record<string, unknown>;
}

/**
 * Normalized Delivery / Read Status Event DTO produced by channel adapters.
 */
export interface NormalizedStatusEvent {
  channelType: ChannelType;
  channelAccountId: string;
  dedupeKey: string;
  providerMessageId?: string;
  watermarkMs?: number;
  recipientId?: string;
  status: 'sent' | 'delivered' | 'read' | 'failed';
  timestampUtc: string;
  errorCode?: number;
  errorDetails?: string;
  rawSummary: Record<string, unknown>;
}

/**
 * Normalized Outbound Message Request DTO dispatched to channel adapters.
 */
export interface NormalizedOutboundMessage {
  tenantId: string;
  channelType: ChannelType;
  channelAccountId: string;
  recipientRawId: string; // Decrypted wa_id, IGSID, or PSID
  messageType: MessageType;
  body?: string;
  templateName?: string;
  templateLanguage?: string;
  templateParams?: string[];
  templateComponents?: unknown[];
  useHumanAgentTag?: boolean;
  conversationId: string;
}

export interface ChannelSendCredentials {
  accessToken: string;
  graphApiVersion?: string;
  loginType?: ChannelLoginType;
  pageId?: string | null;
  fetchFn?: typeof fetch;
}

export interface ChannelSendResult {
  success: boolean;
  messageId?: string;
  errorCode?: number;
  errorMessage?: string;
  retryable?: boolean;
}

export interface ChannelErrorMapping {
  code?: number;
  message: string;
  retryable: boolean;
}

/**
 * Unified ChannelAdapter contract implemented by WhatsApp, Instagram, and Messenger.
 */
export interface ChannelAdapter {
  readonly channelType: ChannelType;
  parseWebhook(rawPayload: unknown): NormalizedInboundEvent[];
  parseStatusEvents?(rawPayload: unknown): NormalizedStatusEvent[];
  send(message: NormalizedOutboundMessage, credentials: ChannelSendCredentials): Promise<ChannelSendResult>;
  mapError(err: unknown): ChannelErrorMapping;
}

/**
 * Health check response payload
 */
export interface HealthResponse {
  status: 'ok' | 'degraded' | 'error';
  app: string;
  version: string;
  timestamp: string;
  environment: string;
  uptimeSeconds: number;
}
