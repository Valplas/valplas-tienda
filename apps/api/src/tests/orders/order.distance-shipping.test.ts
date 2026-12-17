// apps/api/src/tests/orders/order.distance-shipping.test.ts
//
// El envío se COBRA por distancia con la misma función que la cotización (quoteShipping), en web y
// bot, y la edición del admin con `recalculate` recotiza igual. Google y la configuración de envío
// son fakes globales (setup.ts); la DB es real. payment_method 'manual' para no invocar a MP.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as orderDomain from '../../modules/orders/order.domain.js';
import * as addressDomain from '../../modules/addresses/address.domain.js';
import * as addressRepository from '../../modules/addresses/address.repository.js';
import { quoteShipping } from '../../modules/shipping/shipping-quote.js';
import { googleMapsFake } from '../fakes/google-maps.fake.js';
import { shippingSettingsFake } from '../fakes/shipping-settings.fake.js';
import { query } from '../../infrastructure/database/client.js';
import {
  createTestUser,
  createTestAddress,
  createTestShipping,
  createTestTier,
  deleteTestTiers,
  type TestTier
} from '../helpers.js';

const BANDS = [{ max_km: 20, min_amount: 55000 }];

describe('pedidos: envío por distancia', () => {
  let userId: string;
  let addressId: string;
  let carrierId: string;
  let productId: string;
  let webPriceListId: string;

  beforeEach(async () => {
    userId = (await createTestUser()).id;
    addressId = (await createTestAddress(userId)).id;
    carrierId = (await createTestShipping(1500)).carrierId;
    const baseTier = await createTestTier(10);
    productId = baseTier.productId;
    webPriceListId = baseTier.priceListId;
  });

  const input = (
    carrier = carrierId,
    items?: { product_id: string; price_list_id: string; quantity: number }[]
  ) => ({
    shipping_address_id: addressId,
    shipping_carrier_id: carrier,
    payment_method: 'manual' as const,
    items: items ?? [{ product_id: productId, price_list_id: webPriceListId, quantity: 1 }]
  });

  async function orderCount(): Promise<number> {
    const r = await query<{ n: string }>(
      'SELECT COUNT(*)::text AS n FROM orders WHERE user_id = $1',
      [userId]
    );
    return Number(r.rows[0].n);
  }

  describe('createOrder web', () => {
    it('cobra por km, guarda la distancia y el total suma el envío', async () => {
      shippingSettingsFake.setChannel('web', { price_per_km: 2000, free_shipping_bands: BANDS });
      googleMapsFake.setDistance(18040);

      const { order } = await orderDomain.createOrder(userId, input());

      expect(order.subtotal).toBeLessThan(55000);
      expect(order.shipping_cost).toBe(36200);
      expect(order.shipping_distance_km).toBe(18.1);
      expect(order.shipping_price_per_km).toBe(2000);
      expect(order.shipping_free_from).toBe(55000);
      expect(order.total).toBeCloseTo(order.subtotal + 36200, 2);
    });

    it('un carrier distinto del configurado para el canal -> INVALID_CARRIER', async () => {
      const other = await query<{ id: string }>(
        `INSERT INTO shipping_carriers (name, code, is_active)
         VALUES ('vitest-otro', 'vitest-otro-' || floor(random()*1e9)::text, true) RETURNING id`
      );

      await expect(orderDomain.createOrder(userId, input(other.rows[0].id))).rejects.toMatchObject({
        code: 'INVALID_CARRIER',
        statusCode: 400
      });
      expect(await orderCount()).toBe(0);
    });

    it('canal inactivo -> SHIPPING_NOT_CONFIGURED sin crear pedido', async () => {
      shippingSettingsFake.setChannel('web', { is_active: false });

      await expect(orderDomain.createOrder(userId, input())).rejects.toMatchObject({
        code: 'SHIPPING_NOT_CONFIGURED',
        statusCode: 400
      });
      expect(await orderCount()).toBe(0);
    });

    it('dirección no ubicable -> ADDRESS_NOT_LOCATED', async () => {
      googleMapsFake.setGeocode({ status: 'not_found' });

      await expect(orderDomain.createOrder(userId, input())).rejects.toMatchObject({
        code: 'ADDRESS_NOT_LOCATED',
        statusCode: 400
      });
      expect(await orderCount()).toBe(0);
    });

    it('cotizar, editar la dirección y crear: se cobra la distancia de la dirección nueva', async () => {
      googleMapsFake.setDistance(18040);
      const address = (await addressRepository.findAddressById(addressId))!;
      const quote = await quoteShipping({ channel: 'web', address, subtotal: 1000 });
      expect(quote.option?.distance_km).toBe(18.1);

      await addressDomain.updateAddress(addressId, userId, { street_number: '999' });
      googleMapsFake.setDistance(25000);

      const { order } = await orderDomain.createOrder(userId, input());

      expect(order.shipping_distance_km).toBe(25);
      expect(order.shipping_cost).toBe(25 * 1500);
    });

    it('el envío gratis depende del subtotal real del pedido, no del de la cotización', async () => {
      shippingSettingsFake.setChannel('web', { free_shipping_bands: BANDS });
      const address = (await addressRepository.findAddressById(addressId))!;
      const huge = await quoteShipping({ channel: 'web', address, subtotal: 999999 });
      expect(huge.option?.price).toBe(0);

      const { order } = await orderDomain.createOrder(userId, input());

      expect(order.subtotal).toBeLessThan(55000);
      expect(order.shipping_cost).toBe(1500);
    });
  });

  describe('createOrder bot (whatsapp)', () => {
    let tier: TestTier;
    beforeEach(async () => {
      tier = await createTestTier(50, 2);
    });
    afterEach(async () => {
      await deleteTestTiers([tier.tierId]);
    });

    it('a pinned address stores its point on the order (whatsapp)', async () => {
      await query(
        `UPDATE user_addresses
         SET geocode_status = 'pinned', latitude = -34.6037, longitude = -58.3816, place_id = NULL
         WHERE id = $1`,
        [addressId]
      );

      const { order } = await orderDomain.createOrder(
        userId,
        {
          ...input(carrierId, undefined),
          items: [{ product_id: tier.productId, price_list_id: tier.priceListId, quantity: 1 }]
        },
        { channel: 'whatsapp' }
      );

      expect(order.sales_channel).toBe('whatsapp');
      expect(order.shipping_latitude).toBe(-34.6037);
      expect(order.shipping_longitude).toBe(-58.3816);
    });

    it('cobra con la configuración del canal bot, no la web', async () => {
      shippingSettingsFake.setChannel('web', { price_per_km: 9999 });
      shippingSettingsFake.setChannel('bot', { price_per_km: 500 });
      googleMapsFake.setDistance(10000);

      const { order } = await orderDomain.createOrder(
        userId,
        {
          ...input(carrierId, undefined),
          items: [{ product_id: tier.productId, price_list_id: tier.priceListId, quantity: 1 }]
        },
        { channel: 'whatsapp' }
      );

      expect(order.sales_channel).toBe('whatsapp');
      expect(order.shipping_cost).toBe(5000);
      expect(order.shipping_distance_km).toBe(10);
      expect(order.shipping_price_per_km).toBe(500);
    });
  });

  describe('punto de entrega de una dirección ubicada con el pin de WhatsApp', () => {
    async function pinAddress(id: string): Promise<void> {
      await query(
        `UPDATE user_addresses
         SET geocode_status = 'pinned', latitude = -34.6037, longitude = -58.3816, place_id = NULL
         WHERE id = $1`,
        [id]
      );
    }

    it('a pinned address stores its point on the order (web)', async () => {
      await pinAddress(addressId);

      const { order } = await orderDomain.createOrder(userId, input());

      expect(order.shipping_latitude).toBe(-34.6037);
      expect(order.shipping_longitude).toBe(-58.3816);
    });

    it('a located address leaves the point null', async () => {
      const { order } = await orderDomain.createOrder(userId, input());

      expect(order.shipping_latitude).toBeNull();
      expect(order.shipping_longitude).toBeNull();
    });
  });

  describe('edición del admin', () => {
    let orderId: string;
    let newAddressId: string;

    async function loadOrder() {
      const r = await query<Record<string, unknown>>('SELECT * FROM orders WHERE id = $1', [
        orderId
      ]);
      return r.rows[0];
    }

    beforeEach(async () => {
      googleMapsFake.setDistance(10000);
      const { order } = await orderDomain.createOrder(userId, input());
      orderId = order.id;
      await orderDomain.updateOrderStatus(orderId, { status: 'payment_confirmed' }, userId, true);
      await orderDomain.updateOrderStatus(orderId, { status: 'processing' }, userId, true);
      const a = await query<{ id: string }>(
        `INSERT INTO user_addresses (user_id, street, street_number, city, province, postcode)
         VALUES ($1, 'Calle Nueva', '55', 'Lanús', 'Buenos Aires', '1824') RETURNING id`,
        [userId]
      );
      newAddressId = a.rows[0].id;
    });

    const priceList = async () => webPriceListId;

    it('recalculate sobrescribe costo, distancia y carrier del canal', async () => {
      googleMapsFake.setDistance(18040);
      const second = await query<{ id: string; name: string }>(
        `INSERT INTO shipping_carriers (name, code, is_active)
         VALUES ('vitest-segundo', 'vitest-segundo-' || floor(random()*1e9)::text, true)
         RETURNING id, name`
      );
      shippingSettingsFake.setChannel('web', {
        carrier_id: second.rows[0].id,
        carrier_name: second.rows[0].name
      });
      const before = await loadOrder();
      expect(before.shipping_distance_km).toBe(10);

      const updated = await orderDomain.updateAdminOrder(
        orderId,
        {
          shipping_address_id: newAddressId,
          items: [{ product_id: productId, price_list_id: await priceList(), quantity: 1 }],
          shipping_cost_mode: 'recalculate'
        },
        userId
      );

      expect(updated.shipping_cost).toBe(Math.round(18.1 * 1500));
      expect(updated.shipping_distance_km).toBe(18.1);
      expect(updated.shipping_price_per_km).toBe(1500);
      expect(updated.shipping_carrier_id).toBe(second.rows[0].id);
      expect(updated.shipping_carrier_id).not.toBe(carrierId);
      expect(updated.carrier_name).toBe('vitest-segundo');
      expect(updated.total).toBeCloseTo(updated.subtotal + updated.shipping_cost, 2);
      const note = await query<{ notes: string }>(
        'SELECT notes FROM order_status_history WHERE order_id = $1 ORDER BY created_at DESC LIMIT 1',
        [orderId]
      );
      expect(note.rows[0].notes).toContain('18,1 km');
    });

    it('recalculate con error de cotización falla y no cambia nada', async () => {
      const before = await loadOrder();
      shippingSettingsFake.setChannel('web', { is_active: false });

      await expect(
        orderDomain.updateAdminOrder(
          orderId,
          {
            shipping_address_id: newAddressId,
            items: [{ product_id: productId, price_list_id: await priceList(), quantity: 2 }],
            shipping_cost_mode: 'recalculate'
          },
          userId
        )
      ).rejects.toMatchObject({ code: 'SHIPPING_NOT_CONFIGURED', statusCode: 400 });

      const after = await loadOrder();
      expect(after.shipping_cost).toBe(before.shipping_cost);
      expect(after.shipping_address_id).toBe(before.shipping_address_id);
      expect(after.subtotal).toBe(before.subtotal);
      expect(after.shipping_distance_km).toBe(before.shipping_distance_km);
    });

    it('keep no toca costo ni distancia', async () => {
      googleMapsFake.setDistance(40000);
      const before = await loadOrder();

      const updated = await orderDomain.updateAdminOrder(
        orderId,
        {
          shipping_address_id: newAddressId,
          items: [{ product_id: productId, price_list_id: await priceList(), quantity: 1 }]
        },
        userId
      );

      expect(updated.shipping_cost).toBe(before.shipping_cost);
      expect(updated.shipping_distance_km).toBe(before.shipping_distance_km);
      expect(updated.shipping_price_per_km).toBe(before.shipping_price_per_km);
    });

    it('un pedido creado por el admin (sin carrier) se puede recalcular con el canal web', async () => {
      const adminOrder = await orderDomain.createAdminOrder(userId, {
        user_id: userId,
        shipping_address_id: addressId,
        payment_method: 'manual',
        items: [{ product_id: productId, price_list_id: await priceList(), quantity: 1 }]
      });
      const raw = await query<Record<string, unknown>>('SELECT * FROM orders WHERE id = $1', [
        adminOrder.id
      ]);
      expect(raw.rows[0].shipping_carrier_id).toBeNull();
      expect(raw.rows[0].sales_channel).toBe('admin');
      googleMapsFake.setDistance(18040);

      const updated = await orderDomain.updateAdminOrder(
        adminOrder.id,
        {
          shipping_address_id: newAddressId,
          items: [{ product_id: productId, price_list_id: await priceList(), quantity: 1 }],
          shipping_cost_mode: 'recalculate'
        },
        userId
      );

      expect(updated.shipping_carrier_id).toBe(carrierId);
      expect(updated.carrier_name).toMatch(/^vitest-carrier-/);
      expect(updated.shipping_cost).toBe(Math.round(18.1 * 1500));
      expect(updated.shipping_distance_km).toBe(18.1);
      expect(updated.shipping_price_per_km).toBe(1500);
      expect(updated.shipping_free_from).toBeNull();
    });

    it('carrier externo sigue bloqueando el cambio de dirección', async () => {
      await query('UPDATE shipping_carriers SET is_external = true WHERE id = $1', [carrierId]);

      await expect(
        orderDomain.updateAdminOrder(
          orderId,
          {
            shipping_address_id: newAddressId,
            items: [{ product_id: productId, price_list_id: await priceList(), quantity: 1 }],
            shipping_cost_mode: 'recalculate'
          },
          userId
        )
      ).rejects.toMatchObject({ code: 'SHIPPING_ADDRESS_LOCKED' });
    });
  });
});
