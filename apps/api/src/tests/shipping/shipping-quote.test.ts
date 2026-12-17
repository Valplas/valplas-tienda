import { describe, it, expect } from 'vitest';
import { query } from '../../infrastructure/database/client.js';
import * as addressRepository from '../../modules/addresses/address.repository.js';
import { quoteShipping, quoteErrorToAppError } from '../../modules/shipping/shipping-quote.js';
import type { UserAddress } from '../../modules/addresses/address.types.js';
import { googleMapsFake } from '../fakes/google-maps.fake.js';
import { shippingSettingsFake } from '../fakes/shipping-settings.fake.js';
import { createTestShipping, createTestAddress, createTestUser } from '../helpers.js';

async function configureBot() {
  const { carrierId } = await createTestShipping();
  shippingSettingsFake.setChannel('bot', {
    is_active: true,
    carrier_id: carrierId,
    carrier_name: 'Flete Valplas',
    price_per_km: 2000,
    max_distance_km: 300,
    free_shipping_bands: [
      { max_km: 10, min_amount: 40000 },
      { max_km: 20, min_amount: 55000 },
      { max_km: 30, min_amount: 80000 }
    ],
    estimated_days_min: 1,
    estimated_days_max: 3
  });
  return carrierId;
}

async function newAddress(): Promise<UserAddress> {
  const user = await createTestUser();
  const created = await createTestAddress(user.id);
  const address = await addressRepository.findAddressById(created.id);
  return address as UserAddress;
}

const quote = (address: UserAddress, subtotal: number) =>
  quoteShipping({ channel: 'bot', address, subtotal });

