// apps/api/src/tests/bot/bot.location.test.ts
//
// PUT /api/bot/customers/:id/addresses/:addressId/location: el cliente manda su ubicación de
// WhatsApp para una dirección que Google no pudo ubicar. Contra la DB real; Google y la
// configuración de envío son fakes globales (setup.ts).

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import botRoutes from '../../modules/bot/bot.routes.js';
import * as botDomain from '../../modules/bot/bot.domain.js';
import { errorHandler } from '../../shared/middleware/error.middleware.js';
import { camelCaseResponse } from '../../shared/middleware/camel-case.middleware.js';
import { query } from '../../infrastructure/database/client.js';
import { env } from '../../env.js';
import {
  createTestShipping,
  createTestTier,
  deleteTestTiers,
  randomMobilePhone,
  uniqueSuffix,
  type TestTier
} from '../helpers.js';
import { googleMapsFake } from '../fakes/google-maps.fake.js';

const API_KEY = 'k'.repeat(64);
let server: Server;
let base: string;

beforeAll(async () => {
  env.BOT_API_KEYS.push(API_KEY);
  const app = express();
  app.use(express.json());
  app.use(camelCaseResponse);
  app.use('/api/bot', botRoutes);
  app.use(errorHandler);
  await new Promise<void>((resolve) => {
    server = app.listen(0, resolve);
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/bot`;
});

afterAll(async () => {
  env.BOT_API_KEYS.splice(env.BOT_API_KEYS.indexOf(API_KEY), 1);
  await new Promise((resolve) => server.close(resolve));
});

async function call(method: string, path: string, body?: unknown) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-api-key': API_KEY },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: res.status, body: (await res.json()) as any };
}

const POINT = { latitude: -34.6037, longitude: -58.3816 };

async function createCustomerWithAddress() {
  const { customer } = await botDomain.findOrCreateCustomer({
    phone: randomMobilePhone(),
    first_name: 'Cliente',
    last_name: 'Pin',
    email: `pin-${uniqueSuffix()}@vitest.local`
  });
  const address = await botDomain.addCustomerAddress(customer.id, {
    alias: 'Casa',
    street: 'Calle Inexistente',
    street_number: '999',
    city: 'Buenos Aires',
    province: 'CABA',
    postcode: '1043',
    is_default: false
  });
  return { customerId: customer.id, addressId: address.id as string };
}

async function markNotFound(addressId: string) {
  await query(
    `UPDATE user_addresses SET geocode_status = 'not_found', place_id = NULL,
       latitude = NULL, longitude = NULL WHERE id = $1`,
    [addressId]
  );
}

const row = async (addressId: string) =>
  (
    await query<any>(
      `SELECT geocode_status, latitude::float8 AS latitude, longitude::float8 AS longitude,
              place_id, route_distance_m FROM user_addresses WHERE id = $1`,
      [addressId]
    )
  ).rows[0];

describe('bot: PUT /customers/:id/addresses/:addressId/location', () => {
  let customerId: string;
  let addressId: string;
  const url = () => `/customers/${customerId}/addresses/${addressId}/location`;

  beforeEach(async () => {
    await createTestShipping();
    ({ customerId, addressId } = await createCustomerWithAddress());
    await markNotFound(addressId);
  });

  it('pins a not_found address', async () => {
    const { status, body } = await call('PUT', url(), POINT);

    expect(status).toBe(200);
    expect(body.data.address.geocodeStatus).toBe('pinned');
    expect(body.data.address.isDeliverable).toBe(true);
    expect(await row(addressId)).toMatchObject({
      geocode_status: 'pinned',
      latitude: POINT.latitude,
      longitude: POINT.longitude,
      place_id: null
    });
  });

  it('re-pinning drops the cached route', async () => {
    await call('PUT', url(), POINT);
    await query(
      `UPDATE user_addresses SET route_distance_m = 5000, route_origin_place_id = 'x',
         route_computed_at = NOW() WHERE id = $1`,
      [addressId]
    );
    const next = { latitude: -34.61, longitude: -58.39 };

    const { status } = await call('PUT', url(), next);

    expect(status).toBe(200);
    expect(await row(addressId)).toMatchObject({
      route_distance_m: null,
      latitude: next.latitude,
      longitude: next.longitude
    });
  });

  it('rejects an inactive address and leaves the row unchanged', async () => {
    await query('UPDATE user_addresses SET is_active = false WHERE id = $1', [addressId]);

    const { status, body } = await call('PUT', url(), POINT);

    expect(status).toBe(400);
    expect(body.error.code).toBe('INVALID_SHIPPING_ADDRESS');
    expect(await row(addressId)).toMatchObject({
      geocode_status: 'not_found',
      latitude: null,
      longitude: null
    });
  });

  it('rejects a pending address and leaves the row unchanged', async () => {
    await query("UPDATE user_addresses SET geocode_status = 'pending' WHERE id = $1", [addressId]);

    const { status, body } = await call('PUT', url(), POINT);

    expect(status).toBe(400);
    expect(body.error.code).toBe('LOCATION_NOT_NEEDED');
    expect(await row(addressId)).toMatchObject({
      geocode_status: 'pending',
      latitude: null,
      longitude: null
    });
  });

  it('rejects a located address', async () => {
    await query('UPDATE user_addresses SET geocode_status = $2, place_id = $3 WHERE id = $1', [
      addressId,
      'located',
      'fake:x'
    ]);

    const { status, body } = await call('PUT', url(), POINT);

    expect(status).toBe(400);
    expect(body.error.code).toBe('LOCATION_NOT_NEEDED');
    expect(await row(addressId)).toMatchObject({
      geocode_status: 'located',
      latitude: null,
      place_id: 'fake:x'
    });
  });

  it('rejects a point outside Argentina but accepts the boundary', async () => {
    const outside = await call('PUT', url(), { latitude: 40.4, longitude: -3.7 });
    expect(outside.status).toBe(400);
    expect(outside.body.error.code).toBe('INVALID_LOCATION');
    expect(outside.body.error.message).toBe('La ubicación tiene que estar en Argentina.');
    expect((await row(addressId)).geocode_status).toBe('not_found');

    const edge = await call('PUT', url(), { latitude: -55.2, longitude: -73.6 });
    expect(edge.status).toBe(200);
  });

  it('rejects string coordinates', async () => {
    const { status, body } = await call('PUT', url(), {
      latitude: '-34.6',
      longitude: '-58.4'
    });

    expect(status).toBe(400);
    expect(body.error.code).toBe('VALIDATION_ERROR');
  });

  it("rejects another customer's address and an unknown customer", async () => {
    const other = await createCustomerWithAddress();
    await markNotFound(other.addressId);

    const foreign = await call(
      'PUT',
      `/customers/${customerId}/addresses/${other.addressId}/location`,
      POINT
    );
    expect(foreign.status).toBe(400);
    expect(foreign.body.error.code).toBe('INVALID_SHIPPING_ADDRESS');
    expect((await row(other.addressId)).geocode_status).toBe('not_found');

    const unknown = await call(
      'PUT',
      `/customers/00000000-0000-4000-8000-000000000999/addresses/${addressId}/location`,
      POINT
    );
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe('CUSTOMER_NOT_FOUND');
  });

  it('address list exposes geocodeStatus', async () => {
    const { body } = await call('GET', `/customers/${customerId}/addresses`);

    expect(body.data[0].geocodeStatus).toBe('not_found');
  });

  describe('quote after pinning', () => {
    let tier: TestTier;
    beforeEach(async () => {
      tier = await createTestTier(5000, 1);
    });
    afterEach(async () => {
      await deleteTestTiers([tier.tierId]);
    });

    it('quote uses the pin after it is set', async () => {
      await call('PUT', url(), POINT);

      const { status, body } = await call('POST', '/quote', {
        customer_id: customerId,
        shipping_address_id: addressId,
        items: [{ product_id: tier.productId, price_list_id: tier.priceListId, quantity: 1 }]
      });

      expect(status).toBe(200);
      expect(body.data.shipping.options).toHaveLength(1);
      expect(googleMapsFake.lastRoute?.destination).toBe(`${POINT.latitude},${POINT.longitude}`);
    });

    it('re-pinning then quoting routes to the new point', async () => {
      const quote = () =>
        call('POST', '/quote', {
          customer_id: customerId,
          shipping_address_id: addressId,
          items: [{ product_id: tier.productId, price_list_id: tier.priceListId, quantity: 1 }]
        });
      await call('PUT', url(), POINT);
      expect((await quote()).status).toBe(200);
      const routesBefore = googleMapsFake.calls.route;
      const next = { latitude: -34.61, longitude: -58.39 };

      expect((await call('PUT', url(), next)).status).toBe(200);
      const { status } = await quote();

      expect(status).toBe(200);
      expect(googleMapsFake.calls.route).toBeGreaterThan(routesBefore);
      expect(googleMapsFake.lastRoute?.destination).toBe(`${next.latitude},${next.longitude}`);
    });
  });
});
