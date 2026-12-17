// apps/api/src/infrastructure/external/google-maps/smoke.ts
//
// Smoke test contra Google Maps REAL (Geocoding + Routes). No es parte del test suite.
//
//   node --import tsx src/infrastructure/external/google-maps/smoke.ts "<origen>" "<destino>"
//
// (En Windows no usar `bunx tsx`: parte los argumentos entre comillas en cada espacio.)
//
// Nunca imprime la clave ni los place_id. Sale con código 1 ante el primer paso fallido.

import { chargedKm, formatKm } from '../../../modules/shipping/distance-pricing.js';
import { GoogleMapsUnavailableError } from './errors.js';
import { drivingDistanceMeters, geocodeText } from './client.js';

async function locate(label: string, text: string): Promise<string> {
  const r = await geocodeText(text);
  console.log(`${label}: geocode ${r.status}, place_id: ${r.status === 'located' ? 'yes' : 'no'}`);
  if (r.status !== 'located') throw new Error(`${label}: dirección no encontrada`);
  return r.placeId;
}

async function main(): Promise<void> {
  const [origin, destination] = process.argv.slice(2);
  if (!origin || !destination) throw new Error('Uso: smoke.ts "<origen>" "<destino>"');

  const originId = await locate('origen', origin);
  const destinationId = await locate('destino', destination);

  const meters = await drivingDistanceMeters(originId, destinationId);
  if (meters === null) throw new Error('Google no encontró ruta entre ambos puntos');
  const km = chargedKm(meters);
  console.log(`distancia: ${meters} m, chargedKm: ${km}, formatKm: ${formatKm(km)}`);
  console.log('Smoke OK');
}

main().catch((e) => {
  const msg =
    e instanceof GoogleMapsUnavailableError
      ? `Google Maps no disponible (${e.reason})`
      : e instanceof Error
        ? e.message
        : String(e);
  console.error(`❌ ${msg}`);
  process.exit(1);
});
