// apps/api/src/tests/orders/order.admin-update.test.ts
//
// Edición admin de un pedido "En proceso" contra la DB real: cambio de
// dirección de entrega (bloqueado si el carrier es externo), costo de envío
// mantenido o recotizado por distancia y total = subtotal + envío. Datos propios por test:
// usuario @vitest.local, carrier vitest-*. Distancia (fake de Google): la dirección A está a 1 km
// ($1500 a $1500/km); para recotizar a la dirección B se cambia el fake a 2 km ($3000).

import { describe, it, expect, beforeEach } from 'vitest';
import { googleMapsFake } from '../fakes/google-maps.fake.js';
import * as orderDomain from '../../modules/orders/order.domain.js';
import {
  createTestUser,
  createTestAddress,
  createTestShipping,
  getTestProduct
} from '../helpers.js';
import { query } from '../../infrastructure/database/client.js';

const CP_A = '1043';
const CP_B = '7600';
const CP_C = '9410';
const PRICE_A = 1500;
const PRICE_B = 3000;

describe('updateAdminOrder', () => {
  let userId: string;
  let carrierId: string;
  let productId: string;
  let priceListId: string;
  let addressA: string;
  let addressB: string;
  let addressC: string;
  let orderId: string;

  beforeEach(async () => {
    const user = await createTestUser();
    userId = user.id;

    addressA = (await createTestAddress(userId, CP_A)).id;
    addressB = (await createTestAddress(userId, CP_B)).id;
    addressC = (await createTestAddress(userId, CP_C)).id;

    carrierId = (await createTestShipping(PRICE_A)).carrierId;

    productId = (await getTestProduct(10)).id;
    const priceList = await query<{ id: string }>(
      'SELECT id FROM price_lists WHERE is_active = true AND deleted_at IS NULL LIMIT 1'
    );
    priceListId = priceList.rows[0].id;

    // Pedido web pagado y en proceso, con envío cobrado a la dirección A
    const { order } = await orderDomain.createOrder(userId, {
      shipping_address_id: addressA,
      shipping_carrier_id: carrierId,
      payment_method: 'manual',
      items: [{ product_id: productId, quantity: 1 }]
    });
    orderId = order.id;
    await orderDomain.updateOrderStatus(orderId, { status: 'payment_confirmed' }, userId, true);
    await orderDomain.updateOrderStatus(orderId, { status: 'processing' }, userId, true);
  });

  const items = () => [{ product_id: productId, price_list_id: priceListId, quantity: 1 }];

  async function lastHistoryNote(): Promise<string> {
    const result = await query<{ notes: string }>(
      `SELECT notes FROM order_status_history
       WHERE order_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [orderId]
    );
    return result.rows[0].notes;
  }

  it('cambia la dirección manteniendo el costo de envío cobrado (default keep)', async () => {
    const updated = await orderDomain.updateAdminOrder(
      orderId,
      { shipping_address_id: addressB, items: items() },
      userId
    );

    expect(updated.shipping_postcode).toBe(CP_B);
    expect(updated.shipping_address_id).toBe(addressB);
    expect(updated.shipping_cost).toBeCloseTo(PRICE_A, 2);
    expect(updated.total).toBeCloseTo(updated.subtotal + PRICE_A, 2);
    expect(await lastHistoryNote()).toMatch(/se mantiene el costo/);
  });

  it('recalculate cotiza el carrier para la nueva dirección', async () => {
    googleMapsFake.setDistance(2000);
    const updated = await orderDomain.updateAdminOrder(
      orderId,
      { shipping_address_id: addressB, items: items(), shipping_cost_mode: 'recalculate' },
      userId
    );

    expect(updated.shipping_cost).toBeCloseTo(PRICE_B, 2);
    expect(updated.total).toBeCloseTo(updated.subtotal + PRICE_B, 2);
    expect(await lastHistoryNote()).toMatch(/diferencia a cobrar al cliente: \$1\.500,00/);
  });

  it('recalculate sin cambio de dirección → 400 SHIPPING_COST_NOT_RECALCULABLE', async () => {
    await expect(
      orderDomain.updateAdminOrder(
        orderId,
        { items: items(), shipping_cost_mode: 'recalculate' },
        userId
      )
    ).rejects.toMatchObject({ code: 'SHIPPING_COST_NOT_RECALCULABLE', statusCode: 400 });
  });

  it('recalculate a una dirección que no se puede ubicar → 400 ADDRESS_NOT_LOCATED', async () => {
    googleMapsFake.setGeocode({ status: 'not_found' });
    const error = await orderDomain
      .updateAdminOrder(
        orderId,
        { shipping_address_id: addressC, items: items(), shipping_cost_mode: 'recalculate' },
        userId
      )
      .catch((e) => e);

    expect(error.statusCode).toBe(400);
    expect(error.code).toBe('ADDRESS_NOT_LOCATED');
  });

  it('permite una dirección sin ubicar si se mantiene el costo', async () => {
    const updated = await orderDomain.updateAdminOrder(
      orderId,
      { shipping_address_id: addressC, items: items() },
      userId
    );

    expect(updated.shipping_postcode).toBe(CP_C);
    expect(updated.shipping_cost).toBeCloseTo(PRICE_A, 2);
  });

  it('sin shipping_address_id conserva el snapshot de la dirección', async () => {
    const updated = await orderDomain.updateAdminOrder(orderId, { items: items() }, userId);

    expect(updated.shipping_postcode).toBe(CP_A);
    expect(updated.shipping_street).toBe('Av. Vitest');
    expect(updated.total).toBeCloseTo(updated.subtotal + PRICE_A, 2);
  });

  describe('carrier externo', () => {
    beforeEach(async () => {
      await query('UPDATE shipping_carriers SET is_external = true WHERE id = $1', [carrierId]);
    });

    it('bloquea el cambio de dirección → 400 SHIPPING_ADDRESS_LOCKED', async () => {
      await expect(
        orderDomain.updateAdminOrder(
          orderId,
          { shipping_address_id: addressB, items: items() },
          userId
        )
      ).rejects.toMatchObject({ code: 'SHIPPING_ADDRESS_LOCKED', statusCode: 400 });
    });

    it('permite editar los items sin tocar la dirección y expone el flag en el detalle', async () => {
      const updated = await orderDomain.updateAdminOrder(
        orderId,
        { items: [{ ...items()[0], quantity: 2 }] },
        userId
      );

      expect(updated.shipping_postcode).toBe(CP_A);
      expect(updated.shipping_carrier_is_external).toBe(true);
    });

    it('reenviar la misma dirección sin cambios no cuenta como cambio', async () => {
      const updated = await orderDomain.updateAdminOrder(
        orderId,
        { shipping_address_id: addressA, items: items() },
        userId
      );

      expect(updated.shipping_postcode).toBe(CP_A);
    });

    it('la misma dirección con datos corregidos sí cuenta como cambio', async () => {
      await query("UPDATE user_addresses SET street = 'Calle Corregida' WHERE id = $1", [addressA]);

      await expect(
        orderDomain.updateAdminOrder(
          orderId,
          { shipping_address_id: addressA, items: items() },
          userId
        )
      ).rejects.toMatchObject({ code: 'SHIPPING_ADDRESS_LOCKED' });
    });
  });

  describe('punto de entrega', () => {
    const pin = (id: string) =>
      query(
        `UPDATE user_addresses
         SET geocode_status = 'pinned', latitude = -34.6037, longitude = -58.3816, place_id = NULL
         WHERE id = $1`,
        [id]
      );

    it('changing to a pinned address copies the point', async () => {
      await pin(addressB);

      const updated = await orderDomain.updateAdminOrder(
        orderId,
        { shipping_address_id: addressB, items: items() },
        userId
      );

      expect(updated.shipping_latitude).toBe(-34.6037);
      expect(updated.shipping_longitude).toBe(-58.3816);
    });

    it('changing from a pinned to a located address clears the point', async () => {
      await pin(addressB);
      await orderDomain.updateAdminOrder(
        orderId,
        { shipping_address_id: addressB, items: items() },
        userId
      );

      const before = await query<{ shipping_latitude: number | null }>(
        'SELECT shipping_latitude FROM orders WHERE id = $1',
        [orderId]
      );
      expect(before.rows[0].shipping_latitude).not.toBeNull();

      const updated = await orderDomain.updateAdminOrder(
        orderId,
        { shipping_address_id: addressC, items: items() },
        userId
      );

      expect(updated.shipping_latitude).toBeNull();
      expect(updated.shipping_longitude).toBeNull();
    });

    it('recalculate to a pinned address also copies the point', async () => {
      await pin(addressB);

      const updated = await orderDomain.updateAdminOrder(
        orderId,
        { shipping_address_id: addressB, items: items(), shipping_cost_mode: 'recalculate' },
        userId
      );

      expect(updated.shipping_latitude).toBe(-34.6037);
      expect(updated.shipping_longitude).toBe(-58.3816);
    });

    it('re-pinned address with same id and text counts as an address change', async () => {
      await pin(addressB);
      await orderDomain.updateAdminOrder(
        orderId,
        { shipping_address_id: addressB, items: items() },
        userId
      );
      await query('UPDATE user_addresses SET latitude = -34.7, longitude = -58.5 WHERE id = $1', [
        addressB
      ]);

      const updated = await orderDomain.updateAdminOrder(
        orderId,
        { shipping_address_id: addressB, items: items(), shipping_cost_mode: 'recalculate' },
        userId
      );

      expect(updated.shipping_latitude).toBe(-34.7);
      expect(updated.shipping_longitude).toBe(-58.5);
      expect(await lastHistoryNote()).toMatch(/Punto de entrega actualizado/);
    });

    it('unchanged pin with same address is not an address change', async () => {
      await pin(addressB);
      await orderDomain.updateAdminOrder(
        orderId,
        { shipping_address_id: addressB, items: items() },
        userId
      );

      await expect(
        orderDomain.updateAdminOrder(
          orderId,
          { shipping_address_id: addressB, items: items(), shipping_cost_mode: 'recalculate' },
          userId
        )
      ).rejects.toMatchObject({ code: 'SHIPPING_COST_NOT_RECALCULABLE' });
    });

    it('editing items only keeps the point', async () => {
      await pin(addressB);
      await orderDomain.updateAdminOrder(
        orderId,
        { shipping_address_id: addressB, items: items() },
        userId
      );

      const updated = await orderDomain.updateAdminOrder(
        orderId,
        { items: [{ product_id: productId, price_list_id: priceListId, quantity: 2 }] },
        userId
      );

      expect(updated.shipping_latitude).toBe(-34.6037);
      expect(updated.shipping_longitude).toBe(-58.3816);
    });
  });
});

describe('buildAdminEditNote', () => {
  const base = { previousAddress: 'A 1 (1043)', carrierName: 'Moto', currentShippingCost: 1500 };

  it('sin cambio de dirección solo registra la edición', () => {
    expect(
      orderDomain.buildAdminEditNote({ ...base, newAddress: null, newShippingCost: null })
    ).toBe('Pedido editado por administrador');
  });

  it('registra la diferencia a favor del cliente cuando el nuevo envío es más barato', () => {
    const note = orderDomain.buildAdminEditNote({
      ...base,
      newAddress: 'B 2 (7600)',
      newShippingCost: 1000
    });
    expect(note).toContain('Dirección: A 1 (1043) → B 2 (7600)');
    expect(note).toContain('diferencia a favor del cliente: $500,00');
  });
});
