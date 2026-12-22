// apps/api/src/tests/bot/bot.backorders.test.ts
//
// Faltantes confirmados del bot (`backorder_units`, migración 067) contra la DB real:
// - /quote y /orders aceptan el ítem si units <= disponible + backorder_units
// - los triggers reservan y descuentan solo las unidades en stock
// - "Llegó" (panel) suma al pedido las unidades repuestas: reserva si el pago está pendiente,
//   descuenta si ya se pagó
// - no se puede preparar, enviar ni editar un pedido con faltantes sin reponer
//
// Productos propios con stock conocido (createTestProduct); Mercado Pago mockeado.

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';

vi.mock('../../infrastructure/external/mercadopago.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../infrastructure/external/mercadopago.js')>()),
  createOrderPreference: vi.fn()
}));

import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import botRoutes from '../../modules/bot/bot.routes.js';
import orderRoutes from '../../modules/orders/order.routes.js';
import * as botDomain from '../../modules/bot/bot.domain.js';
import * as orderDomain from '../../modules/orders/order.domain.js';
import * as backorders from '../../modules/orders/order-backorders.js';
import { createForOrder } from '../../modules/shipments/shipment.domain.js';
import { errorHandler } from '../../shared/middleware/error.middleware.js';
import { camelCaseResponse } from '../../shared/middleware/camel-case.middleware.js';
import { generateAccessToken } from '../../modules/auth/auth.service.js';
import { env } from '../../env.js';
import { query } from '../../infrastructure/database/client.js';
import { createOrderPreference } from '../../infrastructure/external/mercadopago.js';
import {
  createTestProduct,
  createTestShipping,
  createTestUser,
  getProductStock,
  randomMobilePhone,
  uniqueSuffix
} from '../helpers.js';

const API_KEY = 'b'.repeat(64);
let server: Server;
let botBase: string;
let ordersBase: string;
let adminId: string;
let adminToken: string;

beforeAll(async () => {
  env.BOT_API_KEYS.push(API_KEY);
  const app = express();
  app.use(express.json());
  app.use(camelCaseResponse);
  app.use('/api/bot', botRoutes);
  app.use('/api/orders', orderRoutes);
  app.use(errorHandler);
  await new Promise<void>((resolve) => {
    server = app.listen(0, resolve);
  });
  const root = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  botBase = `${root}/bot`;
  ordersBase = `${root}/orders`;
});

