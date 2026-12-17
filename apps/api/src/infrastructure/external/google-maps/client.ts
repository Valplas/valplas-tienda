// apps/api/src/infrastructure/external/google-maps/client.ts
//
// Único código que habla con Google (Geocoding + Routes). fetch nativo, timeout 5 s, sin reintentos.
// La clave se lee de env en cada llamada y NUNCA se loguea ni se incluye en mensajes de error.

import { env } from '../../../env.js';
import { logger } from '../../logger/index.js';
import { GoogleMapsUnavailableError, type GoogleMapsUnavailableReason } from './errors.js';
import type { GeoPoint, GeocodeAddressParts, GeocodeResult } from './types.js';

const GEOCODE_URL = 'https://maps.googleapis.com/maps/api/geocode/json';
const ROUTES_URL = 'https://routes.googleapis.com/directions/v2:computeRoutes';
const TIMEOUT_MS = 5000;
const PRECISE_LOCATION_TYPES = new Set(['ROOFTOP', 'RANGE_INTERPOLATED']);

function getKey(): string {
  const key = env.GOOGLE_MAPS_API_KEY;
  if (!key) throw new GoogleMapsUnavailableError('missing_key');
  return key;
}

function fail(reason: GoogleMapsUnavailableReason, detail: string): never {
  logger.error('Google Maps no disponible', { reason, detail });
  throw new GoogleMapsUnavailableError(reason);
}

async function doFetch(
  url: string,
  init: NonNullable<Parameters<typeof fetch>[1]>
): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    const name = e instanceof Error ? e.name : '';
    if (name === 'AbortError' || name === 'TimeoutError') fail('timeout', 'timeout');
    return fail('unknown', `network: ${name || 'error'}`);
  }
  if (!res.ok) {
    return fail(res.status === 429 ? 'quota' : 'http', `HTTP ${res.status}`);
  }
  return res;
}

async function readJson(res: Response): Promise<Record<string, unknown>> {
  try {
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return fail('unknown', 'invalid JSON');
  }
}

async function geocode(address: string): Promise<GeocodeResult> {
  const key = getKey();
  const params = new URLSearchParams({
    address,
    components: 'country:AR',
    region: 'ar',
    language: 'es',
    key
  });
  const res = await doFetch(`${GEOCODE_URL}?${params.toString()}`, { method: 'GET' });
  const body = await readJson(res);
  const status = body.status;

  if (status === 'ZERO_RESULTS') return { status: 'not_found' };
  if (status === 'REQUEST_DENIED') return fail('denied', 'REQUEST_DENIED');
  if (status === 'OVER_QUERY_LIMIT' || status === 'OVER_DAILY_LIMIT') {
    return fail('quota', String(status));
  }
  if (status !== 'OK') return fail('unknown', `status ${String(status)}`);

  const results = body.results as
    | Array<{
        place_id?: string;
        partial_match?: boolean;
        geometry?: { location_type?: string };
      }>
    | undefined;
  const first = results?.[0];
  if (!first) return { status: 'not_found' };
  // Coincidencia parcial: Google resolvió otra calle/localidad; no se puede tomar como la dirección
  if (first.partial_match === true) {
    logger.info('Geocodificación rechazada: coincidencia parcial', {
      locationType: first.geometry?.location_type ?? null
    });
    return { status: 'not_found' };
  }
  if (
    first.place_id &&
    first.geometry?.location_type &&
    PRECISE_LOCATION_TYPES.has(first.geometry.location_type)
  ) {
    return { status: 'located', placeId: first.place_id };
  }
  return { status: 'not_found' };
}

export async function geocodeAddress(parts: GeocodeAddressParts): Promise<GeocodeResult> {
  const province =
    parts.province.trim().toUpperCase() === 'CABA'
      ? 'Ciudad Autónoma de Buenos Aires'
      : parts.province;
  const address = `${parts.street} ${parts.street_number}, ${parts.city}, ${province}, Argentina`;
  return geocode(address);
}

export async function geocodeText(text: string): Promise<GeocodeResult> {
  return geocode(text);
}

type RouteDestination = { placeId: string } | { location: { latLng: GeoPoint } };

async function computeDrivingMeters(
  originPlaceId: string,
  destination: RouteDestination
): Promise<number | null> {
  const key = getKey();
  const res = await doFetch(ROUTES_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': key,
      'X-Goog-FieldMask': 'routes.distanceMeters'
    },
    body: JSON.stringify({
      origin: { placeId: originPlaceId },
      destination,
      travelMode: 'DRIVE',
      routingPreference: 'TRAFFIC_UNAWARE',
      computeAlternativeRoutes: false
    })
  });
  const body = await readJson(res);
  const routes = body.routes as Array<{ distanceMeters?: unknown }> | undefined;
  const meters = routes?.[0]?.distanceMeters;
  if (typeof meters !== 'number' || !Number.isFinite(meters) || meters < 0) return null;
  return meters;
}

/** Metros por ruta en auto; null si Google no encuentra ruta. */
export async function drivingDistanceMeters(
  originPlaceId: string,
  destinationPlaceId: string
): Promise<number | null> {
  return computeDrivingMeters(originPlaceId, { placeId: destinationPlaceId });
}

/** Metros por ruta en auto hasta un punto (ubicación fijada); null si Google no encuentra ruta. */
export async function drivingDistanceMetersToPoint(
  originPlaceId: string,
  point: GeoPoint
): Promise<number | null> {
  return computeDrivingMeters(originPlaceId, {
    location: { latLng: { latitude: point.latitude, longitude: point.longitude } }
  });
}
