import type { ChannelAdapter, ChannelType } from '@omniflow/shared';
import { whatsappAdapter } from './whatsapp/client.ts';
import { instagramAdapter } from './instagram/client.ts';
import { messengerAdapter } from './messenger/client.ts';

const ADAPTERS: Record<ChannelType, ChannelAdapter> = {
  whatsapp: whatsappAdapter,
  instagram: instagramAdapter,
  messenger: messengerAdapter
};

export function getChannelAdapter(channelType: ChannelType): ChannelAdapter {
  return ADAPTERS[channelType];
}
