import { Hono } from 'hono';
import type { Env } from '../../types/env.ts';
import { handleWebhookPost, handleWebhookVerify } from '../../services/webhookPipeline.ts';

export const whatsappWebhookRouter = new Hono<{ Bindings: Env }>();

whatsappWebhookRouter.get('/whatsapp', (c) => handleWebhookVerify(c));
whatsappWebhookRouter.post('/whatsapp', (c) => handleWebhookPost(c, 'whatsapp'));
