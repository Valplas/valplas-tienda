// Zonas de envío por localidad (canal bot). Toda escritura sube store_settings.updated_at en la
// misma transacción: las zonas forman parte de lo que el bot cuenta en /store/info.

import type { PoolClient, QueryResultRow } from 'pg';
import { query, transaction } from '../../infrastructure/database/client.js';
import type { PriceZone, ZoneLocality } from './zone-matching.js';
import {
  ZoneUniqueViolation,
  type LocalityConflict,
  type ZoneWriteInput
} from './shipping-zones.types.js';

interface ZoneRow extends QueryResultRow {
  id: string;
  name: string;
  free_shipping_from: string;
  price: string | null;
  is_active: boolean;
  sort_order: number;
  localities: ZoneLocality[];
}

const SELECT_ZONES = `
  SELECT z.id, z.name, z.free_shipping_from, z.price, z.is_active, z.sort_order,
         COALESCE(
           json_agg(
             json_build_object('name', l.name, 'normalized_name', l.normalized_name,
                               'province', l.province)
             ORDER BY l.name
           ) FILTER (WHERE l.id IS NOT NULL),
           '[]'
         ) AS localities
  FROM shipping_price_zones z
  LEFT JOIN shipping_price_zone_localities l ON l.zone_id = z.id`;

const GROUP_AND_ORDER = 'GROUP BY z.id ORDER BY z.sort_order, z.name';

function mapZone(row: ZoneRow): PriceZone {
  return {
    id: row.id,
    name: row.name,
    free_shipping_from: Number(row.free_shipping_from),
    price: row.price === null ? null : Number(row.price),
    is_active: row.is_active,
    sort_order: row.sort_order,
    localities: row.localities
  };
}

function run<T extends QueryResultRow>(sql: string, params: unknown[], db?: PoolClient) {
  return db ? db.query<T>(sql, params) : query<T>(sql, params);
}

/** Zonas activas con sus localidades: una sola query (el matching se hace en memoria). */
export async function findActiveZones(db?: PoolClient): Promise<PriceZone[]> {
  const result = await run<ZoneRow>(`${SELECT_ZONES} WHERE z.is_active ${GROUP_AND_ORDER}`, [], db);
  return result.rows.map(mapZone);
}

export async function findAllZones(db?: PoolClient): Promise<PriceZone[]> {
  const result = await run<ZoneRow>(`${SELECT_ZONES} ${GROUP_AND_ORDER}`, [], db);
  return result.rows.map(mapZone);
}

export async function findZoneById(id: string, db?: PoolClient): Promise<PriceZone | null> {
  const result = await run<ZoneRow>(`${SELECT_ZONES} WHERE z.id = $1 ${GROUP_AND_ORDER}`, [id], db);
  return result.rows[0] ? mapZone(result.rows[0]) : null;
}

/**
 * Localidades que ya están en otra zona. Con alguna localidad de CABA, cualquier localidad de
 * CABA de otra zona también choca: toda dirección de CABA cae en una sola zona.
 */
export async function findLocalityConflicts(
  localities: ZoneLocality[],
  excludeZoneId: string | null,
  db?: PoolClient
): Promise<LocalityConflict[]> {
  if (localities.length === 0) return [];
  const result = await run<LocalityConflict>(
    `SELECT l.name, l.province, z.name AS zone_name
     FROM shipping_price_zone_localities l
     JOIN shipping_price_zones z ON z.id = l.zone_id
     WHERE ($3::uuid IS NULL OR l.zone_id <> $3::uuid)
       AND (
         (l.normalized_name, l.province) IN (
           SELECT * FROM unnest($1::text[], $2::text[])
         )
         OR (l.province = 'CABA' AND 'CABA' = ANY($2::text[]))
       )
     ORDER BY z.name, l.name`,
    [localities.map((l) => l.normalized_name), localities.map((l) => l.province), excludeZoneId],
    db
  );
  return result.rows;
}

async function insertLocalities(client: PoolClient, zoneId: string, list: ZoneLocality[]) {
  if (list.length === 0) return;
  await client.query(
    `INSERT INTO shipping_price_zone_localities (zone_id, name, normalized_name, province)
     SELECT $1, name, normalized_name, province
     FROM unnest($2::text[], $3::text[], $4::text[]) AS t(name, normalized_name, province)`,
    [
      zoneId,
      list.map((l) => l.name),
      list.map((l) => l.normalized_name),
      list.map((l) => l.province)
    ]
  );
}

async function touchStoreInfo(client: PoolClient) {
  await client.query('UPDATE store_settings SET updated_at = NOW() WHERE id = 1');
}

/** Con client: corre en la transacción del llamador (tests con ROLLBACK). Sin client: abre una. */
function withTx<T>(db: PoolClient | undefined, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  return db ? fn(db) : transaction(fn);
}

function rethrowUnique(error: unknown): never {
  const pgError = error as { code?: string; constraint?: string } | null;
  if (pgError?.code === '23505') {
    if (pgError.constraint === 'shipping_price_zones_name_key')
      throw new ZoneUniqueViolation('name');
    if (pgError.constraint === 'shipping_price_zone_localities_unique') {
      throw new ZoneUniqueViolation('locality');
    }
  }
  throw error;
}

export async function createZone(
  input: ZoneWriteInput,
  updatedBy: string,
  db?: PoolClient
): Promise<PriceZone> {
  try {
    return await withTx(db, async (client) => {
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO shipping_price_zones
           (name, free_shipping_from, price, is_active, sort_order, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id`,
        [
          input.name,
          input.free_shipping_from,
          input.price,
          input.is_active,
          input.sort_order,
          updatedBy
        ]
      );
      const id = inserted.rows[0].id;
      await insertLocalities(client, id, input.localities);
      await touchStoreInfo(client);
      return (await findZoneById(id, client)) as PriceZone;
    });
  } catch (error) {
    rethrowUnique(error);
  }
}

/** Reemplaza datos y localidades de la zona. null si no existe. */
export async function updateZone(
  id: string,
  input: ZoneWriteInput,
  updatedBy: string,
  db?: PoolClient
): Promise<PriceZone | null> {
  try {
    return await withTx(db, async (client) => {
      const updated = await client.query(
        `UPDATE shipping_price_zones
         SET name = $2, free_shipping_from = $3, price = $4, is_active = $5, sort_order = $6,
             updated_by = $7
         WHERE id = $1`,
        [
          id,
          input.name,
          input.free_shipping_from,
          input.price,
          input.is_active,
          input.sort_order,
          updatedBy
        ]
      );
      if ((updated.rowCount ?? 0) === 0) return null;
      await client.query('DELETE FROM shipping_price_zone_localities WHERE zone_id = $1', [id]);
      await insertLocalities(client, id, input.localities);
      await touchStoreInfo(client);
      return findZoneById(id, client);
    });
  } catch (error) {
    rethrowUnique(error);
  }
}

/** Borra la zona (sus localidades caen por CASCADE). Los pedidos guardan su propio snapshot. */
export async function deleteZone(id: string, db?: PoolClient): Promise<boolean> {
  return withTx(db, async (client) => {
    const deleted = await client.query('DELETE FROM shipping_price_zones WHERE id = $1', [id]);
    if ((deleted.rowCount ?? 0) === 0) return false;
    await touchStoreInfo(client);
    return true;
  });
}
