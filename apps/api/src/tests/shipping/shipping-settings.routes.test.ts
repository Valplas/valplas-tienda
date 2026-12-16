// apps/api/src/tests/shipping/shipping-settings.routes.test.ts
//
// API admin de configuración de envío por km. Los fakes globales de Google y de configuración
// absorben todo: ningún PUT toca las filas reales web/bot ni el depósito de store_settings.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import shippingRoutes from '../../modules/shipping/shipping.routes.js';
import { errorHandler } from '../../shared/middleware/error.middleware.js';
import { camelCaseResponse } from '../../shared/middleware/camel-case.middleware.js';
import { generateAccessToken } from '../../modules/auth/auth.service.js';
import { query } from '../../infrastructure/database/client.js';
import * as settingsFake from '../fakes/shipping-settings.fake.js';
import { shippingSettingsFake } from '../fakes/shipping-settings.fake.js';
import { googleMapsFake } from '../fakes/google-maps.fake.js';
import { createTestUser, createTestShipping, uniqueSuffix } from '../helpers.js';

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

async function call(method: string, path: string, token?: string, body?: unknown) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await res.text();
  return { status: res.status, json: text.startsWith('{') ? JSON.parse(text) : null };
}

const adminId = '00000000-0000-0000-0000-0000000000aa';
const adminToken = () =>
  generateAccessToken({ id: adminId, email: 'admin@vitest.local', role: 'admin' });

const validBody = (carrierId: string, overrides: Record<string, unknown> = {}) => ({
  is_active: true,
  carrier_id: carrierId,
  price_per_km: 2000,
  max_distance_km: 300,
  free_shipping_bands: [
    { max_km: 20, min_amount: 50000 },
    { max_km: 100, min_amount: 120000 }
  ],
  estimated_days_min: 1,
  estimated_days_max: 3,
  ...overrides
});

describe('autorización', () => {
  it('sin sesión → 401 y cliente → 403 en las cuatro rutas', async () => {
    const customer = await createTestUser();
    const routes: Array<[string, string, unknown?]> = [
      ['GET', '/settings'],
      ['PUT', '/settings/depot', { address: 'Calle Falsa 123' }],
      ['PUT', '/settings/channels/web', {}],
      ['POST', '/settings/simulate', { channel: 'web', address_text: 'Calle 123', subtotal: 0 }]
    ];
    for (const [method, path, body] of routes) {
      expect((await call(method, path, undefined, body)).status).toBe(401);
      expect((await call(method, path, customer.accessToken, body)).status).toBe(403);
    }
  });
});

describe('GET /settings', () => {
  it('devuelve depósito (located) y los dos canales', async () => {
    await createTestShipping(1500);
    const res = await call('GET', '/settings', adminToken());

    expect(res.status).toBe(200);
    expect(res.json.data.depot).toEqual({
      address: 'vitest depot',
      placeId: 'fake-depot',
      located: true
    });
    expect(res.json.data.channels.web.pricePerKm).toBe(1500);
    expect(res.json.data.channels.bot.maxDistanceKm).toBe(300);
  });

  it('depósito sin place_id → located false', async () => {
    shippingSettingsFake.setDepot({ address: 'algo', place_id: null });
    const res = await call('GET', '/settings', adminToken());
    expect(res.json.data.depot.located).toBe(false);
  });
});