afterAll(async () => {
  env.BOT_API_KEYS.splice(env.BOT_API_KEYS.indexOf(API_KEY), 1);
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(async () => {
  vi.mocked(createOrderPreference).mockReset();
  vi.mocked(createOrderPreference).mockResolvedValue('https://mp.test/init_point');
  // Usuario real: backorder_arrived_by y changed_by apuntan a users
  const admin = await createTestUser();
  adminId = admin.id;
  adminToken = generateAccessToken({ id: admin.id, email: admin.email, role: 'admin' });
});

/** Respuesta HTTP de la API (camelCase). */
interface ApiBody {
  success: boolean;
  data?: unknown;
  error?: { code: string; message: string; details?: unknown };
  pagination?: { page?: number; limit: number; total?: number };
}

async function botPost(path: string, body: unknown) {
  const response = await fetch(`${botBase}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': API_KEY },
    body: JSON.stringify(body)
  });
  return { status: response.status, body: (await response.json()) as ApiBody };
}

async function adminCall(method: string, path: string, token: string, body?: unknown) {
  const response = await fetch(`${ordersBase}${path}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: response.status, body: (await response.json()) as ApiBody };
}

async function setup(stock = 300) {
  const product = await createTestProduct({ stock, tiers: [{ minQuantity: 1 }] });
  const { customer } = await botDomain.findOrCreateCustomer({
    phone: randomMobilePhone(),
    first_name: 'Cliente',
    last_name: 'Faltantes',
    email: `backorders-${uniqueSuffix()}@vitest.local`
  });
  const address = await botDomain.addCustomerAddress(customer.id, {
    alias: 'Casa',
    street: 'Av. Vitest',
    street_number: '742',
    city: 'Buenos Aires',
    province: 'CABA',
    postcode: '1043',
    is_default: false
  });
  const carrierId = (await createTestShipping(1500)).carrierId;
  return { productId: product.id, customerId: customer.id, addressId: address.id, carrierId };
}

type Setup = Awaited<ReturnType<typeof setup>>;

async function createBackorderOrder(ctx: Setup, units = 500, backorderUnits = 200) {
  const result = await botDomain.createOrder({
    customer_id: ctx.customerId,
    shipping_address_id: ctx.addressId,
    shipping_carrier_id: ctx.carrierId,
    items: [{ product_id: ctx.productId, units, backorder_units: backorderUnits }],
    idempotency_key: `backorder:${uniqueSuffix()}`
  });
  const { rows } = await query<{ id: string }>('SELECT id FROM orders WHERE order_number = $1', [
    result.order.order_number
  ]);
  return { orderId: rows[0].id, result };
}

const setStatus = (orderId: string, status: 'payment_confirmed' | 'processing' | 'ready_to_ship') =>
  orderDomain.updateOrderStatus(orderId, { status }, adminId, true);

describe('bot /quote y /orders con faltante', () => {
  it('/quote 500 con faltante 200 y 300 en stock → orderable, requested con 200 a reponer', async () => {
    const ctx = await setup();
    const result = await botDomain.quote({
      items: [{ product_id: ctx.productId, units: 500, backorder_units: 200 }]
    });
    expect(result.problems).toEqual([]);
    expect(result.orderable).toBe(true);
    expect(result.requested[0]).toMatchObject({ units: 500, backorder_units: 200 });
    expect(result.items[0]).toMatchObject({ units: 500, backorder_units: 200 });
  });

  it('/quote 500 sin faltante → INSUFFICIENT_STOCK con available 300 y subtotal informado', async () => {
    const ctx = await setup();
    const result = await botDomain.quote({ items: [{ product_id: ctx.productId, units: 500 }] });
    expect(result.problems).toEqual([
      expect.objectContaining({ code: 'INSUFFICIENT_STOCK', available: 300, requested: 500 })
    ]);
    expect(result.orderable).toBe(false);
    expect(result.requested[0].subtotal).toBeGreaterThan(0);
  });

  it('/orders 500/150 → 409 INSUFFICIENT_STOCK con details', async () => {
    const ctx = await setup();
    const { status, body } = await botPost('/orders', {
      customer_id: ctx.customerId,
      shipping_address_id: ctx.addressId,
      shipping_carrier_id: ctx.carrierId,
      items: [{ product_id: ctx.productId, units: 500, backorder_units: 150 }],
      idempotency_key: `backorder:${uniqueSuffix()}`
    });
    expect(status).toBe(409);
    expect(body.error?.code).toBe('INSUFFICIENT_STOCK');
    expect(body.error?.details).toEqual({
      productId: ctx.productId,
      available: 300,
      requested: 500
    });
  });

  it('/orders 500/200 → reserva 300, la línea guarda 200 y la respuesta los muestra', async () => {
    const ctx = await setup();
    const { orderId, result } = await createBackorderOrder(ctx);

    expect(result.order.items[0]).toMatchObject({
      units: 500,
      backorder_units: 200,
      backorder_arrived_at: null
    });
    expect(await getProductStock(ctx.productId)).toEqual({ stock: 300, reserved_stock: 300 });
    const { rows } = await query<{ real_quantity: number; backorder_units: number }>(
      'SELECT real_quantity, backorder_units FROM order_items WHERE order_id = $1',
      [orderId]
    );
    expect(rows).toEqual([{ real_quantity: 500, backorder_units: 200 }]);
  });

  it('stock 0 con faltante 500 → se acepta sin reservar nada', async () => {
    const ctx = await setup(0);
    await createBackorderOrder(ctx, 500, 500);
    expect(await getProductStock(ctx.productId)).toEqual({ stock: 0, reserved_stock: 0 });
  });
});

describe('triggers de stock con faltante pendiente', () => {
  it('pagar descuenta solo lo que había en stock', async () => {
    const ctx = await setup();
    const { orderId } = await createBackorderOrder(ctx);
    await setStatus(orderId, 'payment_confirmed');
    expect(await getProductStock(ctx.productId)).toEqual({ stock: 0, reserved_stock: 0 });
  });

  it('cancelar sin pagar libera solo la reserva de 300', async () => {
    const ctx = await setup();
    const { orderId } = await createBackorderOrder(ctx);
    await orderDomain.cancelOrder(orderId, 'test', adminId, true);
    expect(await getProductStock(ctx.productId)).toEqual({ stock: 300, reserved_stock: 0 });
  });

  it('cancelar pagado antes de que llegue devuelve 300', async () => {
    const ctx = await setup();
    const { orderId } = await createBackorderOrder(ctx);
    await setStatus(orderId, 'payment_confirmed');
    await orderDomain.cancelOrder(orderId, 'test', adminId, true);
    expect(await getProductStock(ctx.productId)).toEqual({ stock: 300, reserved_stock: 0 });
  });
});

describe('"Llegó"', () => {
  it('sin stock cargado → 409 INSUFFICIENT_STOCK y no toca nada', async () => {
    const ctx = await setup();
    const { orderId } = await createBackorderOrder(ctx);

    const error = await backorders
      .markBackorderArrived(orderId, ctx.productId, {}, adminId)
      .catch((e) => e);

    expect(error).toMatchObject({ code: 'INSUFFICIENT_STOCK', statusCode: 409 });
    expect(await getProductStock(ctx.productId)).toEqual({ stock: 300, reserved_stock: 300 });
  });

  it('pago pendiente: con las 200 que entraron reserva todo, y el pago descuenta 500', async () => {
    const ctx = await setup();
    const { orderId } = await createBackorderOrder(ctx);

    const arrived = await backorders.markBackorderArrived(
      orderId,
      ctx.productId,
      { received_units: 200 },
      adminId
    );

    expect(arrived).toMatchObject({ product_id: ctx.productId, units: 200, received_units: 200 });
    expect(await getProductStock(ctx.productId)).toEqual({ stock: 500, reserved_stock: 500 });
    const { rows } = await query<{ arrived: boolean; by: string }>(
      `SELECT backorder_arrived_at IS NOT NULL AS arrived, backorder_arrived_by AS by
       FROM order_items WHERE order_id = $1`,
      [orderId]
    );
    expect(rows).toEqual([{ arrived: true, by: adminId }]);

    await setStatus(orderId, 'payment_confirmed');
    expect(await getProductStock(ctx.productId)).toEqual({ stock: 0, reserved_stock: 0 });
  });

  it('ya pagado: descuenta las 200 y cancelar después devuelve las 500', async () => {
    const ctx = await setup();
    const { orderId } = await createBackorderOrder(ctx);
    await setStatus(orderId, 'payment_confirmed');

    // El stock que entró se cargó antes, desde el producto
    await query('UPDATE products SET stock = stock + 200 WHERE id = $1', [ctx.productId]);
    await backorders.markBackorderArrived(orderId, ctx.productId, {}, adminId);
    expect(await getProductStock(ctx.productId)).toEqual({ stock: 0, reserved_stock: 0 });

    await orderDomain.cancelOrder(orderId, 'test', adminId, true);
    expect(await getProductStock(ctx.productId)).toEqual({ stock: 500, reserved_stock: 0 });
  });

  it('dos veces → 409 BACKORDER_ALREADY_ARRIVED', async () => {
    const ctx = await setup();
    const { orderId } = await createBackorderOrder(ctx);
    await backorders.markBackorderArrived(orderId, ctx.productId, { received_units: 200 }, adminId);

    const error = await backorders
      .markBackorderArrived(orderId, ctx.productId, { received_units: 200 }, adminId)
      .catch((e) => e);

    expect(error).toMatchObject({ code: 'BACKORDER_ALREADY_ARRIVED', statusCode: 409 });
    expect(await getProductStock(ctx.productId)).toEqual({ stock: 500, reserved_stock: 500 });
  });

  it('pedido cancelado → 409 ORDER_NOT_ACTIVE', async () => {
    const ctx = await setup();
    const { orderId } = await createBackorderOrder(ctx);
    await orderDomain.cancelOrder(orderId, 'test', adminId, true);

    const error = await backorders
      .markBackorderArrived(orderId, ctx.productId, { received_units: 200 }, adminId)
      .catch((e) => e);

    expect(error).toMatchObject({ code: 'ORDER_NOT_ACTIVE', statusCode: 409 });
    expect(await getProductStock(ctx.productId)).toEqual({ stock: 300, reserved_stock: 0 });
  });

  it('producto sin faltante en el pedido → 404 BACKORDER_NOT_FOUND', async () => {
    const ctx = await setup();
    const { orderId } = await createBackorderOrder(ctx, 100, 0);

    const error = await backorders
      .markBackorderArrived(orderId, ctx.productId, {}, adminId)
      .catch((e) => e);

    expect(error).toMatchObject({ code: 'BACKORDER_NOT_FOUND', statusCode: 404 });
  });
});

describe('guardas con faltante pendiente', () => {
  it('no pasa a "Listo para enviar" hasta que llegue', async () => {
    const ctx = await setup();
    const { orderId } = await createBackorderOrder(ctx);
    await setStatus(orderId, 'payment_confirmed');
    await setStatus(orderId, 'processing');

    const error = await setStatus(orderId, 'ready_to_ship').catch((e) => e);
    expect(error).toMatchObject({ code: 'BACKORDER_PENDING', statusCode: 409 });

    await backorders.markBackorderArrived(orderId, ctx.productId, { received_units: 200 }, adminId);
    await expect(setStatus(orderId, 'ready_to_ship')).resolves.toMatchObject({
      status: 'ready_to_ship'
    });
  });

  it('no se edita ni se genera el envío con faltantes pendientes', async () => {
    const ctx = await setup();
    const { orderId } = await createBackorderOrder(ctx);
    await setStatus(orderId, 'payment_confirmed');
    await setStatus(orderId, 'processing');
    const { rows } = await query<{ price_list_id: string }>(
      'SELECT price_list_id FROM order_items WHERE order_id = $1',
      [orderId]
    );

    const editError = await orderDomain
      .updateAdminOrder(
        orderId,
        {
          items: [{ product_id: ctx.productId, price_list_id: rows[0].price_list_id, quantity: 1 }]
        },
        adminId
      )
      .catch((e) => e);
    expect(editError).toMatchObject({ code: 'BACKORDER_PENDING', statusCode: 409 });

    const shipmentError = await createForOrder(
      orderId,
      { carrier: 'andreani', serviceType: 'home_delivery' },
      adminId
    ).catch((e) => e);
    expect(shipmentError).toMatchObject({ code: 'BACKORDER_PENDING', statusCode: 409 });
  });
});

describe('listado "A reponer"', () => {
  it('lista el faltante pendiente y lo saca al llegar o al cancelar', async () => {
    const ctx = await setup();
    const { orderId: pendingId } = await createBackorderOrder(ctx);
    const { orderId: arrivedId } = await createBackorderOrder(ctx, 50, 50);
    const { orderId: cancelledId } = await createBackorderOrder(ctx, 10, 10);
    await backorders.markBackorderArrived(
      arrivedId,
      ctx.productId,
      { received_units: 50 },
      adminId
    );
    await orderDomain.cancelOrder(cancelledId, 'test', adminId, true);

    const list = await backorders.listPendingBackorders({ page: 1, limit: 100 });
    const ours = list.items.filter((item) => item.product_id === ctx.productId);

    expect(ours).toEqual([
      expect.objectContaining({ order_id: pendingId, product_id: ctx.productId, units: 200 })
    ]);
    expect(list.total).toBeGreaterThanOrEqual(1);
  });
});

describe('HTTP', () => {
  it('validación de backorder_units en ítems del bot', async () => {
    const productId = '00000000-0000-4000-8000-000000000001';
    const cases = [
      { product_id: productId, units: 10, backorder_units: 11 },
      { product_id: productId, units: 10, backorder_units: 0 },
      {
        product_id: productId,
        price_list_id: '00000000-0000-4000-8000-000000000002',
        quantity: 1,
        backorder_units: 1
      }
    ];
    for (const item of cases) {
      const { status, body } = await botPost('/quote', { items: [item] });
      expect(status).toBe(400);
      expect(body.error?.code).toBe('VALIDATION_ERROR');
    }
  });

  it('cliente → 403 en las rutas de faltantes', async () => {
    const customer = await createTestUser();
    const token = generateAccessToken({
      id: customer.id,
      email: customer.email,
      role: 'customer'
    });
    const id = '00000000-0000-4000-8000-000000000001';
    const list = await adminCall('GET', '/admin/backorders', token);
    const arrived = await adminCall('POST', `/admin/${id}/backorders/${id}/arrived`, token, {});
    expect(list.status).toBe(403);
    expect(arrived.status).toBe(403);
  });

  it('admin: "Llegó" y listado paginado', async () => {
    const ctx = await setup();
    const { orderId } = await createBackorderOrder(ctx);

    const before = await adminCall('GET', '/admin/backorders?page=1&limit=100', adminToken);
    expect(before.status).toBe(200);
    expect(before.body.pagination).toMatchObject({ page: 1, limit: 100 });
    const rows = before.body.data as Array<{ orderId: string }>;
    expect(rows.some((row) => row.orderId === orderId)).toBe(true);

    const arrived = await adminCall(
      'POST',
      `/admin/${orderId}/backorders/${ctx.productId}/arrived`,
      adminToken,
      { received_units: 200 }
    );
    expect(arrived.status).toBe(200);
    expect(arrived.body.data).toMatchObject({ productId: ctx.productId, units: 200 });

    const invalid = await adminCall(
      'POST',
      `/admin/${orderId}/backorders/${ctx.productId}/arrived`,
      adminToken,
      { received_units: -1 }
    );
    expect(invalid.status).toBe(400);
  });
});
