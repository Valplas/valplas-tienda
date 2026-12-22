// apps/api/src/modules/addresses/address.repository.ts

import type { PoolClient } from 'pg';
import { query, transaction } from '../../infrastructure/database/client.js';
import type { GeoComponents, GeoPoint } from '../../infrastructure/external/google-maps/index.js';
import type {
  GeocodeStatus,
  UserAddress,
  CreateAddressInput,
  UpdateAddressInput,
  AddressFilters
} from './address.types.js';

/**
 * Find addresses with filters and pagination
 */
export async function findAddresses(
  filters: AddressFilters
): Promise<{ addresses: UserAddress[]; total: number }> {
  const { user_id, is_default, is_active, province, city, page = 1, limit = 20 } = filters;

  const offset = (page - 1) * limit;
  const conditions: string[] = ['deleted_at IS NULL'];
  const params: unknown[] = [];
  let paramIndex = 1;

  if (user_id) {
    conditions.push(`user_id = $${paramIndex}`);
    params.push(user_id);
    paramIndex++;
  }

  if (is_default !== undefined) {
    conditions.push(`is_default = $${paramIndex}`);
    params.push(is_default);
    paramIndex++;
  }

  if (is_active !== undefined) {
    conditions.push(`is_active = $${paramIndex}`);
    params.push(is_active);
    paramIndex++;
  }

  if (province) {
    conditions.push(`province = $${paramIndex}`);
    params.push(province);
    paramIndex++;
  }

  if (city) {
    conditions.push(`city ILIKE $${paramIndex}`);
    params.push(`%${city}%`);
    paramIndex++;
  }

  const whereClause = conditions.join(' AND ');

  // Count total
  const countResult = await query<{ count: string }>(
    `SELECT COUNT(*) as count FROM user_addresses WHERE ${whereClause}`,
    params
  );

  const total = parseInt(countResult.rows[0].count, 10);

  // Get addresses
  const addressesResult = await query<UserAddress>(
    `SELECT * FROM user_addresses
     WHERE ${whereClause}
     ORDER BY is_default DESC, created_at DESC
     LIMIT $${paramIndex} OFFSET $${paramIndex + 1}`,
    [...params, limit, offset]
  );

  return {
    addresses: addressesResult.rows,
    total
  };
}

/**
 * Find address by ID
 */
export async function findAddressById(id: string): Promise<UserAddress | null> {
  const result = await query<UserAddress>(
    'SELECT * FROM user_addresses WHERE id = $1 AND deleted_at IS NULL',
    [id]
  );

  return result.rows[0] || null;
}

/**
 * Find user's default address
 */
export async function findDefaultAddress(userId: string): Promise<UserAddress | null> {
  const result = await query<UserAddress>(
    `SELECT * FROM user_addresses
     WHERE user_id = $1 AND is_default = true AND is_active = true AND deleted_at IS NULL
     LIMIT 1`,
    [userId]
  );

  return result.rows[0] || null;
}

/**
 * Create address
 */
export async function createAddress(
  userId: string,
  data: CreateAddressInput
): Promise<UserAddress> {
  return transaction(async (client) => {
    // If this is set as default, unset other defaults
    if (data.is_default) {
      await client.query(
        `UPDATE user_addresses
         SET is_default = false
         WHERE user_id = $1 AND deleted_at IS NULL`,
        [userId]
      );
    }

    // Insert new address
    const result = await client.query<UserAddress>(
      `INSERT INTO user_addresses (
        user_id, alias, street, street_number, floor, apartment,
        city, province, postcode, notes, is_default, is_active
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
      RETURNING *`,
      [
        userId,
        data.alias,
        data.street,
        data.street_number,
        data.floor || null,
        data.apartment || null,
        data.city,
        data.province,
        data.postcode,
        data.notes || null,
        data.is_default ?? false,
        true
      ]
    );

    return result.rows[0];
  });
}

const LOCATION_FIELDS = ['street', 'street_number', 'city', 'province', 'postcode'] as const;

const RESET_GEOCODING = [
  'place_id = NULL',
  "geocode_status = 'pending'",
  'geocoded_at = NULL',
  'latitude = NULL',
  'longitude = NULL',
  'route_distance_m = NULL',
  'route_origin_place_id = NULL',
  'route_computed_at = NULL',
  'geo_locality = NULL',
  'geo_partido = NULL',
  'geo_province = NULL',
  'geo_components_at = NULL'
];

/** true si el update trae algún campo de ubicación con un valor distinto al guardado. */
async function locationFieldsChanged(
  client: PoolClient,
  id: string,
  userId: string,
  data: UpdateAddressInput
): Promise<boolean> {
  if (!LOCATION_FIELDS.some((field) => data[field] !== undefined)) return false;
  const current = await client.query<UserAddress>(
    'SELECT * FROM user_addresses WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL',
    [id, userId]
  );
  const row = current.rows[0];
  if (!row) return false;
  return LOCATION_FIELDS.some((field) => data[field] !== undefined && data[field] !== row[field]);
}

