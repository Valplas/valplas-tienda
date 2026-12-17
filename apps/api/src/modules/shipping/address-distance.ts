import {
  drivingDistanceMeters,
  drivingDistanceMetersToPoint,
  geocodeText,
  GoogleMapsUnavailableError
} from '../../infrastructure/external/google-maps/index.js';
import type { GeoPoint } from '../../infrastructure/external/google-maps/index.js';
import { geocodeAndStore } from '../addresses/address.domain.js';
import * as addressRepository from '../addresses/address.repository.js';
import type { UserAddress } from '../addresses/address.types.js';
import { ROUTE_CACHE_TTL_DAYS } from './address-delivery.js';
import * as settingsRepository from './shipping-settings.repository.js';

export { ROUTE_CACHE_TTL_DAYS };

const DAY_MS = 24 * 60 * 60 * 1000;

/** La dirección cambió mientras se cotizaba: el resultado ya no corresponde a lo que leyó el llamador. */
export class AddressChangedError extends Error {
  constructor() {
    super('La dirección cambió durante la cotización');
    this.name = 'AddressChangedError';
  }
}

function sameLocation(a: UserAddress, b: UserAddress): boolean {
  return (
    a.street === b.street &&
    a.street_number === b.street_number &&
    a.city === b.city &&
    a.province === b.province &&
    a.postcode === b.postcode
  );
}

export type AddressDistanceResult =
  | { ok: true; meters: number }
  | { ok: false; code: 'ADDRESS_NOT_FOUND' };

/** place_id del depósito; lo geocodifica y lo guarda si falta. null si no se puede ubicar. */
export async function resolveDepotPlaceId(): Promise<string | null> {
  const depot = await settingsRepository.findDepot();
  if (depot.place_id) return depot.place_id;
  if (!depot.address) return null;

  const result = await geocodeText(depot.address);
  if (result.status !== 'located') return null;
  await settingsRepository.saveDepotPlaceId(result.placeId);
  return result.placeId;
}

/** Punto fijado de la dirección; null salvo que esté fijada y tenga ambas coordenadas. */
export function pinnedPoint(
  address: Pick<UserAddress, 'geocode_status' | 'latitude' | 'longitude'>
): GeoPoint | null {
  if (address.geocode_status !== 'pinned') return null;
  if (address.latitude === null || address.longitude === null) return null;
  return { latitude: address.latitude, longitude: address.longitude };
}

function hasValidCache(address: UserAddress, depotPlaceId: string): boolean {
  return (
    address.route_distance_m !== null &&
    address.route_computed_at !== null &&
    address.route_origin_place_id === depotPlaceId &&
    Date.now() - new Date(address.route_computed_at).getTime() < ROUTE_CACHE_TTL_DAYS * DAY_MS
  );
}

/** Geocodifica; si Google estaba caído la dirección sigue pendiente y se propaga el error. */
async function locate(
  address: UserAddress
): Promise<{ address: UserAddress; placeId: string } | null> {
  const located = await geocodeAndStore(address);
  // El guardado condicional devuelve la fila vigente si la dirección se editó en el medio
  if (!located || !sameLocation(located, address) || located.geocode_status === 'pinned') {
    throw new AddressChangedError();
  }
  if (located.geocode_status === 'not_found') return null;
  if (located.geocode_status !== 'located' || !located.place_id) {
    throw new GoogleMapsUnavailableError('unknown', 'La geocodificación quedó pendiente');
  }
  return { address: located, placeId: located.place_id };
}

/**
 * Distancia en metros manejando del depósito a la dirección. Usa la caché de la dirección si es
 * válida; si no, consulta a Google. GoogleMapsUnavailableError se propaga.
 */
export async function resolveAddressDistance(
  address: UserAddress,
  depotPlaceId: string
): Promise<AddressDistanceResult> {
  const notFound = { ok: false, code: 'ADDRESS_NOT_FOUND' } as const;
  if (address.geocode_status === 'not_found') return notFound;

  const point = pinnedPoint(address);
  if (point) {
    if (hasValidCache(address, depotPlaceId)) {
      return { ok: true, meters: address.route_distance_m as number };
    }
    const pinMeters = await drivingDistanceMetersToPoint(depotPlaceId, point);
    if (pinMeters === null) return notFound;
    await addressRepository.saveRoutePointDistance(address.id, pinMeters, depotPlaceId, point);
    return { ok: true, meters: pinMeters };
  }

  let current = address;
  if (current.geocode_status === 'pending' || !current.place_id) {
    const located = await locate(current);
    if (!located) return notFound;
    current = located.address;
  }

  if (hasValidCache(current, depotPlaceId)) {
    return { ok: true, meters: current.route_distance_m as number };
  }

  let placeId = current.place_id as string;
  let meters = await drivingDistanceMeters(depotPlaceId, placeId);

  if (meters === null) {
    const relocated = await locate(current);
    if (relocated) {
      placeId = relocated.placeId;
      meters = await drivingDistanceMeters(depotPlaceId, placeId);
    }
  }

  if (meters === null) {
    await addressRepository.saveGeocodeResult(
      current.id,
      {
        street: current.street,
        street_number: current.street_number,
        city: current.city,
        province: current.province,
        postcode: current.postcode
      },
      { status: 'not_found', place_id: null }
    );
    return notFound;
  }

  await addressRepository.saveRouteDistance(current.id, meters, depotPlaceId, placeId);
  return { ok: true, meters };
}
