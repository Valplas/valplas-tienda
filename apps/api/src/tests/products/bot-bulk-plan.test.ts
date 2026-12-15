import { describe, it, expect } from 'vitest';
import {
  planBotAssignment,
  type BotAssignTierRow
} from '../../modules/products/price-tiers/bot-bulk-plan.js';

const A = 'list-A';
const B = 'list-B';
const X = 'bot-X';
const Y = 'bot-Y';
const D = 'bot-D';

let n = 0;
function row(
  productId: string,
  minQuantity: number,
  priceListId: string,
  botPriceListId: string | null
): BotAssignTierRow {
  return {
    tierId: `tier-${++n}`,
    productId,
    productName: `Producto ${productId}`,
    minQuantity,
    priceListId,
    botPriceListId
  };
}

describe('planBotAssignment', () => {
  it('asigna bultos de distinto tamaño con una sola fila', () => {
    const rows = [row('p1', 1, B, null), row('p1', 10, A, null), row('p2', 20, A, null)];
    const plan = planBotAssignment(rows, new Map([[A, D]]), 'skip');
    expect(plan.updates).toEqual([
      { tierId: rows[1].tierId, botPriceListId: D },
      { tierId: rows[2].tierId, botPriceListId: D }
    ]);
    expect(plan.conflicts).toEqual([]);
    expect(plan.omitted).toBe(0);
  });

  it('dos listas web pueden ir a la misma lista del bot si no chocan', () => {
    const rows = [row('p1', 1, A, null), row('p2', 1, B, null)];
    const plan = planBotAssignment(
      rows,
      new Map([
        [A, D],
        [B, D]
      ]),
      'skip'
    );
    expect(plan.updates).toHaveLength(2);
    expect(plan.skippedProducts).toEqual([]);
  });

  it('conflicto: skip omite, overwrite asigna; ambos lo informan', () => {
    const rows = [row('p1', 1, A, X)];
    const skip = planBotAssignment(rows, new Map([[A, D]]), 'skip');
    expect(skip.updates).toEqual([]);
    expect(skip.omitted).toBe(1);
    expect(skip.conflicts).toEqual([{ row: rows[0], newBotPriceListId: D }]);

    const over = planBotAssignment(rows, new Map([[A, D]]), 'overwrite');
    expect(over.updates).toEqual([{ tierId: rows[0].tierId, botPriceListId: D }]);
    expect(over.omitted).toBe(0);
    expect(over.conflicts).toEqual([{ row: rows[0], newBotPriceListId: D }]);
  });

  it('intercambio: A→Y y B→X sobre bots X e Y es válido con overwrite', () => {
    const rows = [row('p1', 1, A, X), row('p1', 10, B, Y)];
    const plan = planBotAssignment(
      rows,
      new Map([
        [A, Y],
        [B, X]
      ]),
      'overwrite'
    );
    expect(plan.updates).toEqual([
      { tierId: rows[0].tierId, botPriceListId: Y },
      { tierId: rows[1].tierId, botPriceListId: X }
    ]);
    expect(plan.skippedProducts).toEqual([]);
  });

  it('choque: el producto se saltea entero e informa la lista repetida', () => {
    const rows = [row('p1', 1, A, null), row('p1', 10, B, null), row('p2', 1, A, null)];
    const plan = planBotAssignment(
      rows,
      new Map([
        [A, D],
        [B, D]
      ]),
      'overwrite'
    );
    expect(plan.skippedProducts).toEqual([
      { productId: 'p1', productName: 'Producto p1', botPriceListId: D }
    ]);
    expect(plan.updates).toEqual([{ tierId: rows[2].tierId, botPriceListId: D }]);
  });

  it('choque contra una presentación no mapeada que ya tiene esa lista', () => {
    const rows = [row('p1', 1, A, null), row('p1', 10, B, D)];
    const plan = planBotAssignment(rows, new Map([[A, D]]), 'skip');
    expect(plan.updates).toEqual([]);
    expect(plan.skippedProducts).toEqual([
      { productId: 'p1', productName: 'Producto p1', botPriceListId: D }
    ]);
  });

  it('volver a copiar sobre listas ya copiadas: 0 updates, 0 conflictos', () => {
    const rows = [row('p1', 1, A, D), row('p1', 10, B, Y)];
    const plan = planBotAssignment(
      rows,
      new Map([
        [A, D],
        [B, Y]
      ]),
      'overwrite'
    );
    expect(plan).toEqual({ updates: [], conflicts: [], omitted: 0, skippedProducts: [] });
  });
});
