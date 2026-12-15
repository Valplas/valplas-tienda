import { AppError } from '../../../shared/middleware/error.middleware.js';
import type { PoolClient } from 'pg';
import { query, transaction } from '../../../infrastructure/database/client.js';
import * as repository from './price-tier.repository.js';
import { planBotAssignment, type BotAssignPlan } from './bot-bulk-plan.js';
import type {
  ProductPriceTier,
  ProductPriceTierInput,
  BulkPreviewRequest,
  BulkPreviewResult,
  BulkConfirmRequest,
  BulkConfirmResult,
  BotBulkPreviewRequest,
  BotBulkPreviewResult,
  BotBulkConfirmRequest,
  BotBulkConfirmResult,
  BotBulkSkippedProduct
} from './price-tier.types.js';

export async function getTiersByProduct(productId: string): Promise<ProductPriceTier[]> {
  await assertProductExists(productId);
  return repository.findTiersByProductId(productId);
}

export async function replaceProductTiers(
  productId: string,
  tiers: ProductPriceTierInput[]
): Promise<ProductPriceTier[]> {
  validateTiersInput(tiers);

  await transaction(async (client) => {
    // Serializa PUTs concurrentes del mismo producto: el bloqueo de las filas de tiers no alcanza
    // (en READ COMMITTED el segundo lee vacío tras el DELETE+INSERT del primero)
    const locked = await client.query<{ id: string }>(
      `SELECT id FROM products
       WHERE id = $1 AND is_active = true AND deleted_at IS NULL
       FOR NO KEY UPDATE`,
      [productId]
    );
    if (!locked.rows[0]) {
      throw new AppError('PRODUCT_NOT_FOUND', 'Producto no encontrado', 404);
    }

    const current = new Map(
      (await repository.findTierListsForUpdate(client, productId)).map((t) => [t.minQuantity, t])
    );

    // botPriceListId ausente = conservar la de esa cantidad; null = sin lista del bot
    const resolved = tiers.map((t) => ({
      priceListId: t.priceListId,
      minQuantity: t.minQuantity,
      label: t.label ?? null,
      botPriceListId:
        t.botPriceListId === undefined
          ? (current.get(t.minQuantity)?.botPriceListId ?? null)
          : t.botPriceListId
    }));

    const botIds = resolved.map((t) => t.botPriceListId).filter((id): id is string => !!id);
    if (new Set(botIds).size !== botIds.length) {
      throw new AppError(
        'DUPLICATE_BOT_PRICE_LIST',
        'No puede haber dos presentaciones con la misma lista del bot',
        400
      );
    }

    // Solo las listas que cambian en su columna deben estar activas
    const changed: string[] = [];
    for (const t of resolved) {
      const before = current.get(t.minQuantity);
      if (before?.priceListId !== t.priceListId) changed.push(t.priceListId);
      if (t.botPriceListId && before?.botPriceListId !== t.botPriceListId) {
        changed.push(t.botPriceListId);
      }
    }
    if (changed.length > 0) await assertPriceListsExist(changed, client);

    await repository.replaceProductTiers(client, productId, resolved);
  });

  return repository.findTiersByProductId(productId);
}

export async function bulkPreview(req: BulkPreviewRequest): Promise<BulkPreviewResult> {
  validateTiersInput(req.tiers);
  assertFilterValid(req.filter);
  await assertPriceListsExist(req.tiers.map((t) => t.priceListId));
  return repository.bulkPreview(req.tiers, req.filter);
}

export async function bulkConfirm(req: BulkConfirmRequest): Promise<BulkConfirmResult> {
  validateTiersInput(req.tiers);
  assertFilterValid(req.filter);
  await assertPriceListsExist(req.tiers.map((t) => t.priceListId));
  return repository.bulkConfirm(req.tiers, req.filter, req.conflictResolution);
}

export async function botBulkPreview(req: BotBulkPreviewRequest): Promise<BotBulkPreviewResult> {
  assertFilterValid(req.filter);
  await assertMappingListsExist(req);

  const rows = await repository.findTiersForBotAssignment(req.filter);
  const mappings = toMappingMap(req);
  const skipPlan = planBotAssignment(rows, mappings, 'skip');
  const overwritePlan = planBotAssignment(rows, mappings, 'overwrite');

  // Un conflicto puede existir solo en una de las dos opciones (el choque depende de la resolución)
  const conflictByTier = new Map<string, BotAssignPlan['conflicts'][number]>();
  for (const c of [...overwritePlan.conflicts, ...skipPlan.conflicts]) {
    if (!conflictByTier.has(c.row.tierId)) conflictByTier.set(c.row.tierId, c);
  }
  const conflicts = [...conflictByTier.values()];

  const names = await repository.findPriceListNames([
    ...new Set([
      ...conflicts
        .flatMap((c) => [c.row.botPriceListId, c.newBotPriceListId])
        .filter((id): id is string => id !== null),
      ...skipPlan.skippedProducts.map((s) => s.botPriceListId),
      ...overwritePlan.skippedProducts.map((s) => s.botPriceListId)
    ])
  ]);

  return {
    toAssign: { skip: skipPlan.updates.length, overwrite: overwritePlan.updates.length },
    conflicts: conflicts.map((c) => ({
      productId: c.row.productId,
      productName: c.row.productName,
      minQuantity: c.row.minQuantity,
      currentBotPriceListName: names.get(c.row.botPriceListId ?? '') ?? c.row.botPriceListId ?? '',
      newBotPriceListName: names.get(c.newBotPriceListId) ?? c.newBotPriceListId
    })),
    skippedProducts: {
      skip: toSkippedProducts(skipPlan, names),
      overwrite: toSkippedProducts(overwritePlan, names)
    }
  };
}

