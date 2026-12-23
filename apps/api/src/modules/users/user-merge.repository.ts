// apps/api/src/modules/users/user-merge.repository.ts

import type { PoolClient } from 'pg';
import { query } from '../../infrastructure/database/client.js';
import type { MergeCandidate, MergeResolution, MergeSuggestion } from './user-merge.types.js';

/**
 * FKs a users que maneja el merge. El test de guard falla si aparece una nueva.
 * banners.created_by, store_settings.updated_by, shipping_channel_settings.updated_by,
 * shipping_price_zones.updated_by, order_items.backorder_arrived_by y shipments.created_by se
 * ignoran a propósito: son autoría de staff, la source queda soft-deleted (la FK sigue válida)
 * y merged_into_id ya traza a qué cuenta pasó.
 */
export const MERGE_HANDLED_FOREIGN_KEYS = [
  'banners.created_by',
  'store_settings.updated_by',
  'shipping_channel_settings.updated_by',
  'shipping_price_zones.updated_by',
  'order_items.backorder_arrived_by',
  'shipments.created_by',
  'order_status_history.changed_by',
  'orders.user_id',
  'refresh_tokens.user_id',
  'user_addresses.user_id',
  'user_merge_dismissals.dismissed_by',
  'user_merge_dismissals.legacy_user_id',
  'user_merge_dismissals.user_id',
  'users.merged_into_id'
] as const;

// Nunca seleccionar password_hash: solo si existe
const CANDIDATE_COLUMNS = `
  id, email, username, phone, google_id, first_name, last_name, role, is_legacy,
  last_login_at, email_verified, (password_hash IS NOT NULL) AS has_password, created_at
`;

export async function findMergeCandidates(
  ids: string[],
  client?: PoolClient,
  forUpdate = false
): Promise<MergeCandidate[]> {
  const sql = `SELECT ${CANDIDATE_COLUMNS} FROM users
               WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL
               ORDER BY id${forUpdate ? ' FOR UPDATE' : ''}`;
  const result = client
    ? await client.query<MergeCandidate>(sql, [ids])
    : await query<MergeCandidate>(sql, [ids]);
  return result.rows;
}

export async function countMovableRows(
  userId: string
): Promise<{ orders: number; addresses: number }> {
  const result = await query<{ orders: number; addresses: number }>(
    `SELECT (SELECT COUNT(*)::int FROM orders WHERE user_id = $1) AS orders,
            (SELECT COUNT(*)::int FROM user_addresses
              WHERE user_id = $1 AND deleted_at IS NULL) AS addresses`,
    [userId]
  );
  return result.rows[0];
}

/**
 * Aplica un merge dentro de una transacción ya abierta (filas lockeadas por el caller).
 */
export async function applyMerge(
  client: PoolClient,
  targetId: string,
  sourceId: string,
  resolution: MergeResolution
): Promise<{ orders: number; addresses: number; status_history: number }> {
  // 1. Liberar los UNIQUE de la source antes de pasarle sus valores al target
  await client.query(
    `UPDATE users
     SET email = NULL, username = NULL, google_id = NULL, phone = NULL,
         is_active = false, deleted_at = NOW(), merged_into_id = $1, merged_at = NOW(),
         updated_at = NOW()
     WHERE id = $2`,
    [targetId, sourceId]
  );

  // 2. Identidad resuelta en el target. password_hash se copia en SQL, nunca pasa por JS.
  const { identity } = resolution;
  await client.query(
    `UPDATE users
     SET email = $1, username = $2, phone = $3, google_id = $4, email_verified = $5,
         last_login_at = $6,
         password_hash = CASE $7::text
           WHEN 'source' THEN (SELECT password_hash FROM users WHERE id = $8)
           WHEN 'target_or_source' THEN COALESCE(password_hash, (SELECT password_hash FROM users WHERE id = $8))
           ELSE password_hash
         END,
         updated_at = NOW()
     WHERE id = $9`,
    [
      identity.email,
      identity.username,
      identity.phone,
      identity.google_id,
      identity.email_verified,
      identity.last_login_at,
      resolution.password_strategy,
      sourceId,
      targetId
    ]
  );

  // 3. Direcciones: si el target ya tiene default, las de la source dejan de serlo
  await client.query(
    `UPDATE user_addresses SET is_default = false
     WHERE user_id = $1 AND is_default = true
       AND EXISTS (SELECT 1 FROM user_addresses
                   WHERE user_id = $2 AND is_default = true AND deleted_at IS NULL)`,
    [sourceId, targetId]
  );
  const addresses = await client.query(
    'UPDATE user_addresses SET user_id = $1, updated_at = NOW() WHERE user_id = $2',
    [targetId, sourceId]
  );

  // 4. Órdenes e historial (los triggers de stock solo reaccionan a cambios de status)
  const orders = await client.query(
    'UPDATE orders SET user_id = $1, updated_at = NOW() WHERE user_id = $2',
    [targetId, sourceId]
  );
  const history = await client.query(
    'UPDATE order_status_history SET changed_by = $1 WHERE changed_by = $2',
    [targetId, sourceId]
  );

  // 5. Merges previos que apuntaban a la source pasan a apuntar al target
  await client.query('UPDATE users SET merged_into_id = $1 WHERE merged_into_id = $2', [
    targetId,
    sourceId
  ]);

  // 6. La sesión de la source muere: al reentrar con Google cae en el target por google_id
  await client.query('DELETE FROM refresh_tokens WHERE user_id = $1', [sourceId]);
  await client.query(
    'DELETE FROM user_merge_dismissals WHERE user_id = $1 OR legacy_user_id = $1',
    [sourceId]
  );

  return {
    orders: orders.rowCount ?? 0,
    addresses: addresses.rowCount ?? 0,
    status_history: history.rowCount ?? 0
  };
}