describe('PUT /settings/channels/:channel', () => {
  it('canal válido → 200 y el fake guarda los valores', async () => {
    const { carrierId } = await createTestShipping(1500);
    const res = await call(
      'PUT',
      '/settings/channels/bot',
      adminToken(),
      validBody(carrierId, { price_per_km: 2500, max_distance_km: 250.5 })
    );

    expect(res.status).toBe(200);
    expect(res.json.data.pricePerKm).toBe(2500);
    const saved = await settingsFake.findChannelSettings('bot');
    expect(saved).toMatchObject({
      is_active: true,
      carrier_id: carrierId,
      price_per_km: 2500,
      max_distance_km: 250.5
    });
    expect(saved.free_shipping_bands).toHaveLength(2);
  });

  it('canal desconocido → 400', async () => {
    const { carrierId } = await createTestShipping(1500);
    const res = await call('PUT', '/settings/channels/admin', adminToken(), validBody(carrierId));
    expect(res.status).toBe(400);
  });

  it.each([
    [
      'tramos desordenados',
      {
        free_shipping_bands: [
          { max_km: 100, min_amount: 1000 },
          { max_km: 20, min_amount: 5000 }
        ]
      }
    ],
    [
      'tramos repetidos',
      {
        free_shipping_bands: [
          { max_km: 20, min_amount: 1000 },
          { max_km: 20, min_amount: 5000 }
        ]
      }
    ],
    [
      'tramo mayor que el máximo',
      {
        max_distance_km: 300,
        free_shipping_bands: [{ max_km: 400, min_amount: 1000 }]
      }
    ],
    ['activo sin precio', { price_per_km: null }],
    ['activo sin carrier', { carrier_id: null }],
    ['activo sin máximo', { max_distance_km: null, free_shipping_bands: [] }],
    ['más de un decimal', { max_distance_km: 10.55, free_shipping_bands: [] }],
    [
      'más de 20 tramos',
      {
        max_distance_km: 2000,
        free_shipping_bands: Array.from({ length: 21 }, (_, i) => ({
          max_km: i + 1,
          min_amount: 100
        }))
      }
    ],
    ['días mín > máx', { estimated_days_min: 5, estimated_days_max: 2 }],
    ['precio 0', { price_per_km: 0 }]
  ])('%s → 400 VALIDATION_ERROR y no guarda', async (_name, overrides) => {
    const { carrierId } = await createTestShipping(1500);
    const before = await settingsFake.findChannelSettings('web');

    const res = await call(
      'PUT',
      '/settings/channels/web',
      adminToken(),
      validBody(carrierId, overrides)
    );

    expect(res.status).toBe(400);
    expect(res.json.error.code).toBe('VALIDATION_ERROR');
    expect(await settingsFake.findChannelSettings('web')).toEqual(before);
  });

  it('las claves extra de los tramos no se persisten', async () => {
    const { carrierId } = await createTestShipping(1500);
    const res = await call(
      'PUT',
      '/settings/channels/web',
      adminToken(),
      validBody(carrierId, {
        free_shipping_bands: [{ max_km: 20, min_amount: 50000, evil: 'x', extra: { a: 1 } }]
      })
    );
    expect(res.status).toBe(200);
    expect((await settingsFake.findChannelSettings('web')).free_shipping_bands).toEqual([
      { max_km: 20, min_amount: 50000 }
    ]);
  });

  it('inactivo sin configuración es válido', async () => {
    const res = await call('PUT', '/settings/channels/web', adminToken(), {
      is_active: false,
      carrier_id: null,
      price_per_km: null,
      max_distance_km: null,
      free_shipping_bands: [],
      estimated_days_min: null,
      estimated_days_max: null
    });
    expect(res.status).toBe(200);
  });

  it('carrier inexistente → 400 INVALID_CARRIER', async () => {
    const res = await call(
      'PUT',
      '/settings/channels/web',
      adminToken(),
      validBody('3f2b8c1e-9a4d-4e6b-8f10-2c7d5a9b1e44')
    );
    expect(res.status).toBe(400);
    expect(res.json.error.code).toBe('INVALID_CARRIER');
  });

  it('carrier externo o inactivo → 400 INVALID_CARRIER', async () => {
    const suffix = uniqueSuffix();
    const external = await query<{ id: string }>(
      `INSERT INTO shipping_carriers (name, code, is_active, is_external)
       VALUES ($1, $2, true, true) RETURNING id`,
      [`vitest-ext-${suffix}`, `vitest-ext-${suffix}`]
    );
    const inactive = await query<{ id: string }>(
      `INSERT INTO shipping_carriers (name, code, is_active)
       VALUES ($1, $2, false) RETURNING id`,
      [`vitest-off-${suffix}`, `vitest-off-${suffix}`]
    );

    for (const id of [external.rows[0].id, inactive.rows[0].id]) {
      const res = await call('PUT', '/settings/channels/web', adminToken(), validBody(id));
      expect(res.status).toBe(400);
      expect(res.json.error.code).toBe('INVALID_CARRIER');
      expect(res.json.error.message).toBe('Transportista inválido');
    }
  });
});