/**
 * Update address
 */
export async function updateAddress(
  id: string,
  userId: string,
  data: UpdateAddressInput
): Promise<UserAddress | null> {
  return transaction(async (client) => {
    // If setting as default, unset other defaults
    if (data.is_default === true) {
      await client.query(
        `UPDATE user_addresses
         SET is_default = false
         WHERE user_id = $1 AND id != $2 AND deleted_at IS NULL`,
        [userId, id]
      );
    }

    // Un cambio en los campos de ubicación invalida la geocodificación y la caché de distancia
    const locationChanged = await locationFieldsChanged(client, id, userId, data);

    // Build update query
    const updates: string[] = [];
    const params: unknown[] = [];
    let paramIndex = 1;

    if (data.alias !== undefined) {
      updates.push(`alias = $${paramIndex}`);
      params.push(data.alias);
      paramIndex++;
    }

    if (data.street !== undefined) {
      updates.push(`street = $${paramIndex}`);
      params.push(data.street);
      paramIndex++;
    }

    if (data.street_number !== undefined) {
      updates.push(`street_number = $${paramIndex}`);
      params.push(data.street_number);
      paramIndex++;
    }

    if (data.floor !== undefined) {
      updates.push(`floor = $${paramIndex}`);
      params.push(data.floor);
      paramIndex++;
    }

    if (data.apartment !== undefined) {
      updates.push(`apartment = $${paramIndex}`);
      params.push(data.apartment);
      paramIndex++;
    }

    if (data.city !== undefined) {
      updates.push(`city = $${paramIndex}`);
      params.push(data.city);
      paramIndex++;
    }

    if (data.province !== undefined) {
      updates.push(`province = $${paramIndex}`);
      params.push(data.province);
      paramIndex++;
    }

    if (data.postcode !== undefined) {
      updates.push(`postcode = $${paramIndex}`);
      params.push(data.postcode);
      paramIndex++;
    }

    if (data.notes !== undefined) {
      updates.push(`notes = $${paramIndex}`);
      params.push(data.notes || null);
      paramIndex++;
    }

    if (data.is_default !== undefined) {
      updates.push(`is_default = $${paramIndex}`);
      params.push(data.is_default);
      paramIndex++;
    }

    if (data.is_active !== undefined) {
      updates.push(`is_active = $${paramIndex}`);
      params.push(data.is_active);
      paramIndex++;
    }

    if (updates.length === 0) return null;

    if (locationChanged) updates.push(...RESET_GEOCODING);

    updates.push('updated_at = NOW()');
    params.push(id, userId);

    const result = await client.query<UserAddress>(
      `UPDATE user_addresses
       SET ${updates.join(', ')}
       WHERE id = $${paramIndex} AND user_id = $${paramIndex + 1} AND deleted_at IS NULL
       RETURNING *`,
      params
    );

    return result.rows[0] || null;
  });
}

/**
 * Soft delete address
 */
export async function deleteAddress(id: string, userId: string): Promise<boolean> {
  const result = await query(
    `UPDATE user_addresses
     SET deleted_at = NOW()
     WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL`,
    [id, userId]
  );

  return (result.rowCount || 0) > 0;
}

/**
 * Count user addresses
 */
export async function countUserAddresses(userId: string): Promise<number> {
  const result = await query<{ count: string }>(
    `SELECT COUNT(*) as count
     FROM user_addresses
     WHERE user_id = $1 AND is_active = true AND deleted_at IS NULL`,
    [userId]
  );

  return parseInt(result.rows[0].count, 10);
}

/**
 * Check if address belongs to user
 */
export async function isAddressOwnedByUser(addressId: string, userId: string): Promise<boolean> {
  const result = await query<{ count: string }>(
    `SELECT COUNT(*) as count
     FROM user_addresses
     WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL`,
    [addressId, userId]
  );

  return parseInt(result.rows[0].count, 10) > 0;
}

/** Campos de ubicación que se mandaron a Google: la "foto" sobre la que se geocodificó. */
export interface LocationSnapshot {
  street: string;
  street_number: string;
  city: string;
  province: string;
  postcode: string;
}

/**
 * Guarda el resultado de geocodificar solo si la dirección sigue con la misma ubicación que se
 * geocodificó (evita que un resultado viejo pise una edición posterior). Un place_id nuevo
 * invalida cualquier distancia cacheada. Si no hay coincidencia no escribe y devuelve la fila actual.
 */
