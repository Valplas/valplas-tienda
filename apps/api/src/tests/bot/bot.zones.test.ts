// apps/api/src/tests/bot/bot.zones.test.ts
//
// Envío por zona del canal bot (doc del equipo del bot, 2026-12-20): /quote, /orders, direcciones
// y /store/info. Zonas, configuración de envío y Google son fakes globales (setup.ts).

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as botDomain from '../../modules/bot/bot.domain.js';
import { query } from '../../infrastructure/database/client.js';
import { googleMapsFake } from '../fakes/google-maps.fake.js';
import { shippingSettingsFake } from '../fakes/shipping-settings.fake.js';
import { shippingZonesFake } from '../fakes/shipping-zones.fake.js';
import {
  createTestShipping,
  createTestTier,
  deleteTestTiers,
  randomMobilePhone,
  uniqueSuffix,
  type TestTier
} from '../helpers.js';

vi.mock('../../infrastructure/external/mercadopago.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../infrastructure/external/mercadopago.js')>()),
  createOrderPreference: vi.fn(async () => 'https://mp.vitest/pay')
}));

const round2 = (n: number) => Math.round(n * 100) / 100;

describe('bot: envío por zona', () => {
  let tier: TestTier;
  let carrierId: string;
  let customerId: string;
  /** Compra mínima de Oeste 1: 4 unidades exactas. */
  let minimum: number;

  beforeEach(async () => {
    tier = await createTestTier(50, 1);
    carrierId = (await createTestShipping(1500)).carrierId;
    minimum = round2(tier.unitPrice * 4);
    shippingSettingsFake.setChannel('bot', {
      is_active: true,
      pricing_mode: 'per_zone',
      carrier_id: carrierId,
      carrier_name: 'Flete Valplas',
      estimated_days_min: 1,
      estimated_days_max: 2
    });
    const { customer } = await botDomain.findOrCreateCustomer({
      phone: randomMobilePhone(),
      first_name: 'Cliente',
      last_name: 'Zonas',
      email: `zonas-${uniqueSuffix()}@vitest.local`
    });
    customerId = customer.id;
  });

  afterEach(async () => {
    await deleteTestTiers([tier.tierId]);
  });

  const addOeste1 = (patch: { free_shipping_from?: number; price?: number | null } = {}) =>
    shippingZonesFake.addZone({
      name: 'Oeste 1',
      free_shipping_from: patch.free_shipping_from ?? minimum,
      price: patch.price === undefined ? 5000 : patch.price,
      localities: [{ name: 'Moreno' }, { name: 'Gral. Rodríguez' }, { name: 'Paso del Rey' }]
    });

  const addAddress = (city: string, province = 'Buenos Aires') =>
    botDomain.addCustomerAddress(customerId, {
      alias: 'Casa',
      street: 'Av. Vitest',
      street_number: '742',
      city,
      province,
      postcode: '1744',
      is_default: false
    });

  const quote = (addressId: string, quantity: number) =>
    botDomain.quote({
      customer_id: customerId,
      shipping_address_id: addressId,
      items: [{ product_id: tier.productId, price_list_id: tier.priceListId, quantity }]
    });

  describe('/quote con la tabla del doc (Moreno: mínimo y $5.000)', () => {
    it('subtotal bajo el mínimo → cobra el costo de la zona', async () => {
      addOeste1();
      const address = await addAddress('Moreno');

      const { shipping } = await quote(address.id, 3);

      expect(shipping?.error).toBeNull();
      expect(shipping?.options).toEqual([
        {
          carrier_id: carrierId,
          carrier_name: 'Flete Valplas',
          pricing_mode: 'per_zone',
          zone_name: 'Oeste 1',
          locality: 'Moreno',
          free_shipping_from: minimum,
          price: 5000,
          total: round2(tier.unitPrice * 3 + 5000),
          estimated_days: '1-2'
        }
      ]);
      // Por zona no se calcula distancia
      expect(googleMapsFake.calls.route).toBe(0);
    });

    it('subtotal igual al mínimo → envío gratis', async () => {
      addOeste1();
      const address = await addAddress('Moreno');

      const { shipping } = await quote(address.id, 4);

      expect(shipping?.options[0]).toMatchObject({ price: 0, total: minimum });
    });

    it('"moreno" en minúsculas, un centavo bajo el mínimo → cobra', async () => {
      addOeste1({ free_shipping_from: round2(minimum + 0.01) });
      const address = await addAddress('moreno');

      const { shipping } = await quote(address.id, 4);

      expect(shipping?.options[0]).toMatchObject({
        zone_name: 'Oeste 1',
        locality: 'Moreno',
        price: 5000,
        total: round2(minimum + 5000)
      });
    });

    it('alias con abreviatura: "General Rodriguez" matchea "Gral. Rodríguez"', async () => {
      addOeste1();
      const address = await addAddress('General Rodriguez');

      const { shipping } = await quote(address.id, 4);

      expect(shipping?.options[0]).toMatchObject({ locality: 'Gral. Rodríguez', price: 0 });
    });
  });

  it('localidad sin zona → options [] + LOCALITY_NOT_COVERED; /orders 400 con el mismo código', async () => {
    addOeste1();
    const address = await addAddress('Rosario', 'Santa Fe');

    const { shipping } = await quote(address.id, 3);
    expect(shipping?.options).toEqual([]);
    expect(shipping?.error).toEqual({
      code: 'LOCALITY_NOT_COVERED',
      message: 'Todavía no hacemos envíos a Rosario.'
    });

    await expect(
      botDomain.createOrder({
        customer_id: customerId,
        shipping_address_id: address.id,
        shipping_carrier_id: carrierId,
        items: [{ product_id: tier.productId, price_list_id: tier.priceListId, quantity: 3 }],
        idempotency_key: `test:${uniqueSuffix()}`
      })
    ).rejects.toMatchObject({ code: 'LOCALITY_NOT_COVERED', statusCode: 400 });
  });

  it('zona sin costo y subtotal bajo el mínimo → SHIPPING_NOT_CONFIGURED; sobre el mínimo es gratis', async () => {
    addOeste1({ price: null });
    const address = await addAddress('Moreno');

    const below = await quote(address.id, 3);
    expect(below.shipping?.options).toEqual([]);
    expect(below.shipping?.error?.code).toBe('SHIPPING_NOT_CONFIGURED');

    const above = await quote(address.id, 4);
    expect(above.shipping?.options[0]).toMatchObject({ price: 0 });
  });

  it('una zona inactiva no cubre su localidad', async () => {
    shippingZonesFake.addZone({
      name: 'Oeste 1',
      free_shipping_from: minimum,
      price: 5000,
      is_active: false,
      localities: [{ name: 'Moreno' }]
    });
    const address = await addAddress('Moreno');

    const { shipping } = await quote(address.id, 3);
    expect(shipping?.error?.code).toBe('LOCALITY_NOT_COVERED');
  });

  it('CABA: cualquier barrio cae en la zona con la localidad de CABA', async () => {
    shippingZonesFake.addZone({
      name: 'Capital',
      free_shipping_from: minimum,
      price: 7000,
      localities: [{ name: 'Capital Federal', province: 'CABA' }]
    });
    const address = await addAddress('Palermo', 'CABA');

    const { shipping } = await quote(address.id, 3);
    expect(shipping?.options[0]).toMatchObject({
      zone_name: 'Capital',
      locality: 'Capital Federal',
      price: 7000
    });
  });

  it('/orders cobra lo mismo que /quote y guarda zona y localidad en el pedido', async () => {
    addOeste1();
    const address = await addAddress('Moreno');
    const quoted = await quote(address.id, 3);

    const result = await botDomain.createOrder({
      customer_id: customerId,
      shipping_address_id: address.id,
      shipping_carrier_id: carrierId,
      items: [{ product_id: tier.productId, price_list_id: tier.priceListId, quantity: 3 }],
      idempotency_key: `test:${uniqueSuffix()}`
    });

    expect(result.order.shipping_cost).toBeCloseTo(quoted.shipping?.options[0].price ?? -1, 2);
    const row = (
      await query<Record<string, unknown>>(
        `SELECT shipping_zone_name, shipping_zone_locality, shipping_distance_km,
                shipping_price_per_km, shipping_free_from
         FROM orders WHERE id = $1`,
        [result.order.id]
      )
    ).rows[0];
    expect(row).toMatchObject({
      shipping_zone_name: 'Oeste 1',
      shipping_zone_locality: 'Moreno',
      shipping_distance_km: null,
      shipping_price_per_km: null
    });
    expect(Number(row.shipping_free_from)).toBeCloseTo(minimum, 2);
  });

  it('la dirección del bot informa la zona y si es entregable, sin distancia', async () => {
    addOeste1();
    const covered = await addAddress('Moreno');
    const uncovered = await addAddress('Rosario', 'Santa Fe');

    expect(covered).toMatchObject({
      is_deliverable: true,
      zone_name: 'Oeste 1',
      distance_km: null
    });
    expect(uncovered).toMatchObject({ is_deliverable: false, zone_name: null, distance_km: null });
  });

  describe('respaldo de Google', () => {
    const geoRow = async (id: string) =>
      (
        await query<{
          geo_locality: string | null;
          geo_partido: string | null;
          geo_components_at: Date | null;
        }>(
          'SELECT geo_locality, geo_partido, geo_components_at FROM user_addresses WHERE id = $1',
          [id]
        )
      ).rows[0];

    const forgetComponents = (id: string) =>
      query(
        `UPDATE user_addresses
         SET geo_locality = NULL, geo_partido = NULL, geo_province = NULL, geo_components_at = NULL
         WHERE id = $1`,
        [id]
      );

    it('city mal escrito: la localidad que guardó la geocodificación del alta encuentra la zona', async () => {
      addOeste1();
      googleMapsFake.setComponents({
        locality: 'Moreno',
        partido: 'Moreno',
        province: 'Buenos Aires'
      });
      const address = await addAddress('Moreon');
      const callsAfterCreate = googleMapsFake.calls.components;

      const { shipping } = await quote(address.id, 3);

      expect(shipping?.options[0]).toMatchObject({ zone_name: 'Oeste 1', locality: 'Moreno' });
      // Ya estaban guardados: no se consulta de nuevo
      expect(googleMapsFake.calls.components).toBe(callsAfterCreate);
    });

    it('localidad no listada: el partido de Google la ubica en su zona', async () => {
      addOeste1();
      googleMapsFake.setComponents({
        locality: 'Trujui',
        partido: 'Partido de Moreno',
        province: 'Provincia de Buenos Aires'
      });
      const address = await addAddress('Trujui');

      const { shipping } = await quote(address.id, 3);
      expect(shipping?.options[0]).toMatchObject({ zone_name: 'Oeste 1', locality: 'Moreno' });
    });

    it('dirección vieja sin datos de Google: se consultan una sola vez y se guardan', async () => {
      addOeste1();
      const address = await addAddress('Moreon');
      await forgetComponents(address.id);
      googleMapsFake.setComponents({ locality: 'Moreno', province: 'Buenos Aires' });
      googleMapsFake.calls.components = 0;

      const first = await quote(address.id, 3);
      expect(first.shipping?.options[0]).toMatchObject({ zone_name: 'Oeste 1' });
      expect(googleMapsFake.calls.components).toBe(1);
      expect(await geoRow(address.id)).toMatchObject({
        geo_locality: 'Moreno',
        geo_components_at: expect.any(Date)
      });

      await quote(address.id, 3);
      expect(googleMapsFake.calls.components).toBe(1);
    });

    it('si el texto alcanza no se consulta a Google', async () => {
      addOeste1();
      const address = await addAddress('Moreno');
      await forgetComponents(address.id);
      googleMapsFake.calls.components = 0;

      await quote(address.id, 3);
      expect(googleMapsFake.calls.components).toBe(0);
    });

    it('Google caído → LOCALITY_NOT_COVERED (nunca SHIPPING_UNAVAILABLE) y no marca la dirección', async () => {
      addOeste1();
      const address = await addAddress('Moreon');
      await forgetComponents(address.id);
      googleMapsFake.setComponents('unavailable');

      const { shipping } = await quote(address.id, 3);

      expect(shipping?.error?.code).toBe('LOCALITY_NOT_COVERED');
      expect((await geoRow(address.id)).geo_components_at).toBeNull();
    });

    it('pin de WhatsApp: la geocodificación inversa ubica la zona', async () => {
      addOeste1();
      const address = await addAddress('Moreon');
      // El pin solo se acepta en direcciones que Google no ubicó
      await query(
        "UPDATE user_addresses SET geocode_status = 'not_found', place_id = NULL WHERE id = $1",
        [address.id]
      );
      googleMapsFake.setComponents({ locality: 'Moreno', province: 'Buenos Aires' });
      googleMapsFake.calls.components = 0;

      const pinned = await botDomain.setCustomerAddressLocation(customerId, address.id, {
        latitude: -34.65,
        longitude: -58.79
      });

      expect(googleMapsFake.calls.components).toBe(1);
      expect(pinned).toMatchObject({ is_deliverable: true, zone_name: 'Oeste 1' });
      const { shipping } = await quote(address.id, 3);
      expect(shipping?.options[0]).toMatchObject({ zone_name: 'Oeste 1' });
    });
  });

  describe('/store/info', () => {
    it('por zona: shippingZones activas con sus nombres, y mínimos generales en null', async () => {
      addOeste1();
      shippingZonesFake.addZone({
        name: 'Inactiva',
        free_shipping_from: 1,
        price: 1,
        is_active: false,
        localities: [{ name: 'Luján' }]
      });

      const info = await botDomain.getStoreInfo();

      expect(info.minimum_order).toBeNull();
      expect(info.free_shipping_from).toBeNull();
      expect(info.shipping_zones).toEqual([
        {
          name: 'Oeste 1',
          localities: ['Gral. Rodríguez', 'Moreno', 'Paso del Rey'].sort(),
          free_shipping_from: minimum,
          price: 5000
        }
      ]);
    });

    it('por km o canal inactivo: shippingZones vacío', async () => {
      addOeste1();
      shippingSettingsFake.setChannel('bot', { pricing_mode: 'per_km' });
      expect((await botDomain.getStoreInfo()).shipping_zones).toEqual([]);

      shippingSettingsFake.setChannel('bot', { pricing_mode: 'per_zone', is_active: false });
      expect((await botDomain.getStoreInfo()).shipping_zones).toEqual([]);
    });
  });
});