export async function botBulkConfirm(req: BotBulkConfirmRequest): Promise<BotBulkConfirmResult> {
  assertFilterValid(req.filter);
  const mappings = toMappingMap(req);

  return transaction(async (client) => {
    // Dentro de la transacción: una lista desactivada entre el chequeo y la escritura no se asigna
    await assertMappingListsExist(req, client);
    // Primero los productos y después los tiers: mismo orden que el PUT por producto
    await repository.lockFilteredProducts(client, req.filter);
    const rows = await repository.findTiersForBotAssignment(req.filter, client);
    const result = planBotAssignment(rows, mappings, req.conflictResolution);
    await repository.applyBotAssignments(client, result.updates);
    // Los nombres también antes del commit: un fallo acá no deja la asignación guardada con un 500
    const names = await repository.findPriceListNames(
      [...new Set(result.skippedProducts.map((s) => s.botPriceListId))],
      client
    );
    return {
      assigned: result.updates.length,
      omitted: result.omitted,
      skippedProducts: toSkippedProducts(result, names)
    };
  });
}

// ── Helpers ────────────────────────────────────────────────────────────────

async function assertProductExists(productId: string): Promise<void> {
  const result = await query<{ id: string }>(
    'SELECT id FROM products WHERE id = $1 AND is_active = true AND deleted_at IS NULL',
    [productId]
  );
  if (!result.rows[0]) {
    throw new AppError('PRODUCT_NOT_FOUND', 'Producto no encontrado', 404);
  }
}

async function assertPriceListsExist(priceListIds: string[], client?: PoolClient): Promise<void> {
  const unique = [...new Set(priceListIds)];
  const sql =
    'SELECT id FROM price_lists WHERE id = ANY($1) AND is_active = true AND deleted_at IS NULL';
  const result = client
    ? await client.query<{ id: string }>(sql, [unique])
    : await query<{ id: string }>(sql, [unique]);
  if (result.rows.length !== unique.length) {
    throw new AppError(
      'PRICE_LIST_NOT_FOUND',
      'Una o más listas de precios no existen o están inactivas',
      400
    );
  }
}

function validateTiersInput(tiers: ProductPriceTierInput[]): void {
  if (tiers.length === 0) {
    throw new AppError('VALIDATION_ERROR', 'Debe especificar al menos un tier', 400);
  }

  const minQuantities = tiers.map((t) => t.minQuantity);
  const hasUnit = minQuantities.includes(1);
  if (!hasUnit) {
    throw new AppError(
      'VALIDATION_ERROR',
      'Debe existir al menos un tier con min_quantity = 1 (unidad)',
      400
    );
  }

  const unique = new Set(minQuantities);
  if (unique.size !== minQuantities.length) {
    throw new AppError(
      'VALIDATION_ERROR',
      'No puede haber dos tiers con la misma cantidad mínima',
      400
    );
  }

  for (const tier of tiers) {
    if (tier.minQuantity < 1) {
      throw new AppError('VALIDATION_ERROR', 'min_quantity debe ser mayor o igual a 1', 400);
    }
  }
}

function assertFilterValid(filter: BulkPreviewRequest['filter']): void {
  const keys = ['all', 'categoryId', 'brandId'].filter(
    (k) => filter[k as keyof typeof filter] !== undefined
  );
  if (keys.length === 0) {
    throw new AppError(
      'VALIDATION_ERROR',
      'Debe especificar un filtro: all, categoryId o brandId',
      400
    );
  }
}

async function assertMappingListsExist(
  req: BotBulkPreviewRequest,
  client?: PoolClient
): Promise<void> {
  await assertPriceListsExist(
    req.mappings.flatMap((m) => [m.webPriceListId, m.botPriceListId]),
    client
  );
}

function toMappingMap(req: BotBulkPreviewRequest): Map<string, string> {
  return new Map(req.mappings.map((m) => [m.webPriceListId, m.botPriceListId]));
}

function toSkippedProducts(
  plan: BotAssignPlan,
  names: Map<string, string>
): BotBulkSkippedProduct[] {
  return plan.skippedProducts.map((s) => ({
    productId: s.productId,
    productName: s.productName,
    botPriceListName: names.get(s.botPriceListId) ?? s.botPriceListId
  }));
}
