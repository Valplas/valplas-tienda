// Cliente de Google Maps: importa client.js directo (index.js está mockeado globalmente en setup.ts).

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const mockEnv = vi.hoisted(() => ({}) as Record<string, string>);
vi.mock('../../env.js', () => ({ env: mockEnv }));

import {
  drivingDistanceMeters,
  drivingDistanceMetersToPoint,
  geocodeAddress,
  geocodePlaceComponents,
  geocodeText,
  reverseGeocode
} from '../../infrastructure/external/google-maps/client.js';
import { logger } from '../../infrastructure/logger/index.js';
import { GoogleMapsUnavailableError } from '../../infrastructure/external/google-maps/errors.js';

const parts = {
  street: 'Av San Martín',
  street_number: '500',
  city: 'General Rodríguez',
  province: 'Buenos Aires',
  postcode: '1748'
};

const fetchMock = vi.fn();

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

function geo(status: string, locationType?: string, partialMatch?: boolean) {
  return jsonResponse({
    status,
    results: locationType
      ? [
          {
            place_id: 'pid-1',
            geometry: { location_type: locationType },
            ...(partialMatch === undefined ? {} : { partial_match: partialMatch })
          }
        ]
      : []
  });
}

async function reasonOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(GoogleMapsUnavailableError);
    return (e as GoogleMapsUnavailableError).reason;
  }
  throw new Error('no lanzó');
}

