/**
 * Sincroniza el stock de Valplas Gestión (Products.Quantity) con la tienda (products.stock),
 * por id de producto. Solo cambia `stock`: no crea productos ni toca precios, nombres ni
 * reserved_stock. Los productos que solo existen en la tienda quedan como están.
 *
 * Uso (desde tools/migration, ver sync-db.ts para apuntar a dev):
 *   bun run sync:stock                                  # dry-run: muestra el plan, no escribe
 *   bun run sync:stock --rehearse                       # escribe y hace ROLLBACK
 *   bun run sync:stock --apply --confirm-target=<ref>   # escribe
 *
 * - Sin session_replication_role: corren los triggers de products (updated_at y la versión de
 *   catálogo, así el bot invalida su caché) y los CHECK (stock >= 0, reserved_stock <= stock).
 * - Si el stock de Gestión queda por debajo de lo reservado por pedidos abiertos de la tienda,
 *   ese producto no se toca y se reporta.
 * - Bloquea las filas de products (FOR UPDATE) mientras escribe: una compra concurrente en la
 *   tienda espera en vez de reservar sobre un stock a punto de cambiar.
 */
import pg from 'pg';
import { APPLY, REHEARSE, connect, resolveDatabases, sslConfig } from './sync-db.ts';
import { planStockSync, type StockPlan, type TargetStock } from './sync-stock.lib.ts';

interface CrmProductStock {
  ProductID: string;
  Quantity: number;
  Name: string | null;
  IsDeleted: boolean;
}

async function loadTarget(target: pg.Client, lock: boolean): Promise<TargetStock[]> {
  const { rows } = await target.query<TargetStock>(
    `SELECT id::text, stock, reserved_stock FROM products${lock ? ' FOR UPDATE' : ''}`
  );
  return rows;
}

function printPlan(plan: StockPlan, crm: Map<string, CrmProductStock>, names: Map<string, string>) {
  console.log(`\nStock a actualizar:  ${plan.updates.length}`);
  console.log(`Ya iguales:          ${plan.unchanged}`);
  console.log(`Solo en la tienda (no se tocan): ${plan.targetOnly}`);
  const label = (id: string) => names.get(id) ?? crm.get(id)?.Name ?? id;
  for (const u of [...plan.updates]
    .sort((a, b) => Math.abs(b.stock - b.previous) - Math.abs(a.stock - a.previous))
    .slice(0, 10)) {
    console.log(`   ${label(u.id)}: ${u.previous} → ${u.stock}`);
  }
  if (plan.missingInTarget.length > 0) {
    console.log(
      `⚠️  En Gestión pero no en la tienda (no se crean): ${plan.missingInTarget.length}`
    );
    for (const id of plan.missingInTarget.slice(0, 10)) {
      const p = crm.get(id);
      console.log(
        `   ${p?.Name ?? id}${p?.IsDeleted ? ' (borrado en Gestión)' : ''}: ${p?.Quantity}`
      );
    }
  }
  if (plan.belowReserved.length > 0) {
    console.log(`⚠️  Quedarían bajo lo reservado (no se tocan): ${plan.belowReserved.length}`);
    for (const b of plan.belowReserved.slice(0, 10)) {
      console.log(`   ${label(b.id)}: Gestión ${b.stock}, reservado ${b.reserved}`);
    }
  }
}

async function main(): Promise<void> {
  const { sourceUrl, targetUrl, applyCommand } = resolveDatabases('sync:stock');
  const ssl = sslConfig();
  const source = await connect(sourceUrl, ssl);
  const target = await connect(targetUrl, ssl);
  let targetInTransaction = false;

  try {
    await source.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const { rows: crmRows } = await source.query<CrmProductStock>(
      'SELECT "ProductID"::text AS "ProductID", "Quantity", "Name", "IsDeleted" FROM "Products"'
    );
    const crm = new Map(crmRows.map((p) => [p.ProductID, p]));

    const writing = APPLY || REHEARSE;
    if (writing) {
      await target.query('BEGIN');
      targetInTransaction = true;
      await target.query("SET LOCAL lock_timeout = '15s'");
      await target.query("SET LOCAL statement_timeout = '5min'");
    } else {
      await target.query('BEGIN READ ONLY');
    }

    const plan = planStockSync(crmRows, await loadTarget(target, writing));
    const { rows: nameRows } = await target.query<{ id: string; name: string }>(
      'SELECT id::text, name FROM products WHERE id = ANY($1::uuid[])',
      [[...plan.updates.map((u) => u.id), ...plan.belowReserved.map((b) => b.id)]]
    );
    printPlan(plan, crm, new Map(nameRows.map((r) => [r.id, r.name])));

    if (!writing) {
      console.log(`\nDry-run terminado. Para escribir:\n  ${applyCommand}`);
      return;
    }

    const { rowCount } = await target.query(
      `UPDATE products p SET stock = v.stock
       FROM json_to_recordset($1::json) AS v(id uuid, stock integer)
       WHERE p.id = v.id`,
      [JSON.stringify(plan.updates.map(({ id, stock }) => ({ id, stock })))]
    );
    if (rowCount !== plan.updates.length) {
      throw new Error(`Se actualizaron ${rowCount} productos de ${plan.updates.length}.`);
    }

    // Re-planificar contra el resultado: no debería quedar nada distinto
    const after = planStockSync(crmRows, await loadTarget(target, false));
    if (after.updates.length > 0) {
      throw new Error(`Después de escribir siguen ${after.updates.length} productos distintos.`);
    }
    console.log(
      `\n  ✓ products.stock: ${rowCount} actualizados; ${after.unchanged} iguales a Gestión`
    );

    if (REHEARSE) {
      await target.query('ROLLBACK');
      targetInTransaction = false;
      console.log(`\n✅ Ensayo OK. ROLLBACK: la tienda no cambió.\nPara escribir: ${applyCommand}`);
      return;
    }
    await target.query('COMMIT');
    targetInTransaction = false;
    console.log('\n✅ Stock de Gestión sincronizado.');
  } finally {
    if (targetInTransaction) {
      await target.query('ROLLBACK').catch(() => undefined);
      console.error('↩️  ROLLBACK: la tienda quedó como estaba.');
    } else {
      await target.query('ROLLBACK').catch(() => undefined);
    }
    await source.query('ROLLBACK').catch(() => undefined);
    await Promise.all([source.end(), target.end()]);
  }
}

main().catch((error: unknown) => {
  console.error('❌ Error sincronizando stock:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
