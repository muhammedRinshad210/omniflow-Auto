import type { ChannelErrorMapping } from '@omniflow/shared';
import {
  RETRYABLE_META_ERROR_CODES,
  buildErrorMapping,
  extractMetaError
} from '../meta/errorUtils.ts';

/**
 * Meta Graph API Error Code Mappings & Citations
 * Covers WhatsApp Cloud API and shared Meta Graph error codes.
 *
 * Official Documentation Sources:
 * 1. WhatsApp Cloud API Error Codes:
 *    https://developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes/
 * 2. Meta Graph API Error Handling:
 *    https://developers.facebook.com/docs/graph-api/guides/error-handling/
 * 3. Messenger Platform Error Codes:
 *    https://developers.facebook.com/docs/messenger-platform/error-codes/
 */

export interface MappedMetaError {
  code: number;
  isVerified: boolean;
  citationUrl: string;
  plainMessage: string;
}

export const VERIFIED_META_ERRORS: Record<number, MappedMetaError> = {
  190: {
    code: 190,
    isVerified: true,
    citationUrl: 'https://developers.facebook.com/docs/graph-api/guides/error-handling/',
    plainMessage: 'Your access token has expired or is invalid. Create a new one in Meta and paste it here.'
  },
  10: {
    code: 10,
    isVerified: true,
    citationUrl: 'https://developers.facebook.com/docs/graph-api/guides/error-handling/',
    plainMessage: 'Meta permission denied. Make sure your app and token have the required messaging permissions.'
  },
  200: {
    code: 200,
    isVerified: true,
    citationUrl: 'https://developers.facebook.com/docs/graph-api/guides/error-handling/',
    plainMessage: 'Meta permission denied. Check that your access token has messaging permissions for this account.'
  },
  230: {
    code: 230,
    isVerified: true,
    citationUrl: 'https://developers.facebook.com/docs/messenger-platform/error-codes/',
    plainMessage: 'Messaging permission is missing for this Page or Instagram account. Reconnect with full permissions.'
  },
  100: {
    code: 100,
    isVerified: true,
    citationUrl: 'https://developers.facebook.com/docs/graph-api/guides/error-handling/',
    plainMessage: 'Meta could not recognize this Account ID or request. Double-check the Account ID you pasted.'
  },
  803: {
    code: 803,
    isVerified: true,
    citationUrl: 'https://developers.facebook.com/docs/graph-api/guides/error-handling/',
    plainMessage: 'This Account ID does not exist in Meta. Please copy the exact ID from your Meta dashboard.'
  },
  4: {
    code: 4,
    isVerified: true,
    citationUrl: 'https://developers.facebook.com/docs/graph-api/guides/error-handling/',
    plainMessage: 'Meta rate limit reached. Please wait a couple of minutes and try again.'
  },
  17: {
    code: 17,
    isVerified: true,
    citationUrl: 'https://developers.facebook.com/docs/graph-api/guides/error-handling/',
    plainMessage: 'Meta rate limit reached for this account. Please wait a couple of minutes and try again.'
  },
  613: {
    code: 613,
    isVerified: true,
    citationUrl: 'https://developers.facebook.com/docs/graph-api/guides/error-handling/',
    plainMessage: 'Too many requests to Meta. Please wait a minute and try again.'
  },
  551: {
    code: 551,
    isVerified: true,
    citationUrl: 'https://developers.facebook.com/docs/messenger-platform/error-codes/',
    plainMessage: 'This person cannot receive messages from your page right now.'
  },
  10900: {
    code: 10900,
    isVerified: true,
    citationUrl: 'https://developers.facebook.com/docs/messenger-platform/error-codes/',
    plainMessage: 'This user cannot receive messages right now due to Meta messaging restrictions.'
  },
  10903: {
    code: 10903,
    isVerified: true,
    citationUrl: 'https://developers.facebook.com/docs/messenger-platform/error-codes/',
    plainMessage: 'The 24-hour messaging window has closed. Wait for the customer to message you again.'
  },
  2018278: {
    code: 2018278,
    isVerified: true,
    citationUrl: 'https://developers.facebook.com/docs/messenger-platform/error-codes/',
    plainMessage: 'The 24-hour messaging window has closed. The customer must send a new message first.'
  },
  131005: {
    code: 131005,
    isVerified: true,
    citationUrl: 'https://developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes/',
    plainMessage: 'WhatsApp permission denied. Verify that your Meta System User has the whatsapp_business_messaging permission.'
  },
  131047: {
    code: 131047,
    isVerified: true,
    citationUrl: 'https://developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes/',
    plainMessage: 'Customer care window expired (over 24 hours). The customer must send a new message or you must use an approved template.'
  },
  130429: {
    code: 130429,
    isVerified: true,
    citationUrl: 'https://developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes/',
    plainMessage: 'WhatsApp messaging rate limit reached. Outbound reply delayed.'
  },
  131026: {
    code: 131026,
    isVerified: true,
    citationUrl: 'https://developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes/',
    plainMessage: 'Message could not be delivered to this recipient on WhatsApp.'
  },
  132000: {
    code: 132000,
    isVerified: true,
    citationUrl: 'https://developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes/',
    plainMessage: 'The template parameter count does not match the approved WhatsApp template.'
  },
  132001: {
    code: 132001,
    isVerified: true,
    citationUrl: 'https://developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes/',
    plainMessage: 'This WhatsApp template does not exist or has not been approved yet.'
  }
};

/**
 * Maps a Meta numeric error code (and optional subcode) to a plain-language human message.
 */
export function mapMetaErrorCode(code?: number, details?: string, subcode?: number): string {
  if (subcode === 2534022) {
    return VERIFIED_META_ERRORS[10903].plainMessage;
  }
  if (typeof code === 'number' && VERIFIED_META_ERRORS[code]) {
    return VERIFIED_META_ERRORS[code].plainMessage;
  }

  const codeStr = typeof code === 'number' ? `Meta error code: ${code}` : 'Unknown error';
  const detailsStr = details ? ` - ${details}` : '';
  return `WhatsApp message delivery failed (${codeStr}${detailsStr}).`;
}

/**
 * ChannelAdapter.mapError implementation for WhatsApp Cloud API.
 */
export function mapWhatsAppError(err: unknown): ChannelErrorMapping {
  const parsed = extractMetaError(err);
  if (parsed.isNetworkOrTimeout) {
    return buildErrorMapping(
      undefined,
      parsed.isTimeout
        ? 'Request timed out after 10 seconds while contacting WhatsApp servers.'
        : parsed.rawMessage || 'Network error contacting WhatsApp servers',
      true
    );
  }
  const message = mapMetaErrorCode(parsed.code, parsed.details, parsed.subcode);
  const retryable = parsed.code !== undefined && RETRYABLE_META_ERROR_CODES.has(parsed.code);
  return buildErrorMapping(parsed.code, message, retryable);
}