beforeEach(() => {
  mockEnv.GOOGLE_MAPS_API_KEY = 'test-key';
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('geocodeAddress', () => {
  it('arma la consulta y los params', async () => {
    fetchMock.mockResolvedValue(geo('OK', 'ROOFTOP'));
    await geocodeAddress(parts);
    const url = new URL(fetchMock.mock.calls[0][0] as string);
    expect(url.origin + url.pathname).toBe('https://maps.googleapis.com/maps/api/geocode/json');
    expect(url.searchParams.get('address')).toBe(
      'Av San Martín 500, General Rodríguez, Buenos Aires, Argentina'
    );
    expect(url.searchParams.get('address')).not.toContain(parts.postcode);
    expect(url.searchParams.get('components')).toBe('country:AR');
    expect(url.searchParams.get('region')).toBe('ar');
    expect(url.searchParams.get('language')).toBe('es');
    expect(url.searchParams.get('key')).toBe('test-key');
  });

  it('CABA viaja como Ciudad Autónoma de Buenos Aires', async () => {
    fetchMock.mockResolvedValue(geo('OK', 'ROOFTOP'));
    await geocodeAddress({ ...parts, province: 'CABA' });
    const url = new URL(fetchMock.mock.calls[0][0] as string);
    expect(url.searchParams.get('address')).toContain('Ciudad Autónoma de Buenos Aires');
  });

  it.each(['ROOFTOP', 'RANGE_INTERPOLATED'])('%s → located', async (t) => {
    fetchMock.mockResolvedValue(geo('OK', t));
    expect(await geocodeAddress(parts)).toEqual({
      status: 'located',
      placeId: 'pid-1',
      components: { locality: null, partido: null, province: null }
    });
  });

  it('ROOFTOP con partial_match true → not_found y lo registra sin la dirección ni la clave', async () => {
    const info = vi.spyOn(logger, 'info');
    fetchMock.mockResolvedValue(geo('OK', 'ROOFTOP', true));
    expect(await geocodeAddress(parts)).toEqual({ status: 'not_found' });
    const logged = JSON.stringify(info.mock.calls);
    expect(logged).toContain('ROOFTOP');
    expect(logged).not.toContain('test-key');
    expect(logged).not.toContain('San Martín');
    info.mockRestore();
  });

  it('ROOFTOP con partial_match false → located', async () => {
    fetchMock.mockResolvedValue(geo('OK', 'ROOFTOP', false));
    expect(await geocodeAddress(parts)).toEqual({
      status: 'located',
      placeId: 'pid-1',
      components: { locality: null, partido: null, province: null }
    });
  });

  it.each(['GEOMETRIC_CENTER', 'APPROXIMATE'])('%s → not_found', async (t) => {
    fetchMock.mockResolvedValue(geo('OK', t));
    expect(await geocodeAddress(parts)).toEqual({ status: 'not_found' });
  });

  it('ZERO_RESULTS → not_found', async () => {
    fetchMock.mockResolvedValue(geo('ZERO_RESULTS'));
    expect(await geocodeAddress(parts)).toEqual({ status: 'not_found' });
  });

  it.each([
    ['REQUEST_DENIED', 'denied'],
    ['OVER_QUERY_LIMIT', 'quota'],
    ['OVER_DAILY_LIMIT', 'quota'],
    ['UNKNOWN_ERROR', 'unknown'],
    ['INVALID_REQUEST', 'unknown']
  ])('status %s → %s', async (status, reason) => {
    fetchMock.mockResolvedValue(geo(status));
    expect(await reasonOf(geocodeAddress(parts))).toBe(reason);
  });

  it('HTTP 500 → http', async () => {
    fetchMock.mockResolvedValue(jsonResponse({}, 500));
    expect(await reasonOf(geocodeAddress(parts))).toBe('http');
  });

  it('AbortError / TimeoutError → timeout', async () => {
    fetchMock.mockRejectedValueOnce(new DOMException('aborted', 'AbortError'));
    expect(await reasonOf(geocodeAddress(parts))).toBe('timeout');
    fetchMock.mockRejectedValueOnce(new DOMException('slow', 'TimeoutError'));
    expect(await reasonOf(geocodeAddress(parts))).toBe('timeout');
  });

  it('error de red → unknown', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    expect(await reasonOf(geocodeAddress(parts))).toBe('unknown');
  });

  it('clave vacía → missing_key sin llamar a fetch', async () => {
    mockEnv.GOOGLE_MAPS_API_KEY = '';
    expect(await reasonOf(geocodeAddress(parts))).toBe('missing_key');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('ni el error ni el log incluyen la clave', async () => {
    const spies = [vi.spyOn(logger, 'error'), vi.spyOn(logger, 'warn'), vi.spyOn(logger, 'info')];
    fetchMock.mockResolvedValue(geo('REQUEST_DENIED'));
    await expect(geocodeAddress(parts)).rejects.toBeInstanceOf(GoogleMapsUnavailableError);
    await expect(geocodeAddress(parts)).rejects.toSatisfy(
      (e: Error) => !String(e.message).includes('test-key')
    );
    const logged = spies.flatMap((sp) => sp.mock.calls);
    expect(logged.length).toBeGreaterThan(0);
    expect(JSON.stringify(logged)).not.toContain('test-key');
    spies.forEach((sp) => sp.mockRestore());
  });

  it('aplica timeout de 5 s y pasa la señal a fetch (geocode y routes)', async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');
    fetchMock.mockResolvedValueOnce(geo('OK', 'ROOFTOP'));
    await geocodeAddress(parts);
    fetchMock.mockResolvedValueOnce(jsonResponse({ routes: [{ distanceMeters: 1 }] }));
    await drivingDistanceMeters('o', 'd');
    expect(timeoutSpy).toHaveBeenCalledTimes(2);
    expect(timeoutSpy).toHaveBeenNthCalledWith(1, 5000);
    expect(timeoutSpy).toHaveBeenNthCalledWith(2, 5000);
    for (const [i, call] of fetchMock.mock.calls.entries()) {
      expect(call[1].signal).toBe(timeoutSpy.mock.results[i].value);
    }
    timeoutSpy.mockRestore();
  });
});

describe('geocodeText', () => {
  it('envía el texto tal cual', async () => {
    fetchMock.mockResolvedValue(geo('OK', 'ROOFTOP'));
    await geocodeText('Depósito 123');
    const url = new URL(fetchMock.mock.calls[0][0] as string);
    expect(url.searchParams.get('address')).toBe('Depósito 123');
  });
});

describe('drivingDistanceMeters', () => {
  it('envía body y headers exactos y devuelve metros', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ routes: [{ distanceMeters: 18040 }] }));
    expect(await drivingDistanceMeters('o', 'd')).toBe(18040);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://routes.googleapis.com/directions/v2:computeRoutes');
    expect(init.method).toBe('POST');
    expect(init.headers['X-Goog-Api-Key']).toBe('test-key');
    expect(init.headers['X-Goog-FieldMask']).toBe('routes.distanceMeters');
    expect(JSON.parse(init.body)).toEqual({
      origin: { placeId: 'o' },
      destination: { placeId: 'd' },
      travelMode: 'DRIVE',
      routingPreference: 'TRAFFIC_UNAWARE',
      computeAlternativeRoutes: false
    });
  });

  it.each([
    [{}],
    [{ routes: [] }],
    [{ routes: [{}] }],
    [{ routes: [{ distanceMeters: 'x' }] }],
    [{ routes: [{ distanceMeters: -5 }] }]
  ])('sin ruta válida (%j) → null', async (body) => {
    fetchMock.mockResolvedValue(jsonResponse(body));
    expect(await drivingDistanceMeters('o', 'd')).toBeNull();
  });

  it('distancia 0 es válida', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ routes: [{ distanceMeters: 0 }] }));
    expect(await drivingDistanceMeters('o', 'd')).toBe(0);
  });

  it('HTTP 403 → http, 429 → quota', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: {} }, 403));
    expect(await reasonOf(drivingDistanceMeters('o', 'd'))).toBe('http');
    fetchMock.mockResolvedValueOnce(jsonResponse({}, 429));
    expect(await reasonOf(drivingDistanceMeters('o', 'd'))).toBe('quota');
  });

  it('clave vacía → missing_key', async () => {
    mockEnv.GOOGLE_MAPS_API_KEY = '';
    expect(await reasonOf(drivingDistanceMeters('o', 'd'))).toBe('missing_key');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('drivingDistanceMetersToPoint', () => {
  it('sends the point as location.latLng', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ routes: [{ distanceMeters: 5000 }] }));
    const meters = await drivingDistanceMetersToPoint('depot', {
      latitude: -34.6037,
      longitude: -58.3816
    });
    expect(meters).toBe(5000);
    const [, init] = fetchMock.mock.calls[0];
    const body = JSON.parse(init.body);
    expect(body.destination).toEqual({
      location: { latLng: { latitude: -34.6037, longitude: -58.3816 } }
    });
    expect(body.origin).toEqual({ placeId: 'depot' });
    expect(init.body).not.toContain('test-key');
  });

  it('returns null without routes', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ routes: [] }));
    expect(
      await drivingDistanceMetersToPoint('depot', { latitude: -34.6, longitude: -58.3 })
    ).toBeNull();
  });
});