describe('PUT /settings/depot', () => {
  it('ubicado → guarda en el fake y devuelve located', async () => {
    const res = await call('PUT', '/settings/depot', adminToken(), {
      address: 'Av. Siempre Viva 742, CABA'
    });

    expect(res.status).toBe(200);
    expect(res.json.data).toEqual({
      address: 'Av. Siempre Viva 742, CABA',
      placeId: 'fake:Av. Siempre Viva 742, CABA',
      located: true
    });
    expect(await settingsFake.findDepot()).toEqual({
      address: 'Av. Siempre Viva 742, CABA',
      place_id: 'fake:Av. Siempre Viva 742, CABA'
    });
  });

  it('not_found → 400 DEPOT_NOT_LOCATED y no guarda', async () => {
    googleMapsFake.setGeocode({ status: 'not_found' });
    const res = await call('PUT', '/settings/depot', adminToken(), { address: 'zzzzzzzz' });

    expect(res.status).toBe(400);
    expect(res.json.error.code).toBe('DEPOT_NOT_LOCATED');
    expect(res.json.error.message).toBe('No pudimos ubicar la dirección del depósito.');
    expect((await settingsFake.findDepot()).address).toBe('vitest depot');
  });

  it('Google caído → 503 SHIPPING_UNAVAILABLE', async () => {
    googleMapsFake.setGeocode('unavailable');
    const res = await call('PUT', '/settings/depot', adminToken(), { address: 'Calle 12345' });

    expect(res.status).toBe(503);
    expect(res.json.error.code).toBe('SHIPPING_UNAVAILABLE');
    expect(res.json.error.message).toBe(
      'No pudimos calcular el envío. Probá de nuevo en unos minutos.'
    );
  });

  it('dirección demasiado corta → 400 VALIDATION_ERROR', async () => {
    const res = await call('PUT', '/settings/depot', adminToken(), { address: 'abc' });
    expect(res.status).toBe(400);
    expect(res.json.error.code).toBe('VALIDATION_ERROR');
  });
});

