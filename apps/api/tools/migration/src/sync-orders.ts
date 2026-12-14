/**
 * Sincroniza los pedidos de Valplas Gestión (CRM, SOURCE_DB_URL) con la tienda (TARGET_DB_URL):
 * inserta los pedidos nuevos, actualiza los que cambiaron en el CRM (cabecera o ítems) y deja
 * igual el resto. Crea antes los clientes y productos que esos pedidos necesitan y la tienda no
 * tiene; nunca modifica clientes ni productos existentes.
 *
 * Uso (desde tools/migration):
 *   bun run sync:orders                                  # dry-run: muestra el plan, no escribe
 *   bun run sync:orders --rehearse                       # escribe todo y hace ROLLBACK
 *   bun run sync:orders --apply --confirm-target=<ref>   # escribe
 *
 * OJO: TARGET_DB_URL del .env puede ser PROD. Para apuntar a otra base, pasarla por entorno
 * (gana sobre el .env):  TARGET_DB_URL=postgresql://... bun run sync:orders
 * El dry-run muestra el ref del destino y --apply exige confirmarlo.
 *
 * - Todo en una transacción con session_replication_role = replica: no corren triggers (reserva
 *   y descuento de stock, outbox de webhooks del bot, updated_at, subtotal: se calcula acá). Son
 *   pedidos históricos: no deben mover stock.
 * - Antes del COMMIT verifica FKs y vuelve a planificar contra el resultado: si quedara algo por
 *   sincronizar, aborta y hace ROLLBACK.
 * - Pedidos borrados en el CRM no se borran de la tienda (solo se reporta cuántos hay).
 *
 * TLS: DATABASE_CA_CERT_FILE (CA de Supabase, p. ej. ../../prod-ca-2021.crt) o --insecure-tls.
 */
import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import pg from 'pg';
import { APPLY, REHEARSE, connect, resolveDatabases, sslConfig } from './sync-db.ts';
import {
  itemSignature,
  mapClient,
  mapProduct,
  planSync,
  type CrmClient,
  type CrmItem,
  type CrmOrder,
  type CrmProduct,
  type MappedItem,
  type PlanInput,
  type SyncPlan,
  type TargetOrder
} from './sync-orders.lib.ts';

const CHUNK_SIZE = 2000;

const __dirname = dirname(fileURLToPath(import.meta.url));

async function loadCrm(source: pg.Client) {
  const { rows: orders } = await source.query<CrmOrder>(
    `SELECT "OrderID"::text AS "OrderID", "ClientID"::text AS "ClientID", "OrderNumber",
            "OrderStatus", "OrderDate", "RealDeliveryDate",
            "Amount"::text AS "Amount", "TotalAmount"::text AS "TotalAmount", "Address"
     FROM "Orders" WHERE NOT "IsDeleted" ORDER BY "OrderDate"`
  );
  const { rows: items } = await source.query<CrmItem>(
    `SELECT op."OrderID"::text AS "OrderID", op."ProductID"::text AS "ProductID", op."Quantity",
            op."UnitaryPrice"::text AS "UnitaryPrice", op."CostPrice"::text AS "CostPrice",
            op."ListPriceID"::text AS "ListPriceID",
            p."Name" AS "ProductName", p."Code" AS "ProductCode"
     FROM "OrderProducts" op
     JOIN "Orders" o ON o."OrderID" = op."OrderID"
     LEFT JOIN "Products" p ON p."ProductID" = op."ProductID"
     WHERE NOT o."IsDeleted"`
  );
  const { rows: deleted } = await source.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM "Orders" WHERE "IsDeleted"'
  );
  return { orders, items, deletedCount: deleted[0].n };
}

async function loadTarget(target: pg.Client, crmOrderIds: string[]): Promise<PlanInput['target']> {
  const { rows: orders } = await target.query<TargetOrder>(
    `SELECT id::text, user_id::text, order_number, status::text, subtotal::text,
            shipping_cost::text, total::text, shipping_street, delivered_at, sales_channel::text
     FROM orders`
  );
  const { rows: items } = await target.query<MappedItem & { order_id: string }>(
    `SELECT order_id::text, product_id::text, quantity, unit_price::text,
            cost_price_snapshot::text, price_list_id::text
     FROM order_items WHERE order_id = ANY($1::uuid[])`,
    [crmOrderIds]
  );
  const ids = async (sql: string) =>
    new Set((await target.query<{ id: string }>(sql)).rows.map((r) => r.id));

  const itemsByOrder = new Map<string, MappedItem[]>();
  for (const item of items) {
    const list = itemsByOrder.get(item.order_id) ?? [];
    list.push(item);
    itemsByOrder.set(item.order_id, list);
  }

  return {
    orders: new Map(orders.map((o) => [o.id, o])),
    orderNumbers: new Map(orders.map((o) => [o.order_number, o.id])),
    itemSignatures: new Map([...itemsByOrder].map(([id, list]) => [id, itemSignature(list)])),
    userIds: await ids('SELECT id::text AS id FROM users'),
    productIds: await ids('SELECT id::text AS id FROM products'),
    priceListIds: await ids('SELECT id::text AS id FROM price_lists')
  };
}

