import type { PoolClient } from 'pg';
import { query } from '../../../infrastructure/database/client.js';
import { emptyToNull } from '../product.repository.js';
import type { BotAssignTierRow } from './bot-bulk-plan.js';
import type {
  ProductPriceTier,
  ProductPriceTierInput,
  BulkAssignFilter,
  BulkConflict,
  BulkPreviewResult
} from './price-tier.types.js';

interface RawTierRow {
  id: string;
  product_id: string;
  price_list_id: string;
  price_list_name: string;
  price_list_active: boolean;
  min_quantity: number;
  label: string | null;
  unit_price: number | null;
  bot_price_list_id: string | null;
  bot_price_list_name: string | null;
  bot_price_list_active: boolean | null;
  bot_unit_price: number | null;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}

function mapTier(row: RawTierRow): ProductPriceTier {
  return {
    id: row.id,
    productId: row.product_id,
    priceListId: row.price_list_id,
    priceListName: row.price_list_name,
    priceListActive: row.price_list_active,
    minQuantity: Number(row.min_quantity),
    label: row.label,
    unitPrice: row.unit_price === null ? null : Number(row.unit_price),
    botPriceListId: row.bot_price_list_id,
    botPriceListName: row.bot_price_list_name,
    botPriceListActive: row.bot_price_list_active,
    botUnitPrice: row.bot_unit_price === null ? null : Number(row.bot_unit_price),
    isActive: row.is_active,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

/**
 * Presentaciones activas del producto con su lista web y la del bot, sin filtrar por el estado de
 * las listas (el panel debe poder mostrar y corregir una lista inactiva o borrada). Precio null si
 * la lista de esa columna no está activa. Fórmula: TRUNC(cost_price * (1 + margin / 100), 2).
 */
export async function findTiersByProductId(productId: string): Promise<ProductPriceTier[]> {
  const result = await query<RawTierRow>(
    `SELECT
       ppt.id,
       ppt.product_id,
       ppt.price_list_id,
       pl.name AS price_list_name,
       (pl.is_active AND pl.deleted_at IS NULL) AS price_list_active,
       ppt.min_quantity,
       ppt.label,
       CASE WHEN pl.is_active AND pl.deleted_at IS NULL
         THEN TRUNC(p.cost_price * (1 + pl.margin / 100) * 100) / 100
       END AS unit_price,
       ppt.bot_price_list_id,
       bpl.name AS bot_price_list_name,
       (bpl.is_active AND bpl.deleted_at IS NULL) AS bot_price_list_active,
       CASE WHEN bpl.is_active AND bpl.deleted_at IS NULL
         THEN TRUNC(p.cost_price * (1 + bpl.margin / 100) * 100) / 100
       END AS bot_unit_price,
       ppt.is_active,
       ppt.created_at,
       ppt.updated_at
     FROM product_price_tiers ppt
     JOIN price_lists pl ON pl.id = ppt.price_list_id
     LEFT JOIN price_lists bpl ON bpl.id = ppt.bot_price_list_id
     JOIN products p ON p.id = ppt.product_id
     WHERE ppt.product_id = $1
       AND ppt.is_active = true
     ORDER BY ppt.min_quantity ASC`,
    [productId]
  );

  return result.rows.map(mapTier);
}

/** Listas actuales de cada presentación, bloqueando las filas durante la transacción. */
export async function findTierListsForUpdate(
  client: PoolClient,
  productId: string
): Promise<Array<{ minQuantity: number; priceListId: string; botPriceListId: string | null }>> {
  const result = await client.query<{
    min_quantity: number;
    price_list_id: string;
    bot_price_list_id: string | null;
  }>(
    `SELECT min_quantity, price_list_id, bot_price_list_id
     FROM product_price_tiers
     WHERE product_id = $1
     FOR UPDATE`,
    [productId]
  );
  return result.rows.map((r) => ({
    minQuantity: Number(r.min_quantity),
    priceListId: r.price_list_id,
    botPriceListId: r.bot_price_list_id
  }));
}

/** Reemplaza todas las presentaciones del producto; corre dentro de la transacción del llamador. */
export async function replaceProductTiers(
  client: PoolClient,
  productId: string,
  tiers: Array<{
    priceListId: string;
    botPriceListId: string | null;
    minQuantity: number;
    label: string | null;
  }>
): Promise<void> {
  await client.query('DELETE FROM product_price_tiers WHERE product_id = $1', [productId]);

  if (tiers.length === 0) return;

  const placeholders = tiers
    .map((_, i) => `($1, $${i * 4 + 2}, $${i * 4 + 3}, $${i * 4 + 4}, $${i * 4 + 5})`)
    .join(', ');
  const values: (string | number | null)[] = [productId];
  tiers.forEach((t) =>
    values.push(t.priceListId, t.botPriceListId, t.minQuantity, emptyToNull(t.label) ?? null)
  );

  await client.query(
    `INSERT INTO product_price_tiers (product_id, price_list_id, bot_price_list_id, min_quantity, label)
     VALUES ${placeholders}`,
    values
  );
}

export async function bulkPreview(
  tiers: ProductPriceTierInput[],
  filter: BulkAssignFilter
): Promise<BulkPreviewResult> {
  const products = await getFilteredProducts(filter);

  const toAssign: BulkPreviewResult['toAssign'] = [];
  const conflicts: BulkConflict[] = [];

  // Fetch all existing tiers for matched products in one query
  const productIds = products.map((p) => p.id);
  if (productIds.length === 0) return { toAssign: [], conflicts: [] };

  const existingResult = await query<{
    product_id: string;
    min_quantity: number;
    price_list_name: string;
  }>(
    `SELECT ppt.product_id, ppt.min_quantity, pl.name AS price_list_name
     FROM product_price_tiers ppt
     JOIN price_lists pl ON pl.id = ppt.price_list_id
     WHERE ppt.product_id = ANY($1)
       AND ppt.is_active = true`,
    [productIds]
  );

  // Build a map: productId -> Set<minQuantity -> priceListName>
  const existingMap = new Map<string, Map<number, string>>();
  for (const row of existingResult.rows) {
    if (!existingMap.has(row.product_id)) {
      existingMap.set(row.product_id, new Map());
    }
    existingMap.get(row.product_id)!.set(Number(row.min_quantity), row.price_list_name);
  }

  // Fetch new price list names
  const priceListIds = [...new Set(tiers.map((t) => t.priceListId))];
  const plResult = await query<{ id: string; name: string }>(
    'SELECT id, name FROM price_lists WHERE id = ANY($1) AND is_active = true AND deleted_at IS NULL',
    [priceListIds]
  );
  const plNameMap = new Map(plResult.rows.map((r) => [r.id, r.name]));

  for (const product of products) {
    const existing = existingMap.get(product.id);
    let hasConflict = false;

    for (const tier of tiers) {
      const newName = plNameMap.get(tier.priceListId) ?? tier.priceListId;
      if (existing?.has(tier.minQuantity)) {
        const existingName = existing.get(tier.minQuantity)!;
        conflicts.push({
          productId: product.id,
          productName: product.name,
          minQuantity: tier.minQuantity,
          existingPriceListName: existingName,
          newPriceListName: newName
        });
        hasConflict = true;
      }
    }

    if (!hasConflict) {
      toAssign.push({ productId: product.id, productName: product.name });
    }
  }

  return { toAssign, conflicts };
}

export async function bulkConfirm(
  tiers: ProductPriceTierInput[],
  filter: BulkAssignFilter,
  conflictResolution: 'skip' | 'overwrite'
): Promise<{ assigned: number; skipped: number }> {
  const products = await getFilteredProducts(filter);
  if (products.length === 0) return { assigned: 0, skipped: 0 };

  const productIds = products.map((p) => p.id);

  // Fetch existing tiers for conflict detection
  const existingResult = await query<{ product_id: string; min_quantity: number }>(
    `SELECT product_id, min_quantity FROM product_price_tiers
     WHERE product_id = ANY($1) AND is_active = true`,
    [productIds]
  );
  const existingSet = new Set(existingResult.rows.map((r) => `${r.product_id}:${r.min_quantity}`));

  let assigned = 0;
  let skipped = 0;

  for (const product of products) {
    const tiersToInsert: ProductPriceTierInput[] = [];
    const tiersToUpdate: ProductPriceTierInput[] = [];

    for (const tier of tiers) {
      const key = `${product.id}:${tier.minQuantity}`;
      if (existingSet.has(key)) {
        if (conflictResolution === 'overwrite') {
          tiersToUpdate.push(tier);
        } else {
          skipped++;
        }
      } else {
        tiersToInsert.push(tier);
      }
    }

    if (tiersToInsert.length > 0) {
      const placeholders = tiersToInsert
        .map((_, i) => `($1, $${i * 3 + 2}, $${i * 3 + 3}, $${i * 3 + 4})`)
        .join(', ');
      const values: (string | number | null)[] = [product.id];
      tiersToInsert.forEach((t) =>
        values.push(t.priceListId, t.minQuantity, emptyToNull(t.label) ?? null)
      );
      await query(
        `INSERT INTO product_price_tiers (product_id, price_list_id, min_quantity, label) VALUES ${placeholders}`,
        values
      );
      assigned += tiersToInsert.length;
    }

    for (const tier of tiersToUpdate) {
      await query(
        `UPDATE product_price_tiers
         SET price_list_id = $1, label = COALESCE($4, label), updated_at = NOW()
         WHERE product_id = $2 AND min_quantity = $3`,
        [tier.priceListId, product.id, tier.minQuantity, emptyToNull(tier.label) ?? null] // null = conservar el label existente
      );
      assigned++;
    }
  }

  return { assigned, skipped };
}

function buildProductFilter(filter: BulkAssignFilter): { where: string; params: string[] } {
  let where = 'WHERE p.is_active = true AND p.deleted_at IS NULL';
  const params: string[] = [];

  if (filter.categoryId) {
    params.push(filter.categoryId);
    where += ` AND p.category_id = $${params.length}`;
  } else if (filter.brandId) {
    params.push(filter.brandId);
    where += ` AND p.brand_id = $${params.length}`;
  }
  // filter.all = true: no additional WHERE clause

  return { where, params };
}

async function getFilteredProducts(
  filter: BulkAssignFilter
): Promise<{ id: string; name: string }[]> {
  const { where, params } = buildProductFilter(filter);
  const result = await query<{ id: string; name: string }>(
    `SELECT p.id, p.name FROM products p ${where} ORDER BY p.name ASC`,
    params
  );

  return result.rows;
}

/**
 * Bloquea las filas de los productos del filtro, en orden de id. Mismo orden producto -> tiers que
 * el PUT por producto (sin deadlocks), y la lectura posterior de tiers ve los datos ya confirmados.
 */
export async function lockFilteredProducts(
  client: PoolClient,
  filter: BulkAssignFilter
): Promise<void> {
  const { where, params } = buildProductFilter(filter);
  await client.query(
    `SELECT p.id FROM products p ${where} ORDER BY p.id FOR NO KEY UPDATE`,
    params
  );
}

/**
 * Todas las presentaciones (cualquier is_active) de los productos activos del filtro. Con `client`
 * bloquea las filas de tiers (FOR UPDATE OF ppt) hasta el fin de la transacción.
 */
export async function findTiersForBotAssignment(
  filter: BulkAssignFilter,
  client?: PoolClient
): Promise<BotAssignTierRow[]> {
  const { where, params } = buildProductFilter(filter);
  const sql = `SELECT ppt.id AS tier_id, ppt.product_id, p.name AS product_name, ppt.min_quantity,
            ppt.price_list_id, ppt.bot_price_list_id
     FROM product_price_tiers ppt
     JOIN products p ON p.id = ppt.product_id
     ${where}
     ORDER BY p.name ASC, p.id ASC, ppt.min_quantity ASC
     ${client ? 'FOR UPDATE OF ppt' : ''}`;
  type Raw = {
    tier_id: string;
    product_id: string;
    product_name: string;
    min_quantity: number;
    price_list_id: string;
    bot_price_list_id: string | null;
  };
  const result = client ? await client.query<Raw>(sql, params) : await query<Raw>(sql, params);
  return result.rows.map((r) => ({
    tierId: r.tier_id,
    productId: r.product_id,
    productName: r.product_name,
    minQuantity: Number(r.min_quantity),
    priceListId: r.price_list_id,
    botPriceListId: r.bot_price_list_id
  }));
}

/** Nombres de listas de precios (cualquier estado) por id. */
export async function findPriceListNames(
  ids: string[],
  client?: PoolClient
): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const sql = 'SELECT id, name FROM price_lists WHERE id = ANY($1::uuid[])';
  const result = client
    ? await client.query<{ id: string; name: string }>(sql, [ids])
    : await query<{ id: string; name: string }>(sql, [ids]);
  return new Map(result.rows.map((r) => [r.id, r.name]));
}

/** Un solo UPDATE para todas las presentaciones; la unicidad diferible permite intercambios. */
export async function applyBotAssignments(
  client: PoolClient,
  updates: Array<{ tierId: string; botPriceListId: string }>
): Promise<void> {
  if (updates.length === 0) return;
  await client.query(
    `UPDATE product_price_tiers ppt
     SET bot_price_list_id = u.bot_price_list_id, updated_at = NOW()
     FROM unnest($1::uuid[], $2::uuid[]) AS u(tier_id, bot_price_list_id)
     WHERE ppt.id = u.tier_id`,
    [updates.map((u) => u.tierId), updates.map((u) => u.botPriceListId)]
  );
}
