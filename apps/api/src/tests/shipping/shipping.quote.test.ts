// apps/api/src/tests/shipping/shipping.quote.test.ts
//
// GET /api/shipping/quote contra la DB real (fakes globales de Google y configuración):
// cotización web por dirección, control de acceso por rol y baja de las rutas de zonas/tarifas.
// Datos propios: usuarios @vitest.local y carriers vitest-* (los limpia setup.ts).

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import shippingRoutes from '../../modules/shipping/shipping.routes.js';
import { errorHandler } from '../../shared/middleware/error.middleware.js';
import { camelCaseResponse } from '../../shared/middleware/camel-case.middleware.js';
import { generateAccessToken } from '../../modules/auth/auth.service.js';
import { query } from '../../infrastructure/database/client.js';
import { shippingSettingsFake } from '../fakes/shipping-settings.fake.js';
import { createTestUser, createTestAddress, createTestShipping } from '../helpers.js';

let server: Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use(camelCaseResponse);
  app.use('/api/shipping', shippingRoutes);
  app.use(errorHandler);
  await new Promise<void>((resolve) => {
    server = app.listen(0, resolve);
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/shipping`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

async function get(path: string, token?: string) {
  const res = await fetch(`${base}${path}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {}
  });
  const text = await res.text();
  return { status: res.status, json: text.startsWith('{') ? JSON.parse(text) : null };
}

const adminToken = (userId: string) =>
  generateAccessToken({ id: userId, email: 'admin@vitest.local', role: 'admin' });

describe('GET /api/shipping/quote', () => {
  it('sin sesión → 401', async () => {
    const res = await get('/quote?address_id=00000000-0000-0000-0000-000000000001&cart_total=1000');
    expect(res.status).toBe(401);
  });

  it('cliente con dirección propia → una opción con distanceKm', async () => {
    const shipping = await createTestShipping(1500);
    const user = await createTestUser();
    const address = await createTestAddress(user.id);

    const res = await get(`/quote?address_id=${address.id}&cart_total=1000`, user.accessToken);

    expect(res.status).toBe(200);
    expect(res.json.data.error).toBeNull();
    expect(res.json.data.options).toHaveLength(1);
    expect(res.json.data.options[0]).toMatchObject({
      carrierId: shipping.carrierId,
      distanceKm: 1,
      price: 1500
    });
  });

  it('dirección de otro usuario → 404 ADDRESS_NOT_FOUND', async () => {
    await createTestShipping(1500);
    const owner = await createTestUser();
    const other = await createTestUser();
    const address = await createTestAddress(owner.id);

    const res = await get(`/quote?address_id=${address.id}&cart_total=1000`, other.accessToken);

    expect(res.status).toBe(404);
    expect(res.json.error.code).toBe('ADDRESS_NOT_FOUND');
  });

  it('dirección propia inactiva → 404 ADDRESS_NOT_FOUND', async () => {
    await createTestShipping(1500);
    const user = await createTestUser();
    const address = await createTestAddress(user.id);
    await query('UPDATE user_addresses SET is_active = false WHERE id = $1', [address.id]);

    const res = await get(`/quote?address_id=${address.id}&cart_total=1000`, user.accessToken);

    expect(res.status).toBe(404);
    expect(res.json.error.code).toBe('ADDRESS_NOT_FOUND');
  });

  it('el cliente no elige canal: channel=bot se ignora y se usa la configuración web', async () => {
    await createTestShipping(1500);
    shippingSettingsFake.setChannel('bot', { price_per_km: 9999 });
    const user = await createTestUser();
    const address = await createTestAddress(user.id);

    const res = await get(
      `/quote?address_id=${address.id}&cart_total=1000&channel=bot`,
      user.accessToken
    );

    expect(res.status).toBe(200);
    expect(res.json.data.options[0].price).toBe(1500);
  });

  it('admin puede cotizar la dirección de cualquiera y elegir channel=bot', async () => {
    await createTestShipping(1500);
    shippingSettingsFake.setChannel('bot', { price_per_km: 2500 });
    const customer = await createTestUser();
    const address = await createTestAddress(customer.id);
    const admin = await createTestUser();

    const web = await get(`/quote?address_id=${address.id}&cart_total=1000`, adminToken(admin.id));
    const bot = await get(
      `/quote?address_id=${address.id}&cart_total=1000&channel=bot`,
      adminToken(admin.id)
    );

    expect(web.status).toBe(200);
    expect(web.json.data.options[0].price).toBe(1500);
    expect(bot.status).toBe(200);
    expect(bot.json.data.options[0].price).toBe(2500);
  });

  it('canal web inactivo → 200 sin opciones y SHIPPING_NOT_CONFIGURED', async () => {
    await createTestShipping(1500);
    shippingSettingsFake.setChannel('web', { is_active: false });
    const user = await createTestUser();
    const address = await createTestAddress(user.id);

    const res = await get(`/quote?address_id=${address.id}&cart_total=1000`, user.accessToken);

    expect(res.status).toBe(200);
    expect(res.json.data.options).toEqual([]);
    expect(res.json.data.error.code).toBe('SHIPPING_NOT_CONFIGURED');
  });

  it('parámetros inválidos → 400', async () => {
    const user = await createTestUser();
    const res = await get('/quote?address_id=no-es-uuid&cart_total=-5', user.accessToken);
    expect(res.status).toBe(400);
  });
});

describe('rutas de zonas y tarifas dadas de baja', () => {
  it.each(['/zones', '/rates'])('GET %s → 404', async (path) => {
    const user = await createTestUser();
    const res = await get(path, adminToken(user.id));
    expect(res.status).toBe(404);
  });
});
