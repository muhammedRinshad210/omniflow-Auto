import type { ChannelErrorMapping } from '@omniflow/shared';

export const RETRYABLE_META_ERROR_CODES = new Set<number>([
  4,      // App call limit reached
  17,     // User request limit reached
  32,     // Page request limit reached
  613,    // Calls to this API have exceeded the rate limit
  130429, // WhatsApp Cloud API throughput limit
  131016, // WhatsApp service temporarily unavailable
  131048  // WhatsApp spam rate limit
]);

export interface ParsedMetaError {
  code?: number;
  subcode?: number;
  details?: string;
  isNetworkOrTimeout: boolean;
  isTimeout: boolean;
  rawMessage?: string;
}

export function extractMetaError(err: unknown): ParsedMetaError {
  if (err && typeof err === 'object') {
    const anyErr = err as any;
    if (anyErr instanceof Error) {
      const isTimeout = anyErr.name === 'AbortError';
      return {
        isNetworkOrTimeout: true,
        isTimeout,
        rawMessage: anyErr.message
      };
    }
    const errObj = anyErr.error && typeof anyErr.error === 'object' ? anyErr.error : anyErr;
    const code = typeof errObj.code === 'number' ? errObj.code : undefined;
    const subcode = typeof errObj.error_subcode === 'number' ? errObj.error_subcode : undefined;
    const details =
      (typeof errObj.error_data?.details === 'string' && errObj.error_data.details) ||
      (typeof errObj.message === 'string' && errObj.message) ||
      undefined;
    return {
      code,
      subcode,
      details,
      isNetworkOrTimeout: false,
      isTimeout: false
    };
  }
  return {
    isNetworkOrTimeout: typeof err === 'string',
    isTimeout: false,
    rawMessage: typeof err === 'string' ? err : undefined
  };
}

export function buildErrorMapping(
  code: number | undefined,
  message: string,
  retryable: boolean
): ChannelErrorMapping {
  return { code, message, retryable };
}
