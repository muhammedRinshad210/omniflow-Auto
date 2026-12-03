import { Hono } from 'hono';
import type { Env } from '../../types/env.ts';
import { handleWebhookPost, handleWebhookVerify } from '../../services/webhookPipeline.ts';

export type MessagingChannelType = 'messenger' | 'facebook' | 'instagram';

/**
 * Shared webhook router for Messenger (/messenger + backward-compatible /facebook alias)
 * and Instagram Messaging (/instagram). Delegates to the unified ChannelAdapter pipeline.
 */
export function createMessagingWebhookRouter(channelType: MessagingChannelType) {
  const routeName = channelType;
  const canonicalChannel = channelType === 'facebook' ? 'messenger' : channelType;
  const router = new Hono<{ Bindings: Env }>();

  router.get(`/${routeName}`, (c) => handleWebhookVerify(c));
  router.post(`/${routeName}`, (c) => handleWebhookPost(c, canonicalChannel));

  return router;
}
