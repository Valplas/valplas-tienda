// Regla de precio del envío por distancia. Módulo puro: sin DB ni red.
// Se trabaja en décimas de km (enteros) para evitar errores de punto flotante.

export interface FreeShippingBand {
  max_km: number;
  min_amount: number;
}

export interface DistancePricingSettings {
  price_per_km: number;
  max_distance_km: number;
  free_shipping_bands: FreeShippingBand[];
}

export type DistancePriceResult =
  | { ok: true; distance_km: number; free_shipping_from: number | null; price: number }
  | { ok: false; code: 'OUT_OF_RANGE'; distance_km: number };

const kmFormatter = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 1 });

function tenthsOfKm(meters: number): number {
  return Math.ceil(meters / 100);
}

/** Kilómetros cobrados: metros redondeados hacia arriba a décimas de km. */
export function chargedKm(meters: number): number {
  return tenthsOfKm(meters) / 10;
}

export function priceByDistance(
  settings: DistancePricingSettings,
  meters: number,
  subtotal: number
): DistancePriceResult {
  const tenths = tenthsOfKm(meters);
  const distanceKm = tenths / 10;

  if (distanceKm > settings.max_distance_km) {
    return { ok: false, code: 'OUT_OF_RANGE', distance_km: distanceKm };
  }

  const band = [...settings.free_shipping_bands]
    .sort((a, b) => a.max_km - b.max_km)
    .find((b) => distanceKm <= b.max_km);
  const freeShippingFrom = band?.min_amount ?? null;
  const isFree = freeShippingFrom !== null && subtotal >= freeShippingFrom;

  return {
    ok: true,
    distance_km: distanceKm,
    free_shipping_from: freeShippingFrom,
    price: isFree ? 0 : Math.round((tenths * settings.price_per_km) / 10)
  };
}

/** es-AR, hasta un decimal: 18.1 -> "18,1"; 300 -> "300". */
export function formatKm(km: number): string {
  return kmFormatter.format(km);
}