export async function saveGeocodeResult(
  id: string,
  snapshot: LocationSnapshot,
  result: { status: GeocodeStatus; place_id: string | null; components?: GeoComponents | null }
): Promise<UserAddress> {
  // Los componentes vienen en la misma respuesta de Google: sin ellos (no ubicada) se limpian
  const components = result.components ?? null;
  const updated = await query<UserAddress>(
    `UPDATE user_addresses
     SET geocode_status = $2, place_id = $3, geocoded_at = NOW(),
         route_distance_m = NULL, route_origin_place_id = NULL, route_computed_at = NULL,
         geo_locality = $9, geo_partido = $10, geo_province = $11,
         geo_components_at = CASE WHEN $12::boolean THEN NOW() ELSE NULL END
     WHERE id = $1 AND deleted_at IS NULL AND geocode_status <> 'pinned'
       AND street = $4 AND street_number = $5 AND city = $6 AND province = $7 AND postcode = $8
     RETURNING *`,
    [
      id,
      result.status,
      result.place_id,
      snapshot.street,
      snapshot.street_number,
      snapshot.city,
      snapshot.province,
      snapshot.postcode,
      components?.locality ?? null,
      components?.partido ?? null,
      components?.province ?? null,
      components !== null
    ]
  );
  if (updated.rows[0]) return updated.rows[0];
  const current = await findAddressById(id);
  if (!current) throw new Error('Dirección no encontrada al guardar la geocodificación');
  return current;
}

/**
 * Guarda la distancia manejando al depósito (caché de 30 días, atada al place_id del depósito)
 * solo si la dirección sigue en el place_id al que se le calculó la ruta. Devuelve si escribió.
 */
export async function saveRouteDistance(
  id: string,
  meters: number,
  originPlaceId: string,
  destinationPlaceId: string
): Promise<boolean> {
  const result = await query(
    `UPDATE user_addresses
     SET route_distance_m = $2, route_origin_place_id = $3, route_computed_at = NOW()
     WHERE id = $1 AND place_id = $4 AND deleted_at IS NULL`,
    [id, meters, originPlaceId, destinationPlaceId]
  );
  return (result.rowCount ?? 0) > 0;
}

/**
 * Guarda la distancia manejando al depósito para una dirección con ubicación fijada, solo si el
 * punto sigue siendo el mismo al que se le calculó la ruta. Devuelve si escribió.
 */
export async function saveRoutePointDistance(
  id: string,
  meters: number,
  originPlaceId: string,
  point: GeoPoint
): Promise<boolean> {
  const result = await query(
    `UPDATE user_addresses
     SET route_distance_m = $2, route_origin_place_id = $3, route_computed_at = NOW()
     WHERE id = $1 AND geocode_status = 'pinned'
       AND latitude = $4 AND longitude = $5 AND deleted_at IS NULL`,
    [id, meters, originPlaceId, point.latitude, point.longitude]
  );
  return (result.rowCount ?? 0) > 0;
}

/**
 * Fija la ubicación enviada por el cliente (punto de WhatsApp) en una dirección que Google no
 * pudo ubicar, o corrige un punto ya fijado. Borra la distancia cacheada: la ruta anterior era a
 * otro destino. Devuelve null si la dirección no es del usuario, está inactiva o ya está ubicada.
 */
export async function saveAddressPin(
  id: string,
  userId: string,
  point: GeoPoint
): Promise<UserAddress | null> {
  const result = await query<UserAddress>(
    `UPDATE user_addresses
     SET latitude = $3, longitude = $4, geocode_status = 'pinned', place_id = NULL,
         geocoded_at = NOW(), route_distance_m = NULL, route_origin_place_id = NULL,
         route_computed_at = NULL, geo_locality = NULL, geo_partido = NULL,
         geo_province = NULL, geo_components_at = NULL
     WHERE id = $1 AND user_id = $2 AND is_active = true AND deleted_at IS NULL
       AND geocode_status IN ('not_found', 'pinned')
     RETURNING *`,
    [id, userId, point.latitude, point.longitude]
  );
  return result.rows[0] ?? null;
}

/**
 * Guarda lo que devolvió Google para una dirección ya ubicada (por place_id) o fijada (por punto),
 * solo si sigue en ese mismo lugar. `components` null = Google no la conoce (igual se marca como
 * consultada). Devuelve la fila actualizada o null si la dirección cambió.
 */
export async function saveGeoComponents(
  id: string,
  components: GeoComponents | null,
  at: { place_id: string } | { point: GeoPoint }
): Promise<UserAddress | null> {
  const where =
    'place_id' in at
      ? "place_id = $5 AND geocode_status = 'located'"
      : "geocode_status = 'pinned' AND latitude = $5 AND longitude = $6";
  const params: unknown[] = [
    id,
    components?.locality ?? null,
    components?.partido ?? null,
    components?.province ?? null,
    ...('place_id' in at ? [at.place_id] : [at.point.latitude, at.point.longitude])
  ];
  const result = await query<UserAddress>(
    `UPDATE user_addresses
     SET geo_locality = $2, geo_partido = $3, geo_province = $4, geo_components_at = NOW()
     WHERE id = $1 AND deleted_at IS NULL AND ${where}
     RETURNING *`,
    params
  );
  return result.rows[0] ?? null;
}
