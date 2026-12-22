// apps/api/src/tests/shipping/shipping-zones.routes.test.ts
//
// API admin de zonas de envío (canal bot) y modo de cobro del canal. El repositorio de zonas y la
// configuración de envío son fakes globales: ningún test toca las zonas reales de staging.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import shippingRoutes from '../../modules/shipping/shipping.routes.js';
import { errorHandler } from '../../shared/middleware/error.middleware.js';
import { camelCaseResponse } from '../../shared/middleware/camel-case.middleware.js';
import { generateAccessToken } from '../../modules/auth/auth.service.js';
import { shippingSettingsFake } from '../fakes/shipping-settings.fake.js';
import { shippingZonesFake } from '../fakes/shipping-zones.fake.js';
import { createTestShipping } from '../helpers.js';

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

const adminToken = () =>
  generateAccessToken({
    id: '00000000-0000-0000-0000-0000000000aa',
    email: 'admin@vitest.local',
    role: 'admin'
  });
const customerToken = () =>
  generateAccessToken({
    id: '00000000-0000-0000-0000-0000000000cc',
    email: 'customer@vitest.local',
    role: 'customer'
  });

const zoneBody = (overrides: Record<string, unknown> = {}) => ({
  name: 'Oeste 1',
  free_shipping_from: 40000,
  price: 5000,
  localities: [
    { name: 'Moreno', province: 'Buenos Aires' },
    { name: ' Gral. Rodríguez ', province: 'Buenos Aires' }
  ],
  ...overrides
});

const ZONE_ID = '00000000-0000-4000-8000-000000000001';

describe('autorización', () => {
  it('sin sesión → 401 y cliente → 403 en todas las rutas de zonas', async () => {
    const routes: Array<[string, string]> = [
      ['GET', '/settings/zones'],
      ['POST', '/settings/zones'],
      ['POST', '/settings/zones/match'],
      ['PUT', `/settings/zones/${ZONE_ID}`],
      ['DELETE', `/settings/zones/${ZONE_ID}`]
    ];
    for (const [method, path] of routes) {
      expect((await call(method, path)).status).toBe(401);
      const body = method === 'GET' ? undefined : zoneBody();
      expect((await call(method, path, customerToken(), body)).status).toBe(403);
    }
  });
});

