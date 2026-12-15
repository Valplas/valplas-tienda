// apps/api/src/tests/orders/order.admin-update-bundles.test.ts
//
// Edición admin de pedidos: conserva el bulto de las líneas existentes (también en pedidos de
// WhatsApp, que guardan la lista del bot) y resuelve las líneas nuevas con las listas del canal
// del pedido. Listas y productos propios (createTestPriceList / createTestProduct).

import { describe, it, expect, beforeEach } from 'vitest';
import * as orderDomain from '../../modules/orders/order.domain.js';
import {
  createTestUser,
  createTestAddress,
  createTestShipping,
  createTestPriceList,
  createTestProduct,
  type TestCatalogProduct
} from '../helpers.js';
import { query } from '../../infrastructure/database/client.js';

let A: string; // web 30%
let B: string; // web 17%
let D: string; // bot 25%
let E: string; // bot 5%
let F: string; // bot 40%
let p: TestCatalogProduct; // [{1, web A, bot D}, {10, web B, bot E}]
let p2: TestCatalogProduct; // [{1, web A, sin bot}, {10, web B, bot E}]
let userId: string;
let addressId: string;
let carrierId: string;

interface LineRow {
  product_id: string;
  price_list_id: string;
  quantity: number;
  bundle_size_snapshot: number;
  real_quantity: number;
  unit_price: string;
}

async function lines(orderId: string, productId: string): Promise<LineRow[]> {
  const result = await query<LineRow>(
    `SELECT product_id, price_list_id, quantity, bundle_size_snapshot, real_quantity, unit_price
     FROM order_items WHERE order_id = $1 AND product_id = $2`,
    [orderId, productId]
  );
  return result.rows;
}

async function createProcessingOrder(
  channel: 'web' | 'whatsapp',
  items: Array<{ product_id: string; price_list_id: string; quantity: number }>
): Promise<string> {
  const { order } = await orderDomain.createOrder(
    userId,
    {
      shipping_address_id: addressId,
      shipping_carrier_id: carrierId,
      payment_method: 'manual',
      items
    },
    channel === 'whatsapp' ? { channel: 'whatsapp', requireTier: true } : undefined
  );
  await orderDomain.updateOrderStatus(order.id, { status: 'payment_confirmed' }, userId, true);
  await orderDomain.updateOrderStatus(order.id, { status: 'processing' }, userId, true);
  return order.id;
}

describe('updateAdminOrder — bulto por canal', () => {
  beforeEach(async () => {
    A = (await createTestPriceList({ margin: 30 })).id;
    B = (await createTestPriceList({ margin: 17 })).id;
    D = (await createTestPriceList({ margin: 25 })).id;
    E = (await createTestPriceList({ margin: 5 })).id;
    F = (await createTestPriceList({ margin: 40 })).id;
    p = await createTestProduct({
      costPrice: 1000,
      stock: 1000,
      tiers: [
        { minQuantity: 1, priceListId: A, botPriceListId: D },
        { minQuantity: 10, priceListId: B, botPriceListId: E }
      ]
    });
    p2 = await createTestProduct({
      costPrice: 1000,
      stock: 1000,
      tiers: [
        { minQuantity: 1, priceListId: A, botPriceListId: null },
        { minQuantity: 10, priceListId: B, botPriceListId: E }
      ]
    });
    userId = (await createTestUser()).id;
    addressId = (await createTestAddress(userId, '1043')).id;
    carrierId = (await createTestShipping(1500)).carrierId;
  });

  it('editar un pedido WSP con 2 bultos de 10 conserva 20 unidades', async () => {
    const orderId = await createProcessingOrder('whatsapp', [
      { product_id: p.id, price_list_id: E, quantity: 2 }
    ]);
    await orderDomain.updateAdminOrder(
      orderId,
      { items: [{ product_id: p.id, price_list_id: E, quantity: 2 }] },
      userId
    );
    const [line] = await lines(orderId, p.id);
    expect(line).toMatchObject({ bundle_size_snapshot: 10, real_quantity: 20, quantity: 2 });
  });

  it('…también si la lista del bot cambió después', async () => {
    const orderId = await createProcessingOrder('whatsapp', [
      { product_id: p.id, price_list_id: E, quantity: 2 }
    ]);
    await query('UPDATE product_price_tiers SET bot_price_list_id = $1 WHERE id = $2', [
      F,
      p.tierIds[1]
    ]);
    await orderDomain.updateAdminOrder(
      orderId,
      { items: [{ product_id: p.id, price_list_id: E, quantity: 2 }] },
      userId
    );
    const [line] = await lines(orderId, p.id);
    expect(line).toMatchObject({ bundle_size_snapshot: 10, real_quantity: 20 });
  });

  it('…y si el pedido es anterior a la migración (línea con lista web)', async () => {
    const orderId = await createProcessingOrder('web', [
      { product_id: p.id, price_list_id: B, quantity: 2 }
    ]);
    await query("UPDATE orders SET sales_channel = 'whatsapp' WHERE id = $1", [orderId]);
    await orderDomain.updateAdminOrder(
      orderId,
      { items: [{ product_id: p.id, price_list_id: B, quantity: 2 }] },
      userId
    );
    const [line] = await lines(orderId, p.id);
    expect(line).toMatchObject({ bundle_size_snapshot: 10, real_quantity: 20 });
  });

  it('un ítem nuevo en un pedido WSP toma el bulto de la lista del bot', async () => {
    const orderId = await createProcessingOrder('whatsapp', [
      { product_id: p.id, price_list_id: E, quantity: 2 }
    ]);
    await orderDomain.updateAdminOrder(
      orderId,
      {
        items: [
          { product_id: p.id, price_list_id: E, quantity: 2 },
          { product_id: p2.id, price_list_id: E, quantity: 1 }
        ]
      },
      userId
    );
    const [line] = await lines(orderId, p2.id);
    expect(line).toMatchObject({ bundle_size_snapshot: 10, real_quantity: 10 });
  });

  it('un ítem nuevo con una lista que no es del bot para ese producto: bulto 1, precio de esa lista', async () => {
    const orderId = await createProcessingOrder('whatsapp', [
      { product_id: p.id, price_list_id: E, quantity: 2 }
    ]);
    await orderDomain.updateAdminOrder(
      orderId,
      {
        items: [
          { product_id: p.id, price_list_id: E, quantity: 2 },
          { product_id: p2.id, price_list_id: A, quantity: 1 }
        ]
      },
      userId
    );
    const [line] = await lines(orderId, p2.id);
    expect(line).toMatchObject({ bundle_size_snapshot: 1, real_quantity: 1 });
    expect(Number(line.unit_price)).toBe(1300); // TRUNC(1000 × 1,30)
  });

  it('editar un pedido web sigue usando las listas web', async () => {
    const orderId = await createProcessingOrder('web', [
      { product_id: p.id, price_list_id: B, quantity: 2 }
    ]);
    await orderDomain.updateAdminOrder(
      orderId,
      {
        items: [
          { product_id: p.id, price_list_id: B, quantity: 2 },
          { product_id: p2.id, price_list_id: B, quantity: 1 }
        ]
      },
      userId
    );
    const [line] = await lines(orderId, p2.id);
    expect(line).toMatchObject({ bundle_size_snapshot: 10, real_quantity: 10 });
  });
});