describe('POST /settings/simulate', () => {
  const countAddresses = async () =>
    Number((await query<{ n: string }>('SELECT count(*) AS n FROM user_addresses')).rows[0].n);

  it('bot, 18040 m, subtotal 14400 → precio 36200 sin crear direcciones', async () => {
    await createTestShipping(2000);
    googleMapsFake.setDistance(18040);
    const addressesBefore = await countAddresses();

    const res = await call('POST', '/settings/simulate', adminToken(), {
      channel: 'bot',
      address_text: 'Av. Corrientes 1234, CABA',
      subtotal: 14400
    });

    expect(res.status).toBe(200);
    expect(res.json.data.error).toBeNull();
    expect(res.json.data.option).toMatchObject({ distanceKm: 18.1, price: 36200 });
    expect(googleMapsFake.calls.geocode).toBe(1);
    expect(googleMapsFake.calls.route).toBe(1);
    expect(await countAddresses()).toBe(addressesBefore);
  });

  it('ignora is_active pero exige configuración', async () => {
    const { carrierId } = await createTestShipping(2000);
    shippingSettingsFake.setChannel('web', { is_active: false });
    const inactive = await call('POST', '/settings/simulate', adminToken(), {
      channel: 'web',
      address_text: 'Av. Corrientes 1234',
      subtotal: 0
    });
    expect(inactive.json.data.option.carrierId).toBe(carrierId);

    shippingSettingsFake.setChannel('web', { price_per_km: null });
    const unconfigured = await call('POST', '/settings/simulate', adminToken(), {
      channel: 'web',
      address_text: 'Av. Corrientes 1234',
      subtotal: 0
    });
    expect(unconfigured.status).toBe(200);
    expect(unconfigured.json.data.error.code).toBe('SHIPPING_NOT_CONFIGURED');
  });

  it('fuera de rango → OUT_OF_RANGE con el mismo mensaje que la cotización', async () => {
    await createTestShipping(2000);
    googleMapsFake.setDistance(400_000);
    const res = await call('POST', '/settings/simulate', adminToken(), {
      channel: 'web',
      address_text: 'Mar del Plata 1234',
      subtotal: 0
    });
    expect(res.json.data.error).toEqual({
      code: 'OUT_OF_RANGE',
      message: 'Tu dirección está a 400 km del depósito. Enviamos hasta 300 km.'
    });
  });

  it('dirección no ubicada → ADDRESS_NOT_FOUND', async () => {
    await createTestShipping(2000);
    googleMapsFake.setGeocode({ status: 'not_found' });
    const res = await call('POST', '/settings/simulate', adminToken(), {
      channel: 'web',
      address_text: 'zzzzzzzzzz',
      subtotal: 0
    });
    expect(res.json.data.error.code).toBe('ADDRESS_NOT_FOUND');
    expect(googleMapsFake.calls.route).toBe(0);
  });

  it('Google caído → 200 con SHIPPING_UNAVAILABLE', async () => {
    await createTestShipping(2000);
    googleMapsFake.setDistance('unavailable');
    const res = await call('POST', '/settings/simulate', adminToken(), {
      channel: 'web',
      address_text: 'Av. Corrientes 1234',
      subtotal: 0
    });
    expect(res.status).toBe(200);
    expect(res.json.data.error.code).toBe('SHIPPING_UNAVAILABLE');
  });

  it('body inválido → 400 VALIDATION_ERROR', async () => {
    const res = await call('POST', '/settings/simulate', adminToken(), {
      channel: 'web',
      address_text: 'abc',
      subtotal: -1
    });
    expect(res.status).toBe(400);
    expect(res.json.error.code).toBe('VALIDATION_ERROR');
  });
});

describe('transportista asignado a un canal', () => {
  const MESSAGE =
    'El transportista está asignado a un canal de envío. Cambialo en Envíos antes de desactivarlo.';

  it('desactivarlo → 400 CARRIER_IN_USE y sigue activo', async () => {
    const { carrierId } = await createTestShipping(1500);
    const res = await call('PATCH', `/admin/carriers/${carrierId}`, adminToken(), {
      is_active: false
    });
    expect(res.status).toBe(400);
    expect(res.json.error.code).toBe('CARRIER_IN_USE');
    expect(res.json.error.message).toBe(MESSAGE);
    const row = await query<{ is_active: boolean }>(
      'SELECT is_active FROM shipping_carriers WHERE id = $1',
      [carrierId]
    );
    expect(row.rows[0].is_active).toBe(true);
  });

  it('borrarlo → 400 CARRIER_IN_USE y no se borra', async () => {
    const { carrierId } = await createTestShipping(1500);
    const res = await call('DELETE', `/admin/carriers/${carrierId}`, adminToken());
    expect(res.status).toBe(400);
    expect(res.json.error.code).toBe('CARRIER_IN_USE');
    const row = await query<{ deleted_at: Date | null }>(
      'SELECT deleted_at FROM shipping_carriers WHERE id = $1',
      [carrierId]
    );
    expect(row.rows[0].deleted_at).toBeNull();
  });

  it('un transportista sin asignar se desactiva', async () => {
    const { carrierId } = await createTestShipping(1500);
    shippingSettingsFake.setChannel('web', { carrier_id: null, is_active: false });
    shippingSettingsFake.setChannel('bot', { carrier_id: null, is_active: false });
    const res = await call('PATCH', `/admin/carriers/${carrierId}`, adminToken(), {
      is_active: false
    });
    expect(res.status).toBe(200);
  });
});
