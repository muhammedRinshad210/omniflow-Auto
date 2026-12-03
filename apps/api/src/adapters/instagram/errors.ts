import type { ChannelErrorMapping } from '@omniflow/shared';
import {
  RETRYABLE_META_ERROR_CODES,
  buildErrorMapping,
  extractMetaError
} from '../meta/errorUtils.ts';

export const INSTAGRAM_ERRORS: Record<number, string> = {
  190: 'Your Instagram access token has expired or is invalid. Create a new one in Meta and paste it here.',
  10: 'Instagram messaging permission denied. Check that your app has instagram_manage_messages or instagram_business_manage_messages.',
  200: 'Instagram permission denied. Check that your access token has messaging permissions for this account.',
  230: 'Instagram messaging permission is missing for this account. Reconnect with full permissions.',
  100: 'Meta could not recognize this Instagram Account ID or parameter. Double-check the ID in Channels.',
  803: 'This Instagram Account ID does not exist. Please copy the exact ID from Meta.',
  4: 'Instagram API rate limit reached. Please wait a couple of minutes and try again.',
  17: 'Instagram API rate limit reached for this account. Please wait a couple of minutes and try again.',
  613: 'Too many requests to Instagram. Please wait a minute and try again.',
  551: 'This Instagram user cannot receive messages from your account right now.',
  10900: 'This Instagram user cannot receive messages right now due to Meta messaging restrictions.',
  10903: 'The 24-hour Instagram messaging window has closed. Wait for the customer to message you again or use an approved Human Agent tag.',
  2018278: 'The 24-hour Instagram messaging window has closed. The customer must send a new message first.'
};

export function mapInstagramErrorCode(code?: number, details?: string, subcode?: number): string {
  if (subcode === 2534022) {
    return INSTAGRAM_ERRORS[10903];
  }
  if (typeof code === 'number' && INSTAGRAM_ERRORS[code]) {
    return INSTAGRAM_ERRORS[code];
  }
  const codeStr = typeof code === 'number' ? `Meta error code: ${code}` : 'Unknown error';
  const detailsStr = details ? ` - ${details}` : '';
  return `Instagram message failed (${codeStr}${detailsStr}).`;
}

export function mapInstagramError(err: unknown): ChannelErrorMapping {
  const parsed = extractMetaError(err);
  if (parsed.isNetworkOrTimeout) {
    return buildErrorMapping(
      undefined,
      parsed.isTimeout
        ? 'Request timed out after 10 seconds while contacting Instagram servers.'
        : parsed.rawMessage || 'Network error contacting Instagram servers',
      true
    );
  }
  const message = mapInstagramErrorCode(parsed.code, parsed.details, parsed.subcode);
  const retryable = parsed.code !== undefined && RETRYABLE_META_ERROR_CODES.has(parsed.code);
  return buildErrorMapping(parsed.code, message, retryable);
}
