import { describe, it, expect } from 'vitest';
import { query } from '../../infrastructure/database/client.js';
import * as addressDomain from '../../modules/addresses/address.domain.js';
import * as addressRepository from '../../modules/addresses/address.repository.js';
import { createAddressSchema } from '../../modules/addresses/address.validators.js';
import { annotateDelivery } from '../../modules/shipping/address-delivery.js';
import type { UserAddress } from '../../modules/addresses/address.types.js';
import { googleMapsFake } from '../fakes/google-maps.fake.js';
import { shippingSettingsFake } from '../fakes/shipping-settings.fake.js';
import { createTestUser } from '../helpers.js';

const input = {
  alias: 'Casa',
  street: 'Av. Vitest',
  street_number: '123',
  city: 'Moreno',
  province: 'Buenos Aires',
  postcode: '1744'
};

async function newAddress(userId: string, overrides: Record<string, unknown> = {}) {
  return addressDomain.createAddress(userId, createAddressSchema.parse({ ...input, ...overrides }));
}

describe('geocodificación al guardar direcciones', () => {
  it('createAddress geocodifica y guarda place_id; ignora place_id/lat/lng del cliente', async () => {
    const user = await createTestUser();
    const address = await newAddress(user.id, {
      place_id: 'hack',
      latitude: 1,
      longitude: 2
    });
    expect(address.geocode_status).toBe('located');
    expect(address.place_id).toBe('fake:Av. Vitest 123');
    expect(address.latitude).toBeNull();
    expect(address.longitude).toBeNull();
  });

  it('Google caído: se guarda en pending y no lanza', async () => {
    const user = await createTestUser();
    googleMapsFake.setGeocode('unavailable');
    const address = await newAddress(user.id);
    expect(address.geocode_status).toBe('pending');
    expect(address.place_id).toBeNull();
  });

  it('not_found: queda not_found y no es entregable', async () => {
    const user = await createTestUser();
    googleMapsFake.setGeocode({ status: 'not_found' });
    const address = await newAddress(user.id);
    expect(address.geocode_status).toBe('not_found');
    expect(address.is_deliverable).toBe(false);
  });

  it('updateAddress que cambia la altura borra la caché y re-geocodifica', async () => {
    const user = await createTestUser();
    const address = await newAddress(user.id);
    await query(
      `UPDATE user_addresses SET route_distance_m = 5000, route_origin_place_id = 'x',
         route_computed_at = now() WHERE id = $1`,
      [address.id]
    );
    const before = googleMapsFake.calls.geocode;
    const updated = await addressDomain.updateAddress(address.id, user.id, {
      street_number: '999'
    });
    expect(googleMapsFake.calls.geocode).toBe(before + 1);
    expect(updated.route_distance_m).toBeNull();
    expect(updated.route_origin_place_id).toBeNull();
    expect(updated.place_id).toBe('fake:Av. Vitest 999');
  });

  it('updateAddress de solo alias (o con el mismo valor) no llama a Google', async () => {
    const user = await createTestUser();
    const address = await newAddress(user.id);
    const before = googleMapsFake.calls.geocode;
    await addressDomain.updateAddress(address.id, user.id, { alias: 'Oficina' });
    await addressDomain.updateAddress(address.id, user.id, { street_number: '123' });
    expect(googleMapsFake.calls.geocode).toBe(before);
  });
});

describe('dirección ubicada con punto (pinned)', () => {
  async function pinnedAddress() {
    const user = await createTestUser();
    const address = await newAddress(user.id);
    await query(
      `UPDATE user_addresses SET geocode_status = 'pinned', latitude = -34.6037,
         longitude = -58.3816, place_id = NULL WHERE id = $1`,
      [address.id]
    );
    return { user, address };
  }

  it('editing the street of a pinned address clears the point and re-geocodes', async () => {
    const { user, address } = await pinnedAddress();
    const before = googleMapsFake.calls.geocode;
    const updated = await addressDomain.updateAddress(address.id, user.id, {
      street: 'Av. Nueva'
    });
    expect(googleMapsFake.calls.geocode).toBe(before + 1);
    expect(updated.latitude).toBeNull();
    expect(updated.longitude).toBeNull();
    expect(updated.geocode_status).toBe('located');
  });

  it('editing floor or notes of a pinned address keeps the point', async () => {
    const { user, address } = await pinnedAddress();
    const before = googleMapsFake.calls.geocode;
    const updated = await addressDomain.updateAddress(address.id, user.id, {
      floor: '3',
      notes: 'Timbre roto'
    });
    expect(googleMapsFake.calls.geocode).toBe(before);
    expect(updated.geocode_status).toBe('pinned');
    expect(updated.latitude).toBe(-34.6037);
    expect(updated.longitude).toBe(-58.3816);
  });

  it('a geocode result does not overwrite a pinned address', async () => {
    const { address } = await pinnedAddress();
    const snapshot = {
      street: address.street,
      street_number: address.street_number,
      city: address.city,
      province: address.province,
      postcode: address.postcode
    };
    const result = await addressRepository.saveGeocodeResult(address.id, snapshot, {
      status: 'located',
      place_id: 'x'
    });
    expect(result.geocode_status).toBe('pinned');
    expect(result.latitude).toBe(-34.6037);
    expect(result.longitude).toBe(-58.3816);
  });
});