describe('ABM de zonas', () => {
  it('POST crea con localidades normalizadas y GET la lista en camelCase', async () => {
    const created = await call('POST', '/settings/zones', adminToken(), zoneBody());

    expect(created.status).toBe(201);
    expect(created.json.data).toMatchObject({
      name: 'Oeste 1',
      freeShippingFrom: 40000,
      price: 5000,
      isActive: true,
      sortOrder: 0
    });
    expect(created.json.data.localities).toEqual(
      expect.arrayContaining([
        { name: 'Moreno', normalizedName: 'moreno', province: 'Buenos Aires' },
        { name: 'Gral. Rodríguez', normalizedName: 'general rodriguez', province: 'Buenos Aires' }
      ])
    );
    expect(shippingZonesFake.storeInfoTouches).toBe(1);

    const list = await call('GET', '/settings/zones', adminToken());
    expect(list.status).toBe(200);
    expect(list.json.data).toHaveLength(1);
  });

  it('price null (sin dato) es válido; price 0 no', async () => {
    expect(
      (await call('POST', '/settings/zones', adminToken(), zoneBody({ price: null }))).status
    ).toBe(201);
    const zero = await call(
      'POST',
      '/settings/zones',
      adminToken(),
      zoneBody({
        name: 'Otra',
        price: 0,
        localities: [{ name: 'Luján', province: 'Buenos Aires' }]
      })
    );
    expect(zero.status).toBe(400);
    expect(zero.json.error.code).toBe('VALIDATION_ERROR');
  });

  it('sin localidades o provincia inválida → 400', async () => {
    expect(
      (await call('POST', '/settings/zones', adminToken(), zoneBody({ localities: [] }))).status
    ).toBe(400);
    expect(
      (
        await call(
          'POST',
          '/settings/zones',
          adminToken(),
          zoneBody({ localities: [{ name: 'Moreno', province: 'Bs As' }] })
        )
      ).status
    ).toBe(400);
  });

  it('la misma localidad dos veces en el body (aunque se escriba distinto) → 400', async () => {
    const res = await call(
      'POST',
      '/settings/zones',
      adminToken(),
      zoneBody({
        localities: [
          { name: 'General Rodríguez', province: 'Buenos Aires' },
          { name: 'Gral. Rodriguez', province: 'Buenos Aires' }
        ]
      })
    );
    expect(res.status).toBe(400);
    expect(res.json.error.details[0]).toMatchObject({ field: 'localities.1.name' });
  });

  it('localidad que ya está en otra zona → 409 LOCALITY_IN_OTHER_ZONE con el detalle', async () => {
    shippingZonesFake.addZone({ name: 'Oeste 2', localities: [{ name: 'Moreno' }] });

    const res = await call('POST', '/settings/zones', adminToken(), zoneBody());

    expect(res.status).toBe(409);
    expect(res.json.error.code).toBe('LOCALITY_IN_OTHER_ZONE');
    expect(res.json.error.message).toBe('"Moreno" ya está en la zona "Oeste 2"');
    expect(res.json.error.details).toEqual([
      { name: 'Moreno', province: 'Buenos Aires', zoneName: 'Oeste 2' }
    ]);
  });

  it('CABA solo puede estar en una zona', async () => {
    shippingZonesFake.addZone({
      name: 'Capital',
      localities: [{ name: 'Capital Federal', province: 'CABA' }]
    });

    const res = await call(
      'POST',
      '/settings/zones',
      adminToken(),
      zoneBody({ localities: [{ name: 'Palermo', province: 'CABA' }] })
    );
    expect(res.status).toBe(409);
    expect(res.json.error.code).toBe('LOCALITY_IN_OTHER_ZONE');
  });

  it('nombre repetido (sin importar mayúsculas) → 409 ZONE_NAME_TAKEN', async () => {
    shippingZonesFake.addZone({ name: 'Oeste 1', localities: [{ name: 'Luján' }] });

    const res = await call('POST', '/settings/zones', adminToken(), zoneBody({ name: 'oeste 1' }));
    expect(res.status).toBe(409);
    expect(res.json.error.code).toBe('ZONE_NAME_TAKEN');
  });

  it('PUT reemplaza montos y localidades; puede conservar sus propias localidades', async () => {
    const zone = shippingZonesFake.addZone({
      name: 'Oeste 1',
      free_shipping_from: 40000,
      price: 5000,
      localities: [{ name: 'Moreno' }, { name: 'Luján' }]
    });

    const res = await call(
      'PUT',
      `/settings/zones/${zone.id}`,
      adminToken(),
      zoneBody({
        free_shipping_from: 45000,
        is_active: false,
        localities: [{ name: 'Moreno', province: 'Buenos Aires' }]
      })
    );

    expect(res.status).toBe(200);
    expect(res.json.data).toMatchObject({ freeShippingFrom: 45000, isActive: false });
    expect(res.json.data.localities.map((l: { name: string }) => l.name)).toEqual(['Moreno']);
    expect(shippingZonesFake.storeInfoTouches).toBe(1);
  });

  it('PUT y DELETE de una zona inexistente → 404 ZONE_NOT_FOUND; id inválido → 400', async () => {
    const put = await call('PUT', `/settings/zones/${ZONE_ID}`, adminToken(), zoneBody());
    expect(put.status).toBe(404);
    expect(put.json.error.code).toBe('ZONE_NOT_FOUND');
    expect((await call('DELETE', `/settings/zones/${ZONE_ID}`, adminToken())).status).toBe(404);
    expect((await call('DELETE', '/settings/zones/no-es-uuid', adminToken())).status).toBe(400);
  });

  it('DELETE borra la zona', async () => {
    const zone = shippingZonesFake.addZone({ name: 'Oeste 1', localities: [{ name: 'Moreno' }] });

    const res = await call('DELETE', `/settings/zones/${zone.id}`, adminToken());

    expect(res.status).toBe(200);
    expect(res.json.data).toEqual({ deleted: true });
    expect((await call('GET', '/settings/zones', adminToken())).json.data).toEqual([]);
  });
});

