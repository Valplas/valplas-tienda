import type { SalesChannel } from '../orders/order.types.js';

/** Canal de precio: la web (y admin/legacy) usa `price_list_id`; el bot de WhatsApp usa `bot_price_list_id`. */
export type PriceChannel = 'web' | 'bot';

export const PRICE_LIST_COLUMN: Readonly<
  Record<PriceChannel, 'price_list_id' | 'bot_price_list_id'>
> = {
  web: 'price_list_id',
  bot: 'bot_price_list_id'
};

export function priceChannelForSalesChannel(channel: SalesChannel): PriceChannel {
  return channel === 'whatsapp' ? 'bot' : 'web';
}