describe('annotateDelivery', () => {
  const base = {
    geocode_status: 'located',
    route_origin_place_id: 'fake-depot',
    route_distance_m: 400000
  };
  const daysAgo = (d: number) => new Date(Date.now() - d * 86400000);
  const addr = (patch: Partial<UserAddress>) =>
    ({ ...base, route_computed_at: new Date(), ...patch }) as UserAddress;

  it('caché válida sobre el máximo: no entregable y distance_km', async () => {
    shippingSettingsFake.setChannel('web', { max_distance_km: 300 });
    const [a] = await annotateDelivery([addr({})], 'web');
    expect(a.is_deliverable).toBe(false);
    expect(a.distance_km).toBe(400);
  });

  it('caché vencida: entregable y sin distancia', async () => {
    shippingSettingsFake.setChannel('web', { max_distance_km: 300 });
    const [a] = await annotateDelivery([addr({ route_computed_at: daysAgo(31) })], 'web');
    expect(a.is_deliverable).toBe(true);
    expect(a.distance_km).toBeNull();
  });

  it('caché de otro depósito se ignora', async () => {
    shippingSettingsFake.setChannel('web', { max_distance_km: 300 });
    const [a] = await annotateDelivery([addr({ route_origin_place_id: 'otro' })], 'web');
    expect(a.is_deliverable).toBe(true);
    expect(a.distance_km).toBeNull();
  });

  it('dos direcciones = una lectura de configuración; lista vacía = ninguna', async () => {
    await annotateDelivery([addr({}), addr({})], 'web');
    expect(shippingSettingsFake.calls.findChannelSettings).toBe(1);
    expect(shippingSettingsFake.calls.findDepot).toBe(1);
    shippingSettingsFake.reset();
    await annotateDelivery([], 'web');
    expect(shippingSettingsFake.calls.findChannelSettings).toBe(0);
  });
});

describe('escrituras condicionales a la ubicación actual', () => {
  it('un resultado de geocodificación de una ubicación vieja no se escribe', async () => {
    const user = await createTestUser();
    const address = await newAddress(user.id);
    const stale = {
      street: 'Calle Vieja',
      street_number: address.street_number,
      city: address.city,
      province: address.province,
      postcode: address.postcode
    };

    const result = await addressRepository.saveGeocodeResult(address.id, stale, {
      status: 'located',
      place_id: 'fake:vieja'
    });

    expect(result.place_id).toBe(address.place_id);
    expect(result.geocode_status).toBe('located');
    const stored = await query<{ place_id: string }>(
      'SELECT place_id FROM user_addresses WHERE id = $1',
      [address.id]
    );
    expect(stored.rows[0].place_id).toBe('fake:Av. Vitest 123');
  });

  it('saveRouteDistance con otro place_id destino no escribe y devuelve false', async () => {
    const user = await createTestUser();
    const address = await newAddress(user.id);

    const written = await addressRepository.saveRouteDistance(address.id, 5000, 'dep', 'otro');

    expect(written).toBe(false);
    const stored = await query<{ route_distance_m: number | null }>(
      'SELECT route_distance_m FROM user_addresses WHERE id = $1',
      [address.id]
    );
    expect(stored.rows[0].route_distance_m).toBeNull();
  });

  it('saveRouteDistance con el place_id actual escribe y devuelve true', async () => {
    const user = await createTestUser();
    const address = await newAddress(user.id);

    const written = await addressRepository.saveRouteDistance(
      address.id,
      5000,
      'dep',
      address.place_id as string
    );

    expect(written).toBe(true);
    const stored = await query<{ route_distance_m: number; route_origin_place_id: string }>(
      'SELECT route_distance_m, route_origin_place_id FROM user_addresses WHERE id = $1',
      [address.id]
    );
    expect(stored.rows[0]).toEqual({ route_distance_m: 5000, route_origin_place_id: 'dep' });
  });
});
