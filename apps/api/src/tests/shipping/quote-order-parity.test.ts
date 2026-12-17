// El envío cotizado y el envío cobrado por createOrder salen de la misma función: para la misma
// dirección, ítems y canal tienen que coincidir. Google y la config de envío son fakes globales.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as orderDomain from '../../modules/orders/order.domain.js';
import * as botDomain from '../../modules/bot/bot.domain.js';
import * as addressRepository from '../../modules/addresses/address.repository.js';
import { quoteShipping } from '../../modules/shipping/shipping-quote.js';
import { googleMapsFake } from '../fakes/google-maps.fake.js';
import { shippingSettingsFake } from '../fakes/shipping-settings.fake.js';
import {
  createTestUser,
  createTestAddress,
  createTestShipping,
  createTestTier,
  deleteTestTiers,
  type TestTier
} from '../helpers.js';

describe('paridad cotización / pedido', () => {
  let userId: string;
  let addressId: string;
  let carrierId: string;

  beforeEach(async () => {
    userId = (await createTestUser()).id;
    addressId = (await createTestAddress(userId)).id;
    carrierId = (await createTestShipping(1500)).carrierId;
    googleMapsFake.setDistance(18040);
  });

  it('web: quoteShipping con el subtotal del servidor == shipping_cost del pedido', async () => {
    shippingSettingsFake.setChannel('web', { price_per_km: 1700 });
    const webTier = await createTestTier(10);
    const { order } = await orderDomain.createOrder(userId, {
      shipping_address_id: addressId,
      shipping_carrier_id: carrierId,
      payment_method: 'manual',
      items: [{ product_id: webTier.productId, price_list_id: webTier.priceListId, quantity: 1 }]
    });

    const address = (await addressRepository.findAddressById(addressId))!;
    const quote = await quoteShipping({ channel: 'web', address, subtotal: order.subtotal });

    expect(quote.error).toBeNull();
    expect(quote.option?.price).toBe(order.shipping_cost);
    expect(quote.option?.distance_km).toBe(order.shipping_distance_km);
  });

  describe('bot', () => {
    let tier: TestTier;
    beforeEach(async () => {
      tier = await createTestTier(50, 2);
    });
    afterEach(async () => {
      await deleteTestTiers([tier.tierId]);
    });

    it('/quote del bot == shipping_cost del pedido whatsapp', async () => {
      shippingSettingsFake.setChannel('bot', { price_per_km: 900 });
      const quote = await botDomain.quote({
        customer_id: userId,
        shipping_address_id: addressId,
        items: [{ product_id: tier.productId, price_list_id: tier.priceListId, quantity: 1 }]
      } as Parameters<typeof botDomain.quote>[0]);

      const { order } = await orderDomain.createOrder(
        userId,
        {
          shipping_address_id: addressId,
          shipping_carrier_id: carrierId,
          payment_method: 'manual',
          items: [{ product_id: tier.productId, price_list_id: tier.priceListId, quantity: 1 }]
        },
        { channel: 'whatsapp' }
      );

      expect(quote.shipping?.error).toBeNull();
      expect(quote.shipping?.options[0].price).toBe(order.shipping_cost);
    });
  });
});