// Cuentas nuevas (web, Google, bot de WhatsApp) cruzadas con cuentas que el cliente nunca usó
// en la web: migradas del CRM o cargadas por el admin (legacy_users). Una cargada por el admin
// que ya inició sesión pasa a ser cuenta nueva. Dos señales, por par:
//   - phone: mismo número nacional por phone_match_key (con o sin +54 y 9 de móvil, o guardado
//     crudo como '1122334455'). El UNIQUE de
//     users.phone impide el duplicado exacto, pero no +541141234567 vs +5491141234567.
//   - address: calle + número normalizados. La ciudad se compara solo si ambas son conocidas:
//     las órdenes del CRM tienen la ciudad fija en 'Buenos Aires' (migrate-orders.ts), así que
//     cuentan como desconocida.
// Alta = coincide el teléfono, o la dirección y además una palabra del nombre de 3+ letras.
// Media = solo la dirección.
const SUGGESTIONS_SQL = `
  WITH new_users AS (
    SELECT u.id, u.phone
    FROM users u
    WHERE u.role = 'customer' AND u.is_legacy = false AND u.deleted_at IS NULL
      AND (u.is_admin_created = false OR u.last_login_at IS NOT NULL)
  ),
  new_addresses AS (
    SELECT a.user_id, a.street, a.street_number, a.city,
           normalize_street(a.street) AS street_n,
           regexp_replace(a.street_number, '\\D', '', 'g') AS number_n,
           normalize_street(a.city) AS city_n
    FROM user_addresses a
    JOIN new_users nu ON nu.id = a.user_id
    WHERE a.deleted_at IS NULL AND a.is_active = true
  ),
  legacy_users AS (
    SELECT id, phone FROM users
    WHERE role = 'customer' AND (is_legacy = true OR is_admin_created = true)
      AND deleted_at IS NULL AND last_login_at IS NULL
  ),
  legacy_addresses AS (
    SELECT a.user_id,
           normalize_street(a.street) AS street_n,
           regexp_replace(a.street_number, '\\D', '', 'g') AS number_n,
           normalize_street(a.city) AS city_n
    FROM user_addresses a
    JOIN legacy_users l ON l.id = a.user_id
    WHERE a.deleted_at IS NULL
    UNION
    SELECT o.user_id, normalize_street(m[1]), m[2], ''
    FROM orders o
    JOIN legacy_users l ON l.id = o.user_id
    CROSS JOIN LATERAL regexp_match(o.shipping_street, '^([^0-9]+)\\s(\\d+)') AS m
  ),
  address_pairs AS (
    SELECT DISTINCT ON (n.user_id, la.user_id)
           n.user_id, la.user_id AS legacy_user_id, n.street, n.street_number, n.city
    FROM new_addresses n
    JOIN legacy_addresses la
      ON la.street_n = n.street_n
     AND la.number_n = n.number_n
     AND n.street_n <> ''
     AND n.number_n <> ''
     AND (n.city_n IN ('', 'sin especificar')
          OR la.city_n IN ('', 'sin especificar')
          OR la.city_n = n.city_n)
    ORDER BY n.user_id, la.user_id
  ),
  phone_pairs AS (
    SELECT nu.id AS user_id, l.id AS legacy_user_id, l.phone
    FROM new_users nu
    JOIN legacy_users l ON phone_match_key(l.phone) = phone_match_key(nu.phone)
    WHERE nu.phone IS NOT NULL AND l.phone IS NOT NULL
  ),
  pairs AS (
    SELECT COALESCE(ap.user_id, pp.user_id) AS user_id,
           COALESCE(ap.legacy_user_id, pp.legacy_user_id) AS legacy_user_id,
           ap.street, ap.street_number, ap.city,
           pp.phone AS matched_phone,
           ap.user_id IS NOT NULL AS address_match,
           pp.user_id IS NOT NULL AS phone_match
    FROM address_pairs ap
    FULL OUTER JOIN phone_pairs pp
      ON pp.user_id = ap.user_id AND pp.legacy_user_id = ap.legacy_user_id
  ),
  candidates AS (
    SELECT p.*
    FROM pairs p
    WHERE NOT EXISTS (
      SELECT 1 FROM user_merge_dismissals d
      WHERE d.user_id = p.user_id AND d.legacy_user_id = p.legacy_user_id
    )
  ),
  scored AS (
    SELECT
      json_build_object(
        'id', nu.id, 'first_name', nu.first_name, 'last_name', nu.last_name,
        'email', nu.email, 'phone', nu.phone, 'has_google', nu.google_id IS NOT NULL,
        'signup_channel', nu.signup_channel, 'created_at', nu.created_at
      ) AS "user",
      json_build_object(
        'id', lu.id, 'first_name', lu.first_name, 'last_name', lu.last_name,
        'email', lu.email, 'phone', lu.phone, 'is_legacy', lu.is_legacy,
        'orders_count', (SELECT COUNT(*)::int FROM orders o WHERE o.user_id = lu.id)
      ) AS legacy_user,
      CASE WHEN c.phone_match OR EXISTS (
        SELECT 1
        FROM regexp_split_to_table(
               unaccent(lower(nu.first_name || ' ' || coalesce(nu.last_name, ''))), '\\s+') AS t1(w)
        JOIN regexp_split_to_table(
               unaccent(lower(lu.first_name || ' ' || coalesce(lu.last_name, ''))), '\\s+') AS t2(w)
          ON t1.w = t2.w
        WHERE length(t1.w) >= 3
      ) THEN 'high' ELSE 'medium' END AS confidence,
      array_remove(ARRAY[
        CASE WHEN c.phone_match THEN 'phone' END,
        CASE WHEN c.address_match THEN 'address' END
      ], NULL) AS match_signals,
      CASE WHEN c.address_match
        THEN json_build_object('street', c.street, 'street_number', c.street_number, 'city', c.city)
      END AS matched_address,
      c.matched_phone,
      nu.created_at AS new_created_at,
      lu.id AS legacy_id
    FROM candidates c
    JOIN users nu ON nu.id = c.user_id
    JOIN users lu ON lu.id = c.legacy_user_id
  )
  SELECT "user", legacy_user, confidence, match_signals, matched_address, matched_phone,
         COUNT(*) OVER()::int AS total
  FROM scored
  ORDER BY (confidence = 'high') DESC, new_created_at DESC, legacy_id
  LIMIT $1 OFFSET $2
`;

export async function findMergeSuggestions(
  page: number,
  limit: number
): Promise<{ suggestions: MergeSuggestion[]; total: number }> {
  const result = await query<MergeSuggestion & { total: number }>(SUGGESTIONS_SQL, [
    limit,
    (page - 1) * limit
  ]);
  return {
    suggestions: result.rows.map(({ total: _total, ...suggestion }) => suggestion),
    total: result.rows[0]?.total ?? 0
  };
}

export async function insertDismissal(
  userId: string,
  legacyUserId: string,
  adminId: string
): Promise<void> {
  await query(
    `INSERT INTO user_merge_dismissals (user_id, legacy_user_id, dismissed_by)
     VALUES ($1, $2, $3)
     ON CONFLICT (user_id, legacy_user_id) DO NOTHING`,
    [userId, legacyUserId, adminId]
  );
}