describe('quoteShipping', () => {
  it('dirección editada durante la cotización: SHIPPING_UNAVAILABLE sin consultar la ruta', async () => {
    await configureBot();
    const stale = await newAddress();
    await query("UPDATE user_addresses SET street = 'Otra Calle' WHERE id = $1", [stale.id]);

    const result = await quote(stale, 14400);

    expect(result.option).toBeNull();
    expect(result.error?.code).toBe('SHIPPING_UNAVAILABLE');
    expect(googleMapsFake.calls.route).toBe(0);
  });

  it('transportista del canal inactivo o borrado → SHIPPING_NOT_CONFIGURED', async () => {
    await configureBot();
    shippingSettingsFake.setChannel('bot', { carrier_active: false });
    const result = await quote(await newAddress(), 14400);
    expect(result.option).toBeNull();
    expect(result.error?.code).toBe('SHIPPING_NOT_CONFIGURED');
    expect(googleMapsFake.calls.route).toBe(0);
  });

  it('cotiza por distancia de ruta', async () => {
    const carrierId = await configureBot();
    googleMapsFake.setDistance(18040);
    const address = await newAddress();
    const result = await quote(address, 14400);
    expect(result.error).toBeNull();
    expect(result.option).toEqual({
      carrier_id: carrierId,
      carrier_name: 'Flete Valplas',
      pricing_mode: 'per_km',
      price_per_km: 2000,
      distance_km: 18.1,
      free_shipping_from: 55000,
      price: 36200,
      estimated_days_min: 1,
      estimated_days_max: 3
    });
  });

  it('envío gratis sobre el monto del tramo', async () => {
    await configureBot();
    googleMapsFake.setDistance(18040);
    const address = await newAddress();
    const result = await quote(address, 60000);
    expect(result.option?.price).toBe(0);
  });

  it('usa la caché en la segunda cotización', async () => {
    await configureBot();
    googleMapsFake.setDistance(18040);
    const address = await newAddress();
    await quote(address, 1000);
    const routes = googleMapsFake.calls.route;
    const again = await quote(
      (await addressRepository.findAddressById(address.id)) as UserAddress,
      1000
    );
    expect(again.option?.distance_km).toBe(18.1);
    expect(googleMapsFake.calls.route).toBe(routes);
  });

  it('recalcula si la caché tiene más de 30 días', async () => {
    await configureBot();
    googleMapsFake.setDistance(18040);
    const address = await newAddress();
    await quote(address, 1000);
    await query(
      "UPDATE user_addresses SET route_computed_at = NOW() - INTERVAL '31 days' WHERE id = $1",
      [address.id]
    );
    const routes = googleMapsFake.calls.route;
    await quote((await addressRepository.findAddressById(address.id)) as UserAddress, 1000);
    expect(googleMapsFake.calls.route).toBe(routes + 1);
  });

  it('recalcula si cambió el depósito', async () => {
    await configureBot();
    googleMapsFake.setDistance(18040);
    const address = await newAddress();
    await quote(address, 1000);
    shippingSettingsFake.setDepot({ address: 'vitest depot', place_id: 'fake-depot-2' });
    const routes = googleMapsFake.calls.route;
    await quote((await addressRepository.findAddressById(address.id)) as UserAddress, 1000);
    expect(googleMapsFake.calls.route).toBe(routes + 1);
    expect(googleMapsFake.lastRoute?.origin).toBe('fake-depot-2');
  });

  it('canal inactivo: SHIPPING_NOT_CONFIGURED sin llamar a Google', async () => {
    const address = await newAddress();
    const result = await quote(address, 1000);
    expect(result.option).toBeNull();
    expect(result.error).toEqual({
      code: 'SHIPPING_NOT_CONFIGURED',
      message: 'Por el momento no hacemos envíos a domicilio.'
    });
    expect(googleMapsFake.calls.route).toBe(0);
    expect(googleMapsFake.calls.geocode).toBe(0);
  });

  it('depósito sin place_id que no se ubica: SHIPPING_NOT_CONFIGURED', async () => {
    await configureBot();
    shippingSettingsFake.setDepot({ address: 'nowhere', place_id: null });
    googleMapsFake.setGeocode({ status: 'not_found' });
    const address = await newAddress();
    const result = await quote(address, 1000);
    expect(result.error?.code).toBe('SHIPPING_NOT_CONFIGURED');
    expect(googleMapsFake.calls.route).toBe(0);
  });

  it('dirección not_found: ADDRESS_NOT_FOUND sin llamar a Google', async () => {
    await configureBot();
    const address = await newAddress();
    await query("UPDATE user_addresses SET geocode_status = 'not_found' WHERE id = $1", [
      address.id
    ]);
    const result = await quote(
      (await addressRepository.findAddressById(address.id)) as UserAddress,
      1000
    );
    expect(result.error).toEqual({
      code: 'ADDRESS_NOT_FOUND',
      message: 'No pudimos ubicar tu dirección. Revisá calle, altura y localidad.'
    });
    expect(googleMapsFake.calls.route).toBe(0);
    expect(googleMapsFake.calls.geocode).toBe(0);
  });

  it('sin ruta: regeocodifica una vez y deja la dirección not_found', async () => {
    await configureBot();
    googleMapsFake.setDistance(null);
    const address = await newAddress();
    const result = await quote(address, 1000);
    expect(result.error?.code).toBe('ADDRESS_NOT_FOUND');
    // Geocodificación inicial (pending) + una regeocodificación
    expect(googleMapsFake.calls.geocode).toBe(2);
    expect(googleMapsFake.calls.route).toBe(2);
    const stored = await addressRepository.findAddressById(address.id);
    expect(stored?.geocode_status).toBe('not_found');
  });

  it('fuera de rango: OUT_OF_RANGE con mensaje exacto', async () => {
    await configureBot();
    googleMapsFake.setDistance(300050);
    const address = await newAddress();
    const result = await quote(address, 1000);
    expect(result.option).toBeNull();
    expect(result.error).toEqual({
      code: 'OUT_OF_RANGE',
      message: 'Tu dirección está a 300,1 km del depósito. Enviamos hasta 300 km.'
    });
  });

  it('Google caído: SHIPPING_UNAVAILABLE sin lanzar', async () => {
    await configureBot();
    googleMapsFake.setDistance('unavailable');
    const address = await newAddress();
    const result = await quote(address, 1000);
    expect(result.error).toEqual({
      code: 'SHIPPING_UNAVAILABLE',
      message: 'No pudimos calcular el envío. Probá de nuevo en unos minutos.'
    });
  });

  it('Google caído al geocodificar: SHIPPING_UNAVAILABLE', async () => {
    await configureBot();
    googleMapsFake.setGeocode('unavailable');
    const address = await newAddress();
    const result = await quote(address, 1000);
    expect(result.error?.code).toBe('SHIPPING_UNAVAILABLE');
  });
});

describe('quoteErrorToAppError', () => {
  it('ADDRESS_NOT_FOUND se expone como ADDRESS_NOT_LOCATED (400)', () => {
    const err = quoteErrorToAppError({ code: 'ADDRESS_NOT_FOUND', message: 'x' });
    expect(err.code).toBe('ADDRESS_NOT_LOCATED');
    expect(err.statusCode).toBe(400);
  });

  it('otros códigos se mantienen', () => {
    const err = quoteErrorToAppError({ code: 'OUT_OF_RANGE', message: 'y' });
    expect(err.code).toBe('OUT_OF_RANGE');
    expect(err.message).toBe('y');
    expect(err.statusCode).toBe(400);
  });
});
