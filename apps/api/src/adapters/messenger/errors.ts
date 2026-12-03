import type { ChannelErrorMapping } from '@omniflow/shared';
import {
  RETRYABLE_META_ERROR_CODES,
  buildErrorMapping,
  extractMetaError
} from '../meta/errorUtils.ts';

export const MESSENGER_ERRORS: Record<number, string> = {
  190: 'Your Facebook Page access token has expired or is invalid. Create a new one in Meta and paste it here.',
  10: 'Messenger permission denied. Verify that your app has pages_messaging permission.',
  200: 'Messenger permission denied. Check that your Page access token has pages_messaging permission.',
  230: 'Messaging permission is missing for this Facebook Page. Reconnect with pages_messaging permission.',
  100: 'Meta could not recognize this Facebook Page ID or parameter. Double-check the Page ID in Channels.',
  803: 'This Facebook Page ID does not exist. Please copy the exact Page ID from Meta.',
  4: 'Facebook Messenger rate limit reached. Please wait a couple of minutes and try again.',
  17: 'Facebook Messenger rate limit reached for this Page. Please wait a couple of minutes and try again.',
  613: 'Too many requests to Facebook Messenger. Please wait a minute and try again.',
  551: 'This person cannot receive messages from your Facebook Page right now.',
  10900: 'This person cannot receive messages right now due to Messenger policy restrictions.',
  10903: 'The 24-hour Messenger window has closed. Wait for the customer to message you again or enable the Human Agent tag.',
  2018001: 'No matching Messenger user was found for this Page.',
  2018278: 'The 24-hour Messenger window has closed. The customer must send a new message first.'
};

export function mapMessengerErrorCode(code?: number, details?: string, subcode?: number): string {
  if (subcode === 2534022) {
    return MESSENGER_ERRORS[10903];
  }
  if (typeof code === 'number' && MESSENGER_ERRORS[code]) {
    return MESSENGER_ERRORS[code];
  }
  const codeStr = typeof code === 'number' ? `Meta error code: ${code}` : 'Unknown error';
  const detailsStr = details ? ` - ${details}` : '';
  return `Messenger message failed (${codeStr}${detailsStr}).`;
}

export function mapMessengerError(err: unknown): ChannelErrorMapping {
  const parsed = extractMetaError(err);
  if (parsed.isNetworkOrTimeout) {
    return buildErrorMapping(
      undefined,
      parsed.isTimeout
        ? 'Request timed out after 10 seconds while contacting Facebook servers.'
        : parsed.rawMessage || 'Network error contacting Facebook servers',
      true
    );
  }
  const message = mapMessengerErrorCode(parsed.code, parsed.details, parsed.subcode);
  const retryable = parsed.code !== undefined && RETRYABLE_META_ERROR_CODES.has(parsed.code);
  return buildErrorMapping(parsed.code, message, retryable);
}