const COMPONENTS = [
  { long_name: '500', types: ['street_number'] },
  { long_name: 'Paso del Rey', types: ['locality', 'political'] },
  { long_name: 'Moreno Partido', types: ['administrative_area_level_2', 'political'] },
  { long_name: 'Provincia de Buenos Aires', types: ['administrative_area_level_1', 'political'] },
  { long_name: 'Argentina', types: ['country', 'political'] }
];

function geoWithComponents(extra: Record<string, unknown> = {}) {
  return jsonResponse({
    status: 'OK',
    results: [
      {
        place_id: 'pid-1',
        geometry: { location_type: 'ROOFTOP' },
        address_components: COMPONENTS,
        ...extra
      }
    ]
  });
}

const EXPECTED_COMPONENTS = {
  locality: 'Paso del Rey',
  partido: 'Moreno Partido',
  province: 'Provincia de Buenos Aires'
};

describe('componentes de la dirección (respaldo de zonas)', () => {
  it('geocodeAddress devuelve localidad, partido y provincia cuando ubica', async () => {
    fetchMock.mockResolvedValue(geoWithComponents());
    expect(await geocodeAddress(parts)).toEqual({
      status: 'located',
      placeId: 'pid-1',
      components: EXPECTED_COMPONENTS
    });
  });

  it('una coincidencia parcial no devuelve componentes', async () => {
    fetchMock.mockResolvedValue(geoWithComponents({ partial_match: true }));
    expect(await geocodeAddress(parts)).toEqual({ status: 'not_found' });
  });

  it('sin locality usa sublocality', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        status: 'OK',
        results: [
          {
            place_id: 'pid-1',
            geometry: { location_type: 'ROOFTOP' },
            address_components: [
              { long_name: 'Palermo', types: ['sublocality_level_1', 'sublocality', 'political'] },
              {
                long_name: 'Ciudad Autónoma de Buenos Aires',
                types: ['administrative_area_level_1', 'political']
              }
            ]
          }
        ]
      })
    );
    const result = await geocodeAddress(parts);
    expect(result.status === 'located' && result.components).toEqual({
      locality: 'Palermo',
      partido: null,
      province: 'Ciudad Autónoma de Buenos Aires'
    });
  });

  it('reverseGeocode consulta por latlng y devuelve los componentes', async () => {
    fetchMock.mockResolvedValue(geoWithComponents());
    expect(await reverseGeocode({ latitude: -34.6, longitude: -58.8 })).toEqual(
      EXPECTED_COMPONENTS
    );
    const url = new URL(fetchMock.mock.calls[0][0] as string);
    expect(url.searchParams.get('latlng')).toBe('-34.6,-58.8');
    expect(url.searchParams.get('language')).toBe('es');
    expect(url.searchParams.get('key')).toBe('test-key');
    expect(url.searchParams.get('address')).toBeNull();
  });

  it('geocodePlaceComponents consulta por place_id', async () => {
    fetchMock.mockResolvedValue(geoWithComponents());
    expect(await geocodePlaceComponents('pid-1')).toEqual(EXPECTED_COMPONENTS);
    const url = new URL(fetchMock.mock.calls[0][0] as string);
    expect(url.searchParams.get('place_id')).toBe('pid-1');
  });

  it('ZERO_RESULTS → null; errores de Google se propagan', async () => {
    fetchMock.mockResolvedValue(geo('ZERO_RESULTS'));
    expect(await reverseGeocode({ latitude: -34.6, longitude: -58.8 })).toBeNull();
    fetchMock.mockResolvedValue(jsonResponse({}, 500));
    expect(await reasonOf(geocodePlaceComponents('pid-1'))).toBe('http');
  });
});
