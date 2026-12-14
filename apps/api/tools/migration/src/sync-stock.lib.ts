/**
 * Lógica pura de sync-stock.ts: compara el stock de Valplas Gestión (Products.Quantity) con el
 * de la tienda (products.stock) y decide qué actualizar. Sin I/O para poder testearla.
 */

export interface CrmStock {
  ProductID: string;
  Quantity: number;
}

export interface TargetStock {
  id: string;
  stock: number;
  reserved_stock: number;
}

export interface StockPlan {
  updates: Array<{ id: string; stock: number; previous: number }>;
  unchanged: number;
  /** El stock nuevo quedaría por debajo de lo reservado por pedidos abiertos de la tienda. */
  belowReserved: Array<{ id: string; stock: number; reserved: number }>;
  /** Productos del CRM que la tienda no tiene: no se crean acá. */
  missingInTarget: string[];
  /** Productos de la tienda que el CRM no tiene: no se tocan. */
  targetOnly: number;
}

export function planStockSync(crm: CrmStock[], target: TargetStock[]): StockPlan {
  const byId = new Map(target.map((p) => [p.id, p]));
  const crmIds = new Set(crm.map((p) => p.ProductID));
  const plan: StockPlan = {
    updates: [],
    unchanged: 0,
    belowReserved: [],
    missingInTarget: [],
    targetOnly: target.filter((p) => !crmIds.has(p.id)).length
  };

  for (const row of crm) {
    const current = byId.get(row.ProductID);
    if (!current) {
      plan.missingInTarget.push(row.ProductID);
      continue;
    }
    // La tienda exige stock >= 0 y reserved_stock <= stock
    const stock = Math.max(Math.trunc(Number(row.Quantity) || 0), 0);
    if (stock === current.stock) {
      plan.unchanged++;
    } else if (stock < current.reserved_stock) {
      plan.belowReserved.push({ id: current.id, stock, reserved: current.reserved_stock });
    } else {
      plan.updates.push({ id: current.id, stock, previous: current.stock });
    }
  }
  return plan;
}
