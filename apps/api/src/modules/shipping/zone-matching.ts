// Reconocimiento de la zona de envío de una dirección y precio por zona. Módulo puro: sin DB ni
// red. El texto de la dirección (city/province) manda; lo que devolvió Google (localidad,
// partido, provincia) es el respaldo cuando el texto no matchea.

import { ARGENTINA_PROVINCES } from '../addresses/address.validators.js';

export const CABA = 'CABA';

export interface ZoneLocality {
  name: string;
  normalized_name: string;
  province: string;
}

export interface PriceZone {
  id: string;
  name: string;
  free_shipping_from: number;
  /** null = sin dato: por debajo de la compra mínima no se puede cotizar. */
  price: number | null;
  is_active: boolean;
  sort_order: number;
  localities: ZoneLocality[];
}

/** Lo que hace falta de una dirección para reconocer la zona (los campos geo_* son opcionales). */
export interface ZoneAddress {
  city: string;
  province: string;
  geo_locality?: string | null;
  geo_partido?: string | null;
  geo_province?: string | null;
}

/** Por qué matcheó: provincia CABA, texto de la dirección, localidad o partido de Google. */
export type ZoneMatchSource = 'province' | 'city' | 'geo_locality' | 'geo_partido';

export interface ZoneMatch {
  zone: PriceZone;
  locality: ZoneLocality;
  source: ZoneMatchSource;
}

const ABBREVIATIONS: Record<string, string> = {
  gral: 'general',
  grl: 'general',
  pte: 'presidente',
  pdte: 'presidente',
  sta: 'santa',
  sto: 'santo',
  cnel: 'coronel',
  tte: 'teniente',
  ing: 'ingeniero',
  dr: 'doctor'
};

const LEADING_ARTICLES = new Set(['el', 'la', 'los', 'las']);

/**
 * Clave de comparación de una localidad: sin tildes ni mayúsculas, puntuación como espacio,
 * abreviaturas expandidas ("Gral." = "General") y sin artículo inicial ("El Palomar" = "Palomar").
 */
export function normalizeLocality(value: string): string {
  const words = value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .map((word) => ABBREVIATIONS[word] ?? word);
  if (words.length > 1 && LEADING_ARTICLES.has(words[0])) words.shift();
  return words.join(' ').slice(0, 100);
}

/** Google nombra los partidos "Partido de Moreno" o "Moreno Partido". */
function normalizePartido(value: string): string {
  return normalizeLocality(
    value.replace(/^\s*partido\s+de\s+/i, '').replace(/\s+partido\s*$/i, '')
  );
}

const PROVINCE_BY_KEY = new Map<string, string>(
  ARGENTINA_PROVINCES.map((province) => [normalizeLocality(province), province])
);
const CABA_KEYS = new Set(['ciudad autonoma de buenos aires', 'capital federal', 'caba']);

/** Provincia de Google (administrative_area_level_1) → valor de user_addresses.province, o null. */
export function toAddressProvince(value: string | null | undefined): string | null {
  if (!value) return null;
  const key = normalizeLocality(value.replace(/^\s*provincia\s+de\s+/i, ''));
  if (CABA_KEYS.has(key)) return CABA;
  return PROVINCE_BY_KEY.get(key) ?? null;
}

const keyOf = (normalizedName: string, province: string) => `${normalizedName}|${province}`;

/**
 * Zona de la dirección. Orden: 1) provincia CABA (cualquier barrio), 2) texto de city,
 * 3) localidad de Google (o CABA según Google), 4) partido de Google. Solo zonas activas.
 */
export function matchZone(address: ZoneAddress, zones: PriceZone[]): ZoneMatch | null {
  const active = [...zones]
    .filter((zone) => zone.is_active)
    .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));

  const byKey = new Map<string, { zone: PriceZone; locality: ZoneLocality }>();
  let caba: { zone: PriceZone; locality: ZoneLocality } | null = null;
  for (const zone of active) {
    for (const locality of zone.localities) {
      const key = keyOf(locality.normalized_name, locality.province);
      if (!byKey.has(key)) byKey.set(key, { zone, locality });
      if (!caba && locality.province === CABA) caba = { zone, locality };
    }
  }

  const found = (
    hit: { zone: PriceZone; locality: ZoneLocality } | null | undefined,
    source: ZoneMatchSource
  ): ZoneMatch | null => (hit ? { ...hit, source } : null);

  // 1-2) Texto de la dirección
  if (address.province === CABA && caba) return found(caba, 'province');
  const byCity = found(byKey.get(keyOf(normalizeLocality(address.city), address.province)), 'city');
  if (byCity) return byCity;

  // 3-4) Respaldo: lo que devolvió Google (con su provincia si la reconoce)
  const geoProvince = toAddressProvince(address.geo_province) ?? address.province;
  if (address.geo_locality || address.geo_partido || address.geo_province) {
    if (geoProvince === CABA && caba) return found(caba, 'geo_locality');
  }
  if (address.geo_locality) {
    const hit = byKey.get(keyOf(normalizeLocality(address.geo_locality), geoProvince));
    if (hit) return found(hit, 'geo_locality');
  }
  if (address.geo_partido) {
    const hit = byKey.get(keyOf(normalizePartido(address.geo_partido), geoProvince));
    if (hit) return found(hit, 'geo_partido');
  }
  return null;
}

export type ZonePriceResult =
  | { ok: true; price: number; free_shipping_from: number }
  | { ok: false; code: 'SHIPPING_NOT_CONFIGURED' };

/** Gratis desde la compra mínima; si no llega, el costo de la zona (sin costo cargado no se cotiza). */
export function priceZone(zone: PriceZone, subtotal: number): ZonePriceResult {
  if (subtotal >= zone.free_shipping_from) {
    return { ok: true, price: 0, free_shipping_from: zone.free_shipping_from };
  }
  if (zone.price === null) return { ok: false, code: 'SHIPPING_NOT_CONFIGURED' };
  return { ok: true, price: zone.price, free_shipping_from: zone.free_shipping_from };
}
