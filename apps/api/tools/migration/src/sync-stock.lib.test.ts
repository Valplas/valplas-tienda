import { describe, expect, it } from 'bun:test';
import { planStockSync } from './sync-stock.lib.ts';

const product = (id: string, stock: number, reserved_stock = 0) => ({ id, stock, reserved_stock });

describe('planStockSync', () => {
  it('updates only the products whose stock differs from the CRM', () => {
    const plan = planStockSync(
      [
        { ProductID: 'a', Quantity: 5 },
        { ProductID: 'b', Quantity: 3 }
      ],
      [product('a', 5), product('b', 7)]
    );

    expect(plan.updates).toEqual([{ id: 'b', stock: 3, previous: 7 }]);
    expect(plan.unchanged).toBe(1);
  });

  it('clamps a negative CRM quantity to zero, which the store requires', () => {
    const plan = planStockSync([{ ProductID: 'a', Quantity: -2 }], [product('a', 4)]);

    expect(plan.updates).toEqual([{ id: 'a', stock: 0, previous: 4 }]);
  });

  it('skips a product whose new stock would fall below its reserved stock', () => {
    const plan = planStockSync([{ ProductID: 'a', Quantity: 1 }], [product('a', 10, 3)]);

    expect(plan.updates).toEqual([]);
    expect(plan.belowReserved).toEqual([{ id: 'a', stock: 1, reserved: 3 }]);
  });

  it('reports CRM products the store does not have and ignores store-only products', () => {
    const plan = planStockSync(
      [{ ProductID: 'crm-only', Quantity: 1 }],
      [product('store-only', 9)]
    );

    expect(plan.missingInTarget).toEqual(['crm-only']);
    expect(plan.targetOnly).toBe(1);
    expect(plan.updates).toEqual([]);
  });

  it('accepts quantities that pg returns as text', () => {
    const plan = planStockSync(
      [{ ProductID: 'a', Quantity: '6' as unknown as number }],
      [product('a', 2)]
    );

    expect(plan.updates).toEqual([{ id: 'a', stock: 6, previous: 2 }]);
  });
});