describe('POST /settings/zones/match (Probar localidad)', () => {
  it('reconoce la localidad y aplica el precio según el subtotal', async () => {
    shippingZonesFake.addZone({
      name: 'Oeste 1',
      free_shipping_from: 40000,
      price: 5000,
      localities: [{ name: 'Moreno' }]
    });

    const below = await call('POST', '/settings/zones/match', adminToken(), {
      city: 'moreno',
      province: 'Buenos Aires',
      subtotal: 30000
    });
    expect(below.status).toBe(200);
    expect(below.json.data).toMatchObject({
      match: { zoneName: 'Oeste 1', locality: 'Moreno', price: 5000, freeShippingFrom: 40000 },
      error: null
    });

    const free = await call('POST', '/settings/zones/match', adminToken(), {
      city: 'Moreno',
      province: 'Buenos Aires',
      subtotal: 40000
    });
    expect(free.json.data.match.price).toBe(0);
  });

  it('sin zona → LOCALITY_NOT_COVERED; zona sin costo bajo el mínimo → SHIPPING_NOT_CONFIGURED', async () => {
    shippingZonesFake.addZone({
      name: 'Oeste 1',
      free_shipping_from: 40000,
      price: null,
      localities: [{ name: 'Moreno' }]
    });

    const none = await call('POST', '/settings/zones/match', adminToken(), {
      city: 'Rosario',
      province: 'Santa Fe'
    });
    expect(none.json.data).toMatchObject({ match: null, error: { code: 'LOCALITY_NOT_COVERED' } });

    const noPrice = await call('POST', '/settings/zones/match', adminToken(), {
      city: 'Moreno',
      province: 'Buenos Aires',
      subtotal: 100
    });
    expect(noPrice.json.data.error.code).toBe('SHIPPING_NOT_CONFIGURED');
  });
});

describe('modo de cobro del canal', () => {
  const channelBody = (carrierId: string, overrides: Record<string, unknown> = {}) => ({
    is_active: true,
    carrier_id: carrierId,
    price_per_km: null,
    max_distance_km: null,
    free_shipping_bands: [],
    estimated_days_min: 1,
    estimated_days_max: 2,
    ...overrides
  });

  it('bot por zona: no exige precio por km ni distancia máxima', async () => {
    const { carrierId } = await createTestShipping();

    const res = await call(
      'PUT',
      '/settings/channels/bot',
      adminToken(),
      channelBody(carrierId, { pricing_mode: 'per_zone' })
    );

    expect(res.status).toBe(200);
    expect(res.json.data).toMatchObject({ pricingMode: 'per_zone', isActive: true });
  });

  it('web por zona → 400 VALIDATION_ERROR', async () => {
    const { carrierId } = await createTestShipping();

    const res = await call(
      'PUT',
      '/settings/channels/web',
      adminToken(),
      channelBody(carrierId, { pricing_mode: 'per_zone' })
    );

    expect(res.status).toBe(400);
    expect(res.json.error.code).toBe('VALIDATION_ERROR');
    expect(res.json.error.details[0]).toMatchObject({ field: 'pricing_mode' });
  });

  it('sin pricing_mode se conserva el modo actual (por zona sigue sin exigir km)', async () => {
    const { carrierId } = await createTestShipping();
    shippingSettingsFake.setChannel('bot', { pricing_mode: 'per_zone' });

    const res = await call('PUT', '/settings/channels/bot', adminToken(), channelBody(carrierId));

    expect(res.status).toBe(200);
    expect(res.json.data.pricingMode).toBe('per_zone');
  });

  it('activar por km sin precio ni distancia sigue siendo 400', async () => {
    const { carrierId } = await createTestShipping();

    const res = await call(
      'PUT',
      '/settings/channels/bot',
      adminToken(),
      channelBody(carrierId, { pricing_mode: 'per_km' })
    );

    expect(res.status).toBe(400);
    expect(res.json.error.code).toBe('VALIDATION_ERROR');
  });
});
