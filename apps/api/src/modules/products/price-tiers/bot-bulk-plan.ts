export interface BotAssignTierRow {
  tierId: string;
  productId: string;
  productName: string;
  minQuantity: number;
  priceListId: string;
  botPriceListId: string | null;
}

export interface BotAssignPlan {
  updates: Array<{ tierId: string; botPriceListId: string }>;
  conflicts: Array<{ row: BotAssignTierRow; newBotPriceListId: string }>;
  /** Presentaciones en conflicto que no se cambiaron por elegir `skip`. */
  omitted: number;
  skippedProducts: Array<{ productId: string; productName: string; botPriceListId: string }>;
}

/**
 * Planifica la asignación masiva de listas del bot: mapea "lista web -> lista del bot" sobre las
 * presentaciones. Función pura, sin I/O. Nunca crea presentaciones ni toca la lista web.
 *
 * Por presentación: sin mapeo o destino igual al actual no cambia; sin lista del bot se asigna;
 * con otra lista del bot es un conflicto (se informa siempre; `overwrite` asigna, `skip` omite).
 * Por producto: si el resultado repite una lista del bot no nula, el producto se saltea entero
 * (sin updates ni conflictos) y se informa la lista repetida.
 */
export function planBotAssignment(
  rows: BotAssignTierRow[],
  mappings: ReadonlyMap<string, string>,
  resolution: 'skip' | 'overwrite'
): BotAssignPlan {
  const byProduct = new Map<string, BotAssignTierRow[]>();
  for (const row of rows) {
    const list = byProduct.get(row.productId);
    if (list) list.push(row);
    else byProduct.set(row.productId, [row]);
  }

  const plan: BotAssignPlan = { updates: [], conflicts: [], omitted: 0, skippedProducts: [] };

  for (const productRows of byProduct.values()) {
    const updates: BotAssignPlan['updates'] = [];
    const conflicts: BotAssignPlan['conflicts'] = [];
    let omitted = 0;
    const finalLists: string[] = [];
    let repeated: string | null = null;

    for (const row of productRows) {
      const target = mappings.get(row.priceListId);
      let result = row.botPriceListId;

      if (target !== undefined && target !== row.botPriceListId) {
        if (row.botPriceListId === null) {
          result = target;
          updates.push({ tierId: row.tierId, botPriceListId: target });
        } else {
          conflicts.push({ row, newBotPriceListId: target });
          if (resolution === 'overwrite') {
            result = target;
            updates.push({ tierId: row.tierId, botPriceListId: target });
          } else {
            omitted++;
          }
        }
      }

      if (result !== null) {
        if (finalLists.includes(result) && repeated === null) repeated = result;
        finalLists.push(result);
      }
    }

    if (repeated !== null) {
      const first = productRows[0];
      plan.skippedProducts.push({
        productId: first.productId,
        productName: first.productName,
        botPriceListId: repeated
      });
      continue;
    }

    plan.updates.push(...updates);
    plan.conflicts.push(...conflicts);
    plan.omitted += omitted;
  }

  return plan;
}
