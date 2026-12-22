// Fake global del repositorio de zonas de envío (registrado en setup.ts): los tests nunca
// escriben las zonas reales (la DB es compartida con staging). El SQL real se prueba en
// shipping-zones.repository.test.ts con transacciones que hacen ROLLBACK.

import {
  ZoneUniqueViolation,
  type LocalityConflict,
  type ZoneWriteInput
} from '../../modules/shipping/shipping-zones.types.js';
import {
  normalizeLocality,
  type PriceZone,
  type ZoneLocality
} from '../../modules/shipping/zone-matching.js';

let zones: PriceZone[] = [];
let nextId = 1;

const clone = (zone: PriceZone): PriceZone => ({
  ...zone,
  localities: zone.localities.map((l) => ({ ...l }))
});

/** Mismo orden que el json_agg del repositorio real (ORDER BY l.name). */
const byName = (list: ZoneLocality[]) => [...list].sort((a, b) => a.name.localeCompare(b.name));

const sorted = (list: PriceZone[]) =>
  [...list].sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));

export const shippingZonesFake = {
  reset(): void {
    zones = [];
    nextId = 1;
    shippingZonesFake.calls.findActiveZones = 0;
    shippingZonesFake.storeInfoTouches = 0;
  },
  /** Carga una zona directamente (las localidades se normalizan acá). */
  addZone(
    zone: Omit<Partial<PriceZone>, 'localities'> & {
      name: string;
      localities: Array<{ name: string; province?: string }>;
    }
  ): PriceZone {
    const created: PriceZone = {
      id: zone.id ?? `00000000-0000-4000-8000-${String(nextId++).padStart(12, '0')}`,
      name: zone.name,
      free_shipping_from: zone.free_shipping_from ?? 0,
      price: zone.price === undefined ? null : zone.price,
      is_active: zone.is_active ?? true,
      sort_order: zone.sort_order ?? 0,
      localities: byName(
        zone.localities.map((l) => ({
          name: l.name,
          normalized_name: normalizeLocality(l.name),
          province: l.province ?? 'Buenos Aires'
        }))
      )
    };
    zones.push(created);
    return clone(created);
  },
  calls: { findActiveZones: 0 },
  storeInfoTouches: 0
};

function assertUnique(input: ZoneWriteInput, excludeId: string | null) {
  if (zones.some((z) => z.id !== excludeId && z.name === input.name)) {
    throw new ZoneUniqueViolation('name');
  }
  const taken = new Set(
    zones
      .filter((z) => z.id !== excludeId)
      .flatMap((z) => z.localities.map((l) => `${l.normalized_name}|${l.province}`))
  );
  if (input.localities.some((l) => taken.has(`${l.normalized_name}|${l.province}`))) {
    throw new ZoneUniqueViolation('locality');
  }
}

export async function findActiveZones(): Promise<PriceZone[]> {
  shippingZonesFake.calls.findActiveZones++;
  return sorted(zones.filter((z) => z.is_active)).map(clone);
}

export async function findAllZones(): Promise<PriceZone[]> {
  return sorted(zones).map(clone);
}

export async function findZoneById(id: string): Promise<PriceZone | null> {
  const zone = zones.find((z) => z.id === id);
  return zone ? clone(zone) : null;
}

export async function findLocalityConflicts(
  localities: ZoneLocality[],
  excludeZoneId: string | null
): Promise<LocalityConflict[]> {
  const keys = new Set(localities.map((l) => `${l.normalized_name}|${l.province}`));
  const withCaba = localities.some((l) => l.province === 'CABA');
  return zones
    .filter((z) => z.id !== excludeZoneId)
    .flatMap((z) =>
      z.localities
        .filter(
          (l) =>
            keys.has(`${l.normalized_name}|${l.province}`) || (withCaba && l.province === 'CABA')
        )
        .map((l) => ({ name: l.name, province: l.province, zone_name: z.name }))
    );
}

export async function createZone(input: ZoneWriteInput): Promise<PriceZone> {
  assertUnique(input, null);
  const zone: PriceZone = {
    id: `00000000-0000-4000-8000-${String(nextId++).padStart(12, '0')}`,
    ...input,
    localities: byName(input.localities)
  };
  zones.push(zone);
  shippingZonesFake.storeInfoTouches++;
  return clone(zone);
}

export async function updateZone(id: string, input: ZoneWriteInput): Promise<PriceZone | null> {
  const index = zones.findIndex((z) => z.id === id);
  if (index < 0) return null;
  assertUnique(input, id);
  zones[index] = { id, ...input, localities: byName(input.localities) };
  shippingZonesFake.storeInfoTouches++;
  return clone(zones[index]);
}

export async function deleteZone(id: string): Promise<boolean> {
  const before = zones.length;
  zones = zones.filter((z) => z.id !== id);
  if (zones.length === before) return false;
  shippingZonesFake.storeInfoTouches++;
  return true;
}
