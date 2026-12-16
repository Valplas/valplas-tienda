import { describe, it, expect } from 'vitest';
import { query } from '../../infrastructure/database/client.js';
import { GoogleMapsUnavailableError } from '../../infrastructure/external/google-maps/index.js';
import * as addressRepository from '../../modules/addresses/address.repository.js';
import type { UserAddress } from '../../modules/addresses/address.types.js';
import { resolveAddressDistance } from '../../modules/shipping/address-distance.js';
import { googleMapsFake } from '../fakes/google-maps.fake.js';
import { createTestAddress, createTestUser } from '../helpers.js';

const DEPOT = 'fake-depot';

async function pinnedAddress(lat = -34.6037, lng = -58.3816): Promise<UserAddress> {
  const user = await createTestUser();
  const created = await createTestAddress(user.id);
  await query(
    "UPDATE user_addresses SET geocode_status = 'pinned', place_id = NULL, latitude = $2, longitude = $3 WHERE id = $1",
    [created.id, lat, lng]
  );
  return (await addressRepository.findAddressById(created.id)) as UserAddress;
}

async function row(id: string) {
  const r = await query(
    'SELECT route_distance_m, route_origin_place_id, geocode_status, latitude, longitude FROM user_addresses WHERE id = $1',
    [id]
  );
  return r.rows[0];
}

describe('resolveAddressDistance with a pinned address', () => {
  it('routes from the depot to the pin', async () => {
    const address = await pinnedAddress();
    const result = await resolveAddressDistance(address, DEPOT);
    expect(result).toEqual({ ok: true, meters: 1000 });
    expect(googleMapsFake.calls.geocode).toBe(0);
    expect(googleMapsFake.lastRoute?.destination).toBe('-34.6037,-58.3816');
    const saved = await row(address.id);
    expect(saved.route_distance_m).toBe(1000);
    expect(saved.route_origin_place_id).toBe(DEPOT);
  });

  it('uses the cached route for a pinned address', async () => {
    const address = await pinnedAddress();
    await resolveAddressDistance(address, DEPOT);
    const fresh = (await addressRepository.findAddressById(address.id)) as UserAddress;
    const second = await resolveAddressDistance(fresh, DEPOT);
    expect(second).toEqual({ ok: true, meters: 1000 });
    expect(googleMapsFake.calls.route).toBe(1);
  });

  it('pin with more decimals still caches', async () => {
    const created = await pinnedAddress(-34.603722219, -58.381592119);
    const address = (await addressRepository.findAddressById(created.id)) as UserAddress;
    await resolveAddressDistance(address, DEPOT);
    expect((await row(address.id)).route_distance_m).toBe(1000);
  });

  it('no route to the pin is ADDRESS_NOT_FOUND and keeps the pin', async () => {
    const address = await pinnedAddress();
    googleMapsFake.setDistance(null);
    const result = await resolveAddressDistance(address, DEPOT);
    expect(result).toEqual({ ok: false, code: 'ADDRESS_NOT_FOUND' });
    const saved = await row(address.id);
    expect(saved.geocode_status).toBe('pinned');
    expect(saved.latitude).toBeCloseTo(-34.6037, 6);
    expect(saved.longitude).toBeCloseTo(-58.3816, 6);
  });

  it('a pin changed during the quote is not cached', async () => {
    const address = await pinnedAddress();
    await query('UPDATE user_addresses SET latitude = -34.7, longitude = -58.5 WHERE id = $1', [
      address.id
    ]);
    const saved = await addressRepository.saveRoutePointDistance(address.id, 1000, DEPOT, {
      latitude: address.latitude as number,
      longitude: address.longitude as number
    });
    expect(saved).toBe(false);
    expect((await row(address.id)).route_distance_m).toBeNull();
  });

  it('Google down on a pinned address propagates', async () => {
    const address = await pinnedAddress();
    googleMapsFake.setDistance('unavailable');
    await expect(resolveAddressDistance(address, DEPOT)).rejects.toBeInstanceOf(
      GoogleMapsUnavailableError
    );
  });
});
