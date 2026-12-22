// Fake global de Google Maps (registrado en setup.ts): ningún test llama a Google real.
// Mismo shape de exports que infrastructure/external/google-maps/index.ts.

import { GoogleMapsUnavailableError } from '../../infrastructure/external/google-maps/errors.js';
import type {
  GeoComponents,
  GeoPoint,
  GeocodeAddressParts,
  GeocodeResult
} from '../../infrastructure/external/google-maps/types.js';

export { GoogleMapsUnavailableError };
export type { GeoComponents, GeoPoint, GeocodeAddressParts, GeocodeResult };

const DEFAULT_DISTANCE_METERS = 1000;

const EMPTY_COMPONENTS: GeoComponents = { locality: null, partido: null, province: null };

let geocodeOverride: GeocodeResult | 'unavailable' | null = null;
let distance: number | null | 'unavailable' = DEFAULT_DISTANCE_METERS;
// Componentes que devuelven geocode (si ubica), reverseGeocode y geocodePlaceComponents
let components: GeoComponents | null | 'unavailable' = EMPTY_COMPONENTS;

export const googleMapsFake = {
  reset(): void {
    geocodeOverride = null;
    distance = DEFAULT_DISTANCE_METERS;
    components = EMPTY_COMPONENTS;
    googleMapsFake.calls.geocode = 0;
    googleMapsFake.calls.route = 0;
    googleMapsFake.calls.components = 0;
    googleMapsFake.lastRoute = null;
  },
  setGeocode(result: GeocodeResult | 'unavailable'): void {
    geocodeOverride = result;
  },
  setDistance(meters: number | null | 'unavailable'): void {
    distance = meters;
  },
  /** Localidad/partido/provincia que "devuelve Google" (null = sin resultados). */
  setComponents(next: Partial<GeoComponents> | null | 'unavailable'): void {
    components = next === null || next === 'unavailable' ? next : { ...EMPTY_COMPONENTS, ...next };
  },
  calls: { geocode: 0, route: 0, components: 0 },
  lastRoute: null as { origin: string; destination: string } | null
};

function resolveGeocode(defaultPlaceId: string): GeocodeResult {
  googleMapsFake.calls.geocode++;
  if (geocodeOverride === 'unavailable') throw new GoogleMapsUnavailableError('unknown');
  if (geocodeOverride) return geocodeOverride;
  const located =
    typeof components === 'object' && components !== null ? components : EMPTY_COMPONENTS;
  return { status: 'located', placeId: defaultPlaceId, components: { ...located } };
}

function resolveComponents(): GeoComponents | null {
  googleMapsFake.calls.components++;
  if (components === 'unavailable') throw new GoogleMapsUnavailableError('unknown');
  return components ? { ...components } : null;
}

export async function reverseGeocode(_point: GeoPoint): Promise<GeoComponents | null> {
  return resolveComponents();
}

export async function geocodePlaceComponents(_placeId: string): Promise<GeoComponents | null> {
  return resolveComponents();
}

export async function geocodeAddress(parts: GeocodeAddressParts): Promise<GeocodeResult> {
  return resolveGeocode(`fake:${parts.street} ${parts.street_number}`);
}

export async function geocodeText(text: string): Promise<GeocodeResult> {
  return resolveGeocode(`fake:${text}`);
}

export async function drivingDistanceMeters(
  originPlaceId: string,
  destinationPlaceId: string
): Promise<number | null> {
  googleMapsFake.calls.route++;
  googleMapsFake.lastRoute = { origin: originPlaceId, destination: destinationPlaceId };
  if (distance === 'unavailable') throw new GoogleMapsUnavailableError('unknown');
  return distance;
}

export async function drivingDistanceMetersToPoint(
  originPlaceId: string,
  point: GeoPoint
): Promise<number | null> {
  googleMapsFake.calls.route++;
  googleMapsFake.lastRoute = {
    origin: originPlaceId,
    destination: `${point.latitude},${point.longitude}`
  };
  if (distance === 'unavailable') throw new GoogleMapsUnavailableError('unknown');
  return distance;
}
