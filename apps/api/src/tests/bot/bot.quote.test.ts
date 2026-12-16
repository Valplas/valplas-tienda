// apps/api/src/tests/bot/bot.quote.test.ts
//
// POST /api/bot/quote con envío por distancia (canal bot) y direcciones del bot con
// is_deliverable/distance_km. Google y la configuración de envío son fakes globales (setup.ts).

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import botRoutes from '../../modules/bot/bot.routes.js';
import * as botDomain from '../../modules/bot/bot.domain.js';
import { errorHandler } from '../../shared/middleware/error.middleware.js';
import { camelCaseResponse } from '../../shared/middleware/camel-case.middleware.js';
import { env } from '../../env.js';
import {
  createTestTier,
  deleteTestTiers,
  randomMobilePhone,
  uniqueSuffix,
  type TestTier
} from '../helpers.js';
import { googleMapsFake } from '../fakes/google-maps.fake.js';
import { shippingSettingsFake } from '../fakes/shipping-settings.fake.js';

const API_KEY = 'k'.repeat(64);
const CARRIER_ID = '00000000-0000-4000-8000-0000000000c1';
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

async function call(path: string, body?: unknown) {
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': API_KEY },
    body: JSON.stringify(body)
  });
  return { status: res.status, body: (await res.json()) as any };
}

function configureBotChannel(patch: Record<string, unknown> = {}) {
  shippingSettingsFake.setChannel('bot', {
    is_active: true,
    carrier_id: CARRIER_ID,
    carrier_name: 'Flete Valplas',
    price_per_km: 2000,
    max_distance_km: 300,
    free_shipping_bands: [
      { max_km: 10, min_amount: 40000 },
      { max_km: 20, min_amount: 55000 },
      { max_km: 30, min_amount: 80000 }
    ],
    estimated_days_min: 1,
    estimated_days_max: 3,
    ...patch
  });
}

describe('bot: /quote con envío por distancia', () => {
  let tier: TestTier;
  let customerId: string;
  let addressId: string;

  beforeEach(async () => {
    tier = await createTestTier(5000, 1);
    const { customer } = await botDomain.findOrCreateCustomer({
      phone: randomMobilePhone(),
      first_name: 'Cliente',
      last_name: 'Quote',
      email: `quote-${uniqueSuffix()}@vitest.local`
    });
    customerId = customer.id;
    const address = await botDomain.addCustomerAddress(customerId, {
      alias: 'Casa',
      street: 'Av. Vitest',
      street_number: '742',
      city: 'Buenos Aires',
      province: 'CABA',
      postcode: '1043',
      is_default: false
    });
    addressId = address.id;
  });

  afterEach(async () => {
    await deleteTestTiers([tier.tierId]);
  });

  const quote = (quantity: number, extra: Record<string, unknown> = {}) =>
    call('/quote', {
      customer_id: customerId,
      shipping_address_id: addressId,
      items: [{ product_id: tier.productId, price_list_id: tier.priceListId, quantity }],
      ...extra
    });

  it('18,1 km a $2.000/km con subtotal bajo: una opción con tramo, precio y total', async () => {
    configureBotChannel();
    googleMapsFake.setDistance(18040);

    const { status, body } = await quote(1);

    expect(status).toBe(200);
    expect(body.data.shipping).toMatchObject({ postcode: '1043', error: null });
    expect(body.data.shipping.options).toEqual([
      {
        carrierId: CARRIER_ID,
        carrierName: 'Flete Valplas',
        pricingMode: 'per_km',
        pricePerKm: 2000,
        distanceKm: 18.1,
        freeShippingFrom: 55000,
        price: 36200,
        estimatedDays: '1-3',
        total: Math.round((body.data.subtotal + 36200) * 100) / 100
      }
    ]);
  });

  it('con el subtotal sobre el mínimo del tramo el envío es gratis', async () => {
    configureBotChannel();
    googleMapsFake.setDistance(18040);
    const unit = (await quote(1)).body.data.subtotal as number;
    const quantity = Math.ceil(60000 / unit);

    const { body } = await quote(quantity);

    expect(body.data.subtotal).toBeGreaterThanOrEqual(55000);
    expect(body.data.shipping.options[0]).toMatchObject({
      price: 0,
      freeShippingFrom: 55000,
      total: body.data.subtotal
    });
  });

  it('estimated_days colapsa "1-1" y admite un solo extremo o ninguno', async () => {
    googleMapsFake.setDistance(5000);
    configureBotChannel({ estimated_days_min: 2, estimated_days_max: 2 });
    expect((await quote(1)).body.data.shipping.options[0].estimatedDays).toBe('2');
    configureBotChannel({ estimated_days_min: null, estimated_days_max: 4 });
    expect((await quote(1)).body.data.shipping.options[0].estimatedDays).toBe('4');
    configureBotChannel({ estimated_days_min: null, estimated_days_max: null });
    expect((await quote(1)).body.data.shipping.options[0].estimatedDays).toBeNull();
  });

  it('canal inactivo → SHIPPING_NOT_CONFIGURED sin opciones', async () => {
    const { body } = await quote(1);
    expect(body.data.shipping.options).toEqual([]);
    expect(body.data.shipping.error).toEqual({
      code: 'SHIPPING_NOT_CONFIGURED',
      message: 'Por el momento no hacemos envíos a domicilio.'
    });
  });

  it('fuera de rango → OUT_OF_RANGE con los km formateados', async () => {
    configureBotChannel({ max_distance_km: 15 });
    googleMapsFake.setDistance(18040);
    const { body } = await quote(1);
    expect(body.data.shipping.options).toEqual([]);
    expect(body.data.shipping.error).toEqual({
      code: 'OUT_OF_RANGE',
      message: 'Tu dirección está a 18,1 km del depósito. Enviamos hasta 15 km.'
    });
  });

  it('solo postcode → ADDRESS_REQUIRED', async () => {
    configureBotChannel();
    const { status, body } = await call('/quote', {
      postcode: '1043',
      items: [{ product_id: tier.productId, price_list_id: tier.priceListId, quantity: 1 }]
    });
    expect(status).toBe(200);
    expect(body.data.shipping).toEqual({
      postcode: '1043',
      options: [],
      error: {
        code: 'ADDRESS_REQUIRED',
        message: 'El envío se calcula con la dirección de entrega.'
      }
    });
  });

  it('sin dirección ni postcode → shipping null', async () => {
    const { body } = await call('/quote', {
      items: [{ product_id: tier.productId, price_list_id: tier.priceListId, quantity: 1 }]
    });
    expect(body.data.shipping).toBeNull();
  });

  it('el alta de dirección del bot devuelve isDeliverable y distanceKm', async () => {
    configureBotChannel();
    googleMapsFake.setDistance(18040);
    const { status, body } = await call(`/customers/${customerId}/addresses`, {
      alias: 'Depósito cliente',
      street: 'Calle Falsa',
      street_number: '123',
      city: 'Buenos Aires',
      province: 'CABA',
      postcode: '1043'
    });
    expect(status).toBe(201);
    expect(body.data.address).toHaveProperty('isDeliverable');
    expect(body.data.address).toHaveProperty('distanceKm');
  });
});