/** Inserta filas JSON en lotes con json_populate_recordset; devuelve cuántas insertó. */
async function insertJson(
  client: pg.Client,
  sql: (param: string) => string,
  rows: object[]
): Promise<number> {
  let inserted = 0;
  for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
    const result = await client.query(sql('$1::json'), [
      JSON.stringify(rows.slice(i, i + CHUNK_SIZE))
    ]);
    inserted += result.rowCount ?? 0;
  }
  return inserted;
}

/** Con replica no se chequean FKs al insertar: se verifican todas antes del COMMIT. */
async function findDanglingForeignKeys(client: pg.Client): Promise<string[]> {
  const { rows: fks } = await client.query<{
    name: string;
    child: string;
    child_col: string;
    parent: string;
    parent_col: string;
  }>(
    `SELECT c.conname AS name, c.conrelid::regclass::text AS child, a.attname AS child_col,
            c.confrelid::regclass::text AS parent, af.attname AS parent_col
     FROM pg_constraint c
     JOIN pg_namespace n ON n.oid = c.connamespace
     JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
     JOIN pg_attribute af ON af.attrelid = c.confrelid AND af.attnum = c.confkey[1]
     WHERE c.contype = 'f' AND n.nspname = 'public' AND cardinality(c.conkey) = 1`
  );
  const dangling: string[] = [];
  for (const fk of fks) {
    const { rows } = await client.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM ${fk.child} ch
       WHERE ch."${fk.child_col}" IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM ${fk.parent} p WHERE p."${fk.parent_col}" = ch."${fk.child_col}")`
    );
    if (rows[0].n > 0)
      dangling.push(`${fk.name}: ${rows[0].n} filas de ${fk.child}.${fk.child_col}`);
  }
  return dangling;
}

function printPlan(plan: SyncPlan, crmCount: number, deletedCount: number) {
  console.log(
    `\nPedidos vivos en Gestión: ${crmCount} (borrados en Gestión, no se tocan: ${deletedCount})`
  );
  console.log(`  nuevos a insertar:     ${plan.inserted}`);
  console.log(`  cambiados a actualizar: ${plan.updated}  ${JSON.stringify(plan.changedFields)}`);
  console.log(`  iguales (no se tocan): ${plan.unchanged}`);
  console.log(
    `  ítems a escribir:      ${plan.items.length} (pedidos con ítems reemplazados: ${plan.replaceItemsFor.length})`
  );
  console.log(`  clientes a crear:      ${plan.missingClientIds.length}`);
  console.log(`  productos a crear:     ${plan.missingProductIds.length}`);
  if (plan.skipped.length > 0) {
    console.log(`  ⚠️  pedidos salteados: ${plan.skipped.length}`);
    for (const s of plan.skipped.slice(0, 20)) console.log(`     ${s.orderNumber}: ${s.reason}`);
  }
  if (plan.skippedItems.length > 0) {
    const reasons = new Map<string, number>();
    for (const s of plan.skippedItems) {
      const key = s.reason.replace(/[0-9a-f-]{36}/, '<id>');
      reasons.set(key, (reasons.get(key) ?? 0) + 1);
    }
    console.log(
      `  ⚠️  ítems salteados: ${plan.skippedItems.length} ${JSON.stringify(Object.fromEntries(reasons))}`
    );
  }
}

async function main(): Promise<void> {
  const { sourceUrl, targetUrl, applyCommand } = resolveDatabases('sync:orders');

  const brandMapping: Record<string, string> = JSON.parse(
    readFileSync(join(__dirname, '../brand-mapping.json'), 'utf8')
  );
  const { general: categoryId } = JSON.parse(
    readFileSync(join(__dirname, '../category-id.json'), 'utf8')
  ) as { general: string };

  const ssl = sslConfig();
  const source = await connect(sourceUrl, ssl);
  const target = await connect(targetUrl, ssl);
  let targetInTransaction = false;

  try {
    await source.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const crm = await loadCrm(source);
    const crmOrderIds = crm.orders.map((o) => o.OrderID);

    // En apply/ensayo todo (lectura incluida) dentro de la transacción de escritura
    if (APPLY || REHEARSE) {
      await target.query('BEGIN');
      targetInTransaction = true;
      await target.query("SET LOCAL lock_timeout = '15s'");
      await target.query("SET LOCAL statement_timeout = '5min'");
    } else {
      await target.query('BEGIN READ ONLY');
    }

    const targetState = await loadTarget(target, crmOrderIds);
    const plan = planSync({ crmOrders: crm.orders, crmItems: crm.items, target: targetState });
    printPlan(plan, crm.orders.length, crm.deletedCount);

    const { rows: category } = await target.query('SELECT 1 FROM categories WHERE id = $1', [
      categoryId
    ]);
    if (category.length === 0)
      throw new Error(`La categoría General (${categoryId}) no existe en el destino.`);

    // Clientes y productos faltantes, desde el CRM
    const { rows: crmClients } = await source.query<CrmClient>(
      `SELECT "ClientID"::text AS "ClientID", "ClientName", "ClientSurname", "ClientEmail",
              "ClientPhone", "ClientAddress", "ClientLocality", "IsDeleted", "ClientDate"
       FROM "Clients" WHERE "ClientID"::text = ANY($1)`,
      [plan.missingClientIds]
    );
    const { rows: crmProducts } = await source.query<CrmProduct>(
      `SELECT "ProductID"::text AS "ProductID", "Name", "Description", "Manufacturer", "Code",
              "CostPrice"::text AS "CostPrice", "Quantity", "IsDeleted",
              "WeightKg"::text AS "WeightKg", "Width"::text AS "Width", "Long"::text AS "Long",
              "Height"::text AS "Height", "Origin"
       FROM "Products" WHERE "ProductID"::text = ANY($1)`,
      [plan.missingProductIds]
    );
    if (crmClients.length !== plan.missingClientIds.length) {
      throw new Error(
        `Faltan clientes en Gestión: ${plan.missingClientIds.length - crmClients.length}.`
      );
    }
    if (crmProducts.length !== plan.missingProductIds.length) {
      throw new Error(
        `Faltan productos en Gestión: ${plan.missingProductIds.length - crmProducts.length}.`
      );
    }

    const now = new Date().toISOString();
    const { rows: usedUsers } = await target.query<{
      username: string;
      email: string;
      phone: string | null;
    }>('SELECT username, lower(email) AS email, phone FROM users');
    const clientCtx = {
      usedUsernames: new Set(usedUsers.map((u) => u.username)),
      usedEmails: new Set(usedUsers.map((u) => u.email)),
      usedPhones: new Set(usedUsers.flatMap((u) => (u.phone ? [u.phone] : []))),
      now
    };
    const clients = crmClients.map((c) => mapClient(c, clientCtx));

    const { rows: usedProducts } = await target.query<{ sku: string; slug: string }>(
      'SELECT sku, slug FROM products'
    );
    const productCtx = {
      categoryId,
      brandMapping,
      usedSlugs: new Set(usedProducts.map((p) => p.slug)),
      usedSkus: new Set(usedProducts.map((p) => p.sku)),
      now
    };
    const products = crmProducts.map((p) => mapProduct(p, productCtx));
    const newProductsActive = products.filter((p) => p.is_active).length;
    console.log(
      `  (productos: ${newProductsActive} activos, ${products.length - newProductsActive} borrados en Gestión → se crean borrados)`
    );
    console.log(`  (clientes con dirección: ${clients.filter((c) => c.address).length})`);

    if (!APPLY && !REHEARSE) {
      console.log(`\nDry-run terminado. Para escribir:\n  ${applyCommand}`);
      return;
    }

    // Sin triggers ni chequeo de FKs durante la carga (se verifican al final)
    await target.query('SET LOCAL session_replication_role = replica');

    const users = await insertJson(
      target,
      (p) => `INSERT INTO users (id, email, username, first_name, last_name, phone, password_hash,
                role, is_active, email_verified, created_at, deleted_at, is_legacy, signup_channel)
              SELECT id, email, username, first_name, last_name, phone, password_hash,
                role, is_active, email_verified, created_at, deleted_at, is_legacy, signup_channel
              FROM json_populate_recordset(NULL::users, ${p})`,
      clients.map((c) => c.user)
    );
    const addresses = await insertJson(
      target,
      (p) => `INSERT INTO user_addresses (user_id, street, street_number, notes, city, province,
                postcode, is_default, is_active, created_at)
              SELECT user_id, street, street_number, notes, city, province,
                postcode, is_default, is_active, created_at
              FROM json_populate_recordset(NULL::user_addresses, ${p})`,
      clients.flatMap((c) => (c.address ? [c.address] : []))
    );
    const insertedProducts = await insertJson(
      target,
      (p) => `INSERT INTO products (id, sku, name, slug, description, category_id, brand_id,
                cost_price, stock, is_active, deleted_at, weight, width, length, height, origin)
              SELECT id, sku, name, slug, description, category_id, brand_id,
                cost_price, stock, is_active, deleted_at, weight, width, length, height, origin
              FROM json_populate_recordset(NULL::products, ${p})`,
      products
    );
    const upserted = await insertJson(
      target,
      (p) => `INSERT INTO orders (id, user_id, order_number, status, subtotal, shipping_cost, total,
                shipping_street, shipping_street_number, shipping_city, shipping_province,
                shipping_postcode, payment_method, delivered_at, created_at, sales_channel)
              SELECT id, user_id, order_number, status, subtotal, shipping_cost, total,
                shipping_street, 'S/N', 'Buenos Aires', 'Buenos Aires', '0000', 'cash',
                delivered_at, created_at, 'legacy'
              FROM json_populate_recordset(NULL::orders, ${p})
              ON CONFLICT (id) DO UPDATE SET
                user_id = EXCLUDED.user_id,
                order_number = EXCLUDED.order_number,
                status = EXCLUDED.status,
                subtotal = EXCLUDED.subtotal,
                shipping_cost = EXCLUDED.shipping_cost,
                total = EXCLUDED.total,
                shipping_street = EXCLUDED.shipping_street,
                delivered_at = EXCLUDED.delivered_at,
                updated_at = NOW()
              WHERE orders.sales_channel = 'legacy'`,
      plan.upsert
    );
    const { rowCount: deletedItems } = await target.query(
      'DELETE FROM order_items WHERE order_id = ANY($1::uuid[])',
      [plan.replaceItemsFor]
    );
    const insertedItems = await insertJson(
      target,
      (p) => `INSERT INTO order_items (order_id, product_id, product_name, product_sku, quantity,
                real_quantity, bundle_size_snapshot, unit_price, subtotal, cost_price_snapshot,
                price_list_id)
              SELECT order_id, product_id, product_name, product_sku, quantity,
                quantity, 1, unit_price, quantity * unit_price, cost_price_snapshot, price_list_id
              FROM json_populate_recordset(NULL::order_items, ${p})`,
      plan.items
    );

    const expected: Array<[string, number, number]> = [
      ['users', users, clients.length],
      ['products', insertedProducts, products.length],
      ['orders', upserted, plan.upsert.length],
      ['order_items', insertedItems, plan.items.length]
    ];
    for (const [table, got, want] of expected) {
      if (got !== want) throw new Error(`${table}: se escribieron ${got} filas de ${want}.`);
    }
    console.log(
      `\n  ✓ users: ${users} (direcciones: ${addresses})\n  ✓ products: ${insertedProducts}` +
        `\n  ✓ orders: ${upserted}\n  ✓ order_items: -${deletedItems ?? 0} +${insertedItems}`
    );

    const dangling = await findDanglingForeignKeys(target);
    if (dangling.length > 0) throw new Error(`Quedaron FKs rotas:\n  ${dangling.join('\n  ')}`);

    // Re-planificar contra el resultado: no debería quedar nada por sincronizar
    const after = planSync({
      crmOrders: crm.orders,
      crmItems: crm.items,
      target: await loadTarget(target, crmOrderIds)
    });
    if (
      after.upsert.length > 0 ||
      after.missingClientIds.length > 0 ||
      after.missingProductIds.length > 0
    ) {
      throw new Error(
        `Después de escribir siguen ${after.upsert.length} pedidos distintos ` +
          `${JSON.stringify(after.changedFields)}: algo no cerró.`
      );
    }
    console.log(`  ✓ verificación: ${after.unchanged} pedidos iguales a Gestión, FKs OK`);

    if (insertedProducts > 0) {
      // El trigger de versión no corrió (replica): subirla para que el bot invalide su caché
      await target.query(
        'UPDATE catalog_state SET version = version + 1, updated_at = clock_timestamp() WHERE id = 1'
      );
    }

    if (REHEARSE) {
      await target.query('ROLLBACK');
      targetInTransaction = false;
      console.log(`\n✅ Ensayo OK. ROLLBACK: la tienda no cambió.\nPara escribir: ${applyCommand}`);
      return;
    }
    await target.query('COMMIT');
    targetInTransaction = false;
    console.log('\n✅ Pedidos de Gestión sincronizados.');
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
  console.error('❌ Error sincronizando pedidos:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
