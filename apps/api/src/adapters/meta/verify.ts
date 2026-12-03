import { mapMetaErrorCode } from '../whatsapp/errors.ts';
import { mapInstagramError } from '../instagram/errors.ts';
import { mapMessengerError } from '../messenger/errors.ts';
import type { ChannelLoginType, ChannelType } from '@omniflow/shared';

export interface VerifyChannelConnectionParams {
  channelType: ChannelType;
  accountId: string;
  accessToken: string;
  loginType?: ChannelLoginType;
  graphApiVersion?: string;
  fetchFn?: typeof fetch;
}

export interface VerifyChannelConnectionResult {
  ok: boolean;
  status: 'active' | 'expired' | 'disconnected';
  displayName?: string | null;
  displayPhoneNumber?: string | null;
  errorCode?: number;
  errorPlain?: string | null;
}

const FIELDS_BY_CHANNEL: Record<ChannelType, string> = {
  whatsapp: 'id,display_phone_number,verified_name',
  instagram: 'id,username,name',
  messenger: 'id,name'
};

/**
 * Verifies a stored channel connection against the Meta Graph API:
 * - Instagram with instagram_login -> https://graph.instagram.com/{version}/{account_id}?fields=...
 * - All others -> https://graph.facebook.com/{version}/{account_id}?fields=...
 * Uses Authorization: Bearer header so access tokens never appear in URLs.
 */
export async function verifyChannelConnection(
  params: VerifyChannelConnectionParams
): Promise<VerifyChannelConnectionResult> {
  const version = params.graphApiVersion || 'v22.0';
  const fields = FIELDS_BY_CHANNEL[params.channelType];
  const host =
    params.channelType === 'instagram' && (params.loginType || 'instagram_login') === 'instagram_login'
      ? 'https://graph.instagram.com'
      : 'https://graph.facebook.com';
  const url = `${host}/${version}/${encodeURIComponent(params.accountId)}?fields=${fields}`;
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
      id?: string;
      name?: string;
      username?: string;
      verified_name?: string;
      display_phone_number?: string;
      error?: {
        code?: number;
        error_subcode?: number;
        message?: string;
        error_data?: { details?: string };
      };
    };

    if (res.ok && data.id) {
      const displayName =
        params.channelType === 'whatsapp'
          ? data.verified_name || null
          : data.name || (data.username ? `@${data.username}` : null);
      const displayPhoneNumber =
        params.channelType === 'whatsapp' ? data.display_phone_number || null : null;

      return {
        ok: true,
        status: 'active',
        displayName,
        displayPhoneNumber,
        errorPlain: null
      };
    }

    const mapped =
      params.channelType === 'instagram'
        ? mapInstagramError(data)
        : params.channelType === 'messenger'
          ? mapMessengerError(data)
          : {
              code: data.error?.code,
              message: mapMetaErrorCode(
                data.error?.code,
                data.error?.error_data?.details || data.error?.message,
                data.error?.error_subcode
              ),
              retryable: false
            };

    return {
      ok: false,
      status: mapped.code === 190 ? 'expired' : 'disconnected',
      errorCode: mapped.code,
      errorPlain: mapped.message
    };
  } catch (err: unknown) {
    clearTimeout(timeoutId);
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      status: 'disconnected',
      errorPlain: isAbort
        ? 'Meta did not respond within 10 seconds. Please check your connection and try again.'
        : 'Could not reach Meta servers right now. Please try again.'
    };
  }
}
