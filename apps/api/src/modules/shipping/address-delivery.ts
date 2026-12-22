import type { UserAddress } from '../addresses/address.types.js';
import { chargedKm } from './distance-pricing.js';
import * as settingsRepository from './shipping-settings.repository.js';
import type { ShippingChannel } from './shipping-settings.types.js';
import * as zonesRepository from './shipping-zones.repository.js';
import { matchZone } from './zone-matching.js';

/** Campos guardados que alcanzan para decidir entregabilidad (sirve también a direcciones embebidas). */
export interface DeliveryFields {
  city: string;
  province: string;
  geocode_status: UserAddress['geocode_status'];
  route_distance_m: number | null;
  route_origin_place_id: string | null;
  route_computed_at: Date | string | null;
  /** Respaldo de Google para la zona (las direcciones embebidas pueden no traerlos). */
  geo_locality?: string | null;
  geo_partido?: string | null;
  geo_province?: string | null;
}

/** Vigencia de la distancia cacheada en la dirección. */
export const ROUTE_CACHE_TTL_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

type Annotated<T> = T & {
  is_deliverable: boolean;
  distance_km: number | null;
  zone_name: string | null;
};

/**
 * Marca cada dirección con `is_deliverable`, `distance_km` y `zone_name` usando solo datos
 * guardados (nunca llama a Google). Una lectura de configuración (y de depósito o zonas) por llamada.
 * Por zona: entregable = hay zona para la dirección. Por km: no está fuera de rango.
 */
export async function annotateDelivery<T extends DeliveryFields>(
  addresses: T[],
  channel: ShippingChannel
): Promise<Array<Annotated<T>>> {
  if (addresses.length === 0) return [];
  const settings = await settingsRepository.findChannelSettings(channel);

  if (settings.pricing_mode === 'per_zone') {
    const zones = await zonesRepository.findActiveZones();
    return addresses.map((address) => {
      const match = matchZone(address, zones);
      return {
        ...address,
        is_deliverable: match !== null,
        distance_km: null,
        zone_name: match?.zone.name ?? null
      };
    });
  }

  const depot = await settingsRepository.findDepot();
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
      distance_km: distanceKm,
      zone_name: null
    };
  });
}
