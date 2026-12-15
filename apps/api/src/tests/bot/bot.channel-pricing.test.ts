// apps/api/src/tests/bot/bot.channel-pricing.test.ts
//
// Cotización y pedidos del bot con sus listas (bot_price_list_id); el checkout web sigue
// cobrando la lista web (price_list_id). Mercado Pago mockeado.

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../infrastructure/external/mercadopago.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../infrastructure/external/mercadopago.js')>()),
  createOrderPreference: vi.fn()
}));

import * as botDomain from '../../modules/bot/bot.domain.js';
import * as orderDomain from '../../modules/orders/order.domain.js';
import { createOrderPreference } from '../../infrastructure/external/mercadopago.js';
import { query } from '../../infrastructure/database/client.js';
import {
  createTestPriceList,
  createTestProduct,
  createTestShipping,
  randomMobilePhone,
  uniqueSuffix,
  type TestCatalogProduct
} from '../helpers.js';

let A: string; // web 30%
let B: string; // web 17%
let D: string; // bot 25%
let E: string; // bot 5%
let p: TestCatalogProduct; // [{1, web A, bot D}, {10, web B, bot E}]
let p2: TestCatalogProduct; // [{1, web A, bot D}, {10, web B, sin bot}]
let p3: TestCatalogProduct; // sin lista del bot
let customerId: string;
let addressId: string;
let carrierId: string;

const key = () => `test:${uniqueSuffix()}`;

async function createCustomer() {
  const { customer } = await botDomain.findOrCreateCustomer({
    phone: randomMobilePhone(),
    first_name: 'Cliente',
    last_name: 'Bot',
    email: `bot-${uniqueSuffix()}@vitest.local`
  });
  return customer;
}

async function createAddress(userId: string) {
  return botDomain.addCustomerAddress(userId, {
    alias: 'Casa',
    street: 'Av. Vitest',
    street_number: '742',
    city: 'Buenos Aires',
    province: 'CABA',
    postcode: '1043',
    is_default: false
  });
}

const orderBase = () => ({
  customer_id: customerId,
  shipping_address_id: addressId,
  shipping_carrier_id: carrierId
});

beforeEach(async () => {
  vi.mocked(createOrderPreference).mockReset();
  vi.mocked(createOrderPreference).mockResolvedValue('https://mp.test/init_point');

  A = (await createTestPriceList({ margin: 30 })).id;
  B = (await createTestPriceList({ margin: 17 })).id;
  D = (await createTestPriceList({ margin: 25 })).id;
  E = (await createTestPriceList({ margin: 5 })).id;
  p = await createTestProduct({
    costPrice: 1000,
    stock: 500,
    tiers: [
      { minQuantity: 1, priceListId: A, botPriceListId: D },
      { minQuantity: 10, priceListId: B, botPriceListId: E }
    ]
  });
  p2 = await createTestProduct({
    costPrice: 1000,
    stock: 500,
    tiers: [
      { minQuantity: 1, priceListId: A, botPriceListId: D },
      { minQuantity: 10, priceListId: B, botPriceListId: null }
    ]
  });
  p3 = await createTestProduct({
    costPrice: 1000,
    stock: 500,
    tiers: [{ minQuantity: 1, priceListId: A, botPriceListId: null }]
  });
  customerId = (await createCustomer()).id;
  addressId = (await createAddress(customerId)).id;
  carrierId = (await createTestShipping(1500)).carrierId;
});

describe('bot: precios por canal', () => {
  it('/quote y POST /orders cobran lo mismo con price_list_id, y la línea guarda la lista del bot', async () => {
    const items = [{ product_id: p.id, price_list_id: E, quantity: 2 }];
    const q = await botDomain.quote({ items });
    const { order } = await botDomain.createOrder({
      ...orderBase(),
      items,
      idempotency_key: key()
    });
    expect(q.subtotal).toBe(21000); // TRUNC(1000 × 1,05) × 10 × 2
    expect(Number(order.subtotal)).toBe(q.subtotal);
    const line = await query(
      'SELECT price_list_id, bundle_size_snapshot, real_quantity FROM order_items WHERE order_id = $1',
      [order.id]
    );
    expect(line.rows[0]).toMatchObject({
      price_list_id: E,
      bundle_size_snapshot: 10,
      real_quantity: 20
    });
  });

  it('mismo total con units', async () => {
    const items = [{ product_id: p.id, units: 21 }];
    const q = await botDomain.quote({ items });
    expect(q.problems).toEqual([]);
    const { order } = await botDomain.createOrder({
      ...orderBase(),
      items,
      idempotency_key: key()
    });
    expect(Number(order.subtotal)).toBe(q.subtotal);
    const lines = await query<{ price_list_id: string }>(
      'SELECT price_list_id FROM order_items WHERE order_id = $1',
      [order.id]
    );
    expect(lines.rows.length).toBeGreaterThan(0);
    for (const row of lines.rows) expect([D, E]).toContain(row.price_list_id);
    for (const l of q.items) expect([D, E]).toContain(l.price_list_id);
  });

  it('units: planifica solo con las presentaciones del bot', async () => {
    const q = await botDomain.quote({ items: [{ product_id: p2.id, units: 3 }] });
    expect(q.items.map((l) => [l.price_list_id, l.bundle_size, l.quantity])).toEqual([[D, 1, 3]]);
  });

  it('pedir con una lista web en el bot → PRICE_TIER_NOT_FOUND', async () => {
    const items = [{ product_id: p.id, price_list_id: A, quantity: 1 }];
    const q = await botDomain.quote({ items });
    expect(q.problems[0]).toMatchObject({ code: 'PRICE_TIER_NOT_FOUND', price_list_id: A });
    await expect(
      botDomain.createOrder({ ...orderBase(), items, idempotency_key: key() })
    ).rejects.toMatchObject({ code: 'PRICE_TIER_NOT_FOUND' });
  });

  it('producto sin lista del bot: pedirlo da PRICE_TIER_NOT_FOUND', async () => {
    const items = [{ product_id: p3.id, price_list_id: A, quantity: 1 }];
    const q = await botDomain.quote({ items });
    expect(q.problems[0]).toMatchObject({ code: 'PRICE_TIER_NOT_FOUND' });
    await expect(
      botDomain.createOrder({ ...orderBase(), items, idempotency_key: key() })
    ).rejects.toMatchObject({ code: 'PRICE_TIER_NOT_FOUND' });
  });

  it('createOrder con canal whatsapp sin requireTier igual exige tier del bot', async () => {
    await expect(
      orderDomain.createOrder(
        customerId,
        {
          shipping_address_id: addressId,
          shipping_carrier_id: carrierId,
          payment_method: 'mercadopago',
          items: [{ product_id: p3.id, price_list_id: A, quantity: 1 }]
        },
        { channel: 'whatsapp' }
      )
    ).rejects.toMatchObject({ code: 'PRICE_TIER_NOT_FOUND' });
  });

  it('el checkout web del mismo producto cobra la lista web', async () => {
    const { order } = await orderDomain.createOrder(customerId, {
      shipping_address_id: addressId,
      shipping_carrier_id: carrierId,
      payment_method: 'mercadopago',
      items: [{ product_id: p.id, price_list_id: B, quantity: 1 }]
    });
    expect(Number(order.subtotal)).toBe(11700); // TRUNC(1000 × 1,17) × 10
  });
});
