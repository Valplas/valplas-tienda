import type { UserAddress } from '../addresses/address.types.js';
import { chargedKm } from './distance-pricing.js';
import * as settingsRepository from './shipping-settings.repository.js';
import type { ShippingChannel } from './shipping-settings.types.js';

/** Campos guardados que alcanzan para decidir entregabilidad (sirve también a direcciones embebidas). */
export interface DeliveryFields {
  geocode_status: UserAddress['geocode_status'];
  route_distance_m: number | null;
  route_origin_place_id: string | null;
  route_computed_at: Date | string | null;
}

/** Vigencia de la distancia cacheada en la dirección. */
export const ROUTE_CACHE_TTL_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Marca cada dirección con `is_deliverable` y `distance_km` usando solo datos guardados (nunca
 * llama a Google). Una lectura de configuración y de depósito por llamada.
 */
export async function annotateDelivery<T extends DeliveryFields>(
  addresses: T[],
  channel: ShippingChannel
): Promise<Array<T & { is_deliverable: boolean; distance_km: number | null }>> {
  if (addresses.length === 0) return [];
  const [settings, depot] = await Promise.all([
    settingsRepository.findChannelSettings(channel),
    settingsRepository.findDepot()
  ]);
  const now = Date.now();

  return addresses.map((address) => {
    const cacheValid =
      address.route_distance_m !== null &&
      address.route_computed_at !== null &&
      now - new Date(address.route_computed_at).getTime() < ROUTE_CACHE_TTL_DAYS * DAY_MS &&
      depot.place_id !== null &&
      address.route_origin_place_id === depot.place_id;

    const distanceKm = cacheValid ? chargedKm(address.route_distance_m as number) : null;
    const outOfRange =
      distanceKm !== null &&
      settings.max_distance_km !== null &&
      distanceKm > settings.max_distance_km;

    return {
      ...address,
      is_deliverable: address.geocode_status !== 'not_found' && !outOfRange,
      distance_km: distanceKm
    };
  });
}
