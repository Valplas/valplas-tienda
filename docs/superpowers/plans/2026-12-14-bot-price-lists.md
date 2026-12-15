# Listas de precio por canal (web y bot de WhatsApp) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cada presentación de un producto tiene una lista para la web y otra para el bot; `/api/bot` cobra solo con la del bot y el admin las carga por producto y en forma masiva.

**Architecture:** Migración 061 suma `product_price_tiers.bot_price_list_id` (nullable, único por producto, diferible). Un tipo `PriceChannel = 'web' | 'bot'` elige la columna desde un mapa fijo; las funciones de precio existentes (catálogo, tiers de carrito, `priceOrderItems`) reciben el canal con default `'web'`, así los llamadores web no cambian. El admin suma la columna del bot en el PUT por producto (campo ausente = conservar, todo en una transacción) y dos rutas masivas nuevas con un planificador puro; el panel suma una columna y un tab.

**Tech Stack:** Express 5 + TS, `pg` contra Supabase, Zod 4, Vitest (contra la dev DB), Next.js 16 + shadcn/ui (Tabs, Select).

**Spec:** `docs/superpowers/specs/2026-12-14-bot-price-lists-design.md` (leerlo antes de cada task).

## Global Constraints

- Rama `feature/bot-price-lists` (ya existe, desde `develop`). Un PR contra `develop` al final. Nunca commitear en `develop`/`main`: verificar la rama antes de cada commit.
- Migración nueva **061**, con rollback SQL comentado. Nunca editar una existente.
- Fórmula sin cambios: `TRUNC(cost_price * (1 + margin / 100), 2)`.
- El canal elige la columna desde un mapa fijo, **nunca por texto recibido en un request**.
- Canal del pedido → canal de precio: `whatsapp` → `bot`; `web`, `admin` y `legacy` → `web`.
- Sin lista del bot no se vende por el bot: no se usa el precio web ni el costo como reemplazo.
- Requests de `/api/bot` en snake_case; el admin de tiers manda camelCase (patrón existente de `price-tier.validator.ts`). Respuestas: el middleware las pasa a camelCase.
- El contrato de `/api/bot` no cambia de forma: cambian los valores.
- Nunca exponer en rutas públicas o del bot el costo, el margen, el nombre de una lista ni un precio del bot.
- Sin N+1: `WHERE x = ANY($1)`, `unnest`, `json_agg`. Nada de una query por producto.
- Botones async: estado `loading` local, `Loader2`, `disabled`, reset en `finally` (CLAUDE.md).
- UI en español de Argentina, con "vos".
- Rutas nuevas o modificadas llevan bloque `@swagger` (patrón de `bot.routes.ts`).
- Antes de escribir código web: leer la guía relevante en `apps/web/node_modules/next/dist/docs/` (`apps/web/AGENTS.md`). Antes de usar una API de librería nueva para el código: Context7 (CLAUDE.md).
- **Tests contra la dev DB, que comparte staging:** listas de test solo con `createTestPriceList` y solo en productos de `createTestProduct`; masivas en tests siempre con `filter: { categoryId }` de una categoría de test, **nunca `all`**.
- La 061 se aplica a mano a la dev DB con `cd apps/api && bun db:migrate`. **Pedir confirmación al usuario antes de correrla** (la base es compartida con staging). Nunca contra prod.
- Verificación API: `cd apps/api && bun run typecheck && bun run lint && bunx vitest run <archivos>`. Web: `cd apps/web && bun run typecheck && bun run lint && bun run build` (la web no tiene tests).
- Antes de cada commit: `git diff --staged` sin secrets; conventional commits; trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Hay tests data-dependent que ya fallan en `develop` (memoria del proyecto: 5). Task 0 los registra; no se arreglan acá.

## Review Focus

1. **Volver a apretar "Copiar listas de la web" sobre productos ya copiados:** no hay conflictos ni cambios (0 asignadas, 0 omitidas). Test en Task 6.
2. **La misma lista como web de una presentación y como bot de otra:** el PUT la acepta y cada canal cobra la suya. Test en Task 5.
3. **Lista del bot borrada (soft delete, `deleted_at`):** el bot deja de ofrecer esa presentación y el panel la muestra con `botPriceListActive: false` y sin precio. Tests en Task 2 y Task 5.
4. **El admin cambia el bulto de una presentación (10 → 12) en el panel nuevo:** como el panel manda `botPriceListId`, la lista del bot se conserva; con el campo ausente queda `null` (no hay presentación de 12 que conservar). Test en Task 5.
5. **Ítem nuevo en un pedido WSP con una lista que no es del bot para ese producto:** bulto 1 y precio con el margen de esa lista (regla 3 del spec), sin error. Test en Task 4.

---

### Task 0: Línea de base

- [ ] **Step 1: Verificar rama y árbol limpio**

Run: `git branch --show-current && git status --short`
Expected: `feature/bot-price-lists` y sin cambios.

- [ ] **Step 2: Correr la suite completa de la API y anotar los fallos existentes**

Run: `cd apps/api && bunx vitest run 2>&1 | tail -40`
Expected: anotar los archivos/tests que fallan. Son la línea de base: al final no puede haber fallos nuevos.

---

### Task 1: Migración 061, canal de precio y helpers de test

**Files:**

- Create: `apps/api/src/infrastructure/database/migrations/061_add_bot_price_list_to_tiers.sql`
- Create: `apps/api/src/modules/price-lists/price-channel.ts`
- Modify: `apps/api/src/tests/helpers.ts` (`createTestTier`, `createTestProduct`, nuevo `createTestPriceList`)
- Modify: `apps/api/src/tests/setup.ts` (limpieza de listas `vitest-%`)
- Test: `apps/api/src/tests/price-lists/price-channel.test.ts`

**Interfaces:**

- Produces:
  - `type PriceChannel = 'web' | 'bot'`
  - `const PRICE_LIST_COLUMN: Readonly<Record<PriceChannel, 'price_list_id' | 'bot_price_list_id'>>`
  - `function priceChannelForSalesChannel(channel: SalesChannel): PriceChannel` (`SalesChannel` de `orders/order.types.ts`)
  - `createTestPriceList(opts: { margin: number; isActive?: boolean; deleted?: boolean }): Promise<{ id: string; name: string; margin: number }>` — nombre `vitest-list-<suffix>`
  - `createTestProduct` acepta además `categoryId?: string` (reusar una categoría de test en vez de crear otra) y por tier `priceListId?: string` (ausente = la n-ésima lista activa, como hoy) y `botPriceListId?: string | null` (**ausente = la misma lista web**, así los tests de bot existentes siguen pasando; `null` = sin lista del bot). `TestCatalogProduct` suma `categoryId` (ya está) y `botPriceListIds: (string | null)[]`.
  - `createTestTier` inserta `bot_price_list_id = price_list_id` y elige un producto que no tenga ya un tier con esa lista del bot.

- [ ] **Step 1: Escribir la migración**

```sql
-- Migration: 061_add_bot_price_list_to_tiers
-- Description: Lista de precios del bot de WhatsApp por presentación. NULL = el bot no la vende.
--   Única por producto: el bot identifica una presentación por (producto, lista). DEFERRABLE
--   INITIALLY IMMEDIATE: se valida al final de cada sentencia, así un UPDATE masivo puede
--   intercambiar listas entre presentaciones. El trigger product_price_tiers_catalog_bump (056)
--   ya cubre la columna. Sin carga inicial.
-- Created: 2026-12-14

ALTER TABLE product_price_tiers
  ADD COLUMN IF NOT EXISTS bot_price_list_id UUID REFERENCES price_lists(id) ON DELETE RESTRICT;

ALTER TABLE product_price_tiers
  ADD CONSTRAINT product_price_tiers_product_bot_list_key
  UNIQUE (product_id, bot_price_list_id) DEFERRABLE INITIALLY IMMEDIATE;

CREATE INDEX IF NOT EXISTS idx_product_price_tiers_bot_price_list_id
  ON product_price_tiers (bot_price_list_id)
  WHERE bot_price_list_id IS NOT NULL;

-- ROLLBACK:
-- DROP INDEX IF EXISTS idx_product_price_tiers_bot_price_list_id;
-- ALTER TABLE product_price_tiers DROP CONSTRAINT IF EXISTS product_price_tiers_product_bot_list_key;
-- ALTER TABLE product_price_tiers DROP COLUMN IF EXISTS bot_price_list_id;
```

- [ ] **Step 2: Pedir confirmación al usuario y aplicar la migración a la dev DB**

Preguntar: "¿Corro la migración 061 en la base de dev (la misma que usa staging)?". Con el sí:
Run: `cd apps/api && bun db:migrate`
Expected: `061_add_bot_price_list_to_tiers.sql` aplicada, sin errores.

- [ ] **Step 3: Escribir los tests que fallan**

`apps/api/src/tests/price-lists/price-channel.test.ts`:

```ts
describe('priceChannelForSalesChannel', () => {
  it('whatsapp → bot; web, admin y legacy → web', () => {
    expect(priceChannelForSalesChannel('whatsapp')).toBe('bot');
    for (const c of ['web', 'admin', 'legacy'] as const) {
      expect(priceChannelForSalesChannel(c)).toBe('web');
    }
  });
  it('PRICE_LIST_COLUMN mapea cada canal a su columna', () => {
    expect(PRICE_LIST_COLUMN).toEqual({ web: 'price_list_id', bot: 'bot_price_list_id' });
  });
});

describe('product_price_tiers.bot_price_list_id', () => {
  it('rechaza dos presentaciones del producto con la misma lista del bot (23505)', async () => {
    const d = await createTestPriceList({ margin: 25 });
    const p = await createTestProduct({ tiers: [{ minQuantity: 1, botPriceListId: d.id }] });
    await expect(
      query(
        `INSERT INTO product_price_tiers (product_id, price_list_id, min_quantity, bot_price_list_id)
             VALUES ($1, $2, 10, $3)`,
        [p.id, p.priceListIds[0], d.id]
      )
    ).rejects.toMatchObject({ code: '23505' });
  });
  it('varias presentaciones sin lista del bot (NULL) no chocan', async () => {
    const p = await createTestProduct({
      tiers: [
        { minQuantity: 1, botPriceListId: null },
        { minQuantity: 10, botPriceListId: null }
      ]
    });
    expect(p.botPriceListIds).toEqual([null, null]);
  });
  it('un UPDATE puede intercambiar las listas del bot de dos presentaciones', async () => {
    const [x, y] = [
      await createTestPriceList({ margin: 20 }),
      await createTestPriceList({ margin: 10 })
    ];
    const p = await createTestProduct({
      tiers: [
        { minQuantity: 1, botPriceListId: x.id },
        { minQuantity: 10, botPriceListId: y.id }
      ]
    });
    await query(
      `UPDATE product_price_tiers t SET bot_price_list_id = u.bot
       FROM unnest($1::uuid[], $2::uuid[]) AS u(id, bot) WHERE t.id = u.id`,
      [p.tierIds, [y.id, x.id]]
    );
    const rows = await query<{ bot_price_list_id: string }>(
      'SELECT bot_price_list_id FROM product_price_tiers WHERE product_id = $1 ORDER BY min_quantity',
      [p.id]
    );
    expect(rows.rows.map((r) => r.bot_price_list_id)).toEqual([y.id, x.id]);
  });
});
```

- [ ] **Step 4: Correr y ver que fallan**

Run: `cd apps/api && bunx vitest run src/tests/price-lists/price-channel.test.ts`
Expected: FAIL (no existe `price-channel.js` ni `createTestPriceList`).

- [ ] **Step 5: Implementar `price-channel.ts` y los helpers**

`setup.ts`: después de `DELETE FROM products WHERE sku LIKE 'VITEST-%'`, agregar `DELETE FROM price_lists WHERE name LIKE 'vitest-%'` (los tiers ya cayeron por CASCADE). `createTestPriceList` con `deleted: true` setea `deleted_at = NOW()`.

- [ ] **Step 6: Correr los tests nuevos y los de bot existentes**

Run: `cd apps/api && bunx vitest run src/tests/price-lists src/tests/bot`
Expected: price-channel PASS; los de bot igual que en la línea de base (todavía no cambió ningún precio).

- [ ] **Step 7: Commit**

```bash
git add apps/api/src/infrastructure/database/migrations/061_add_bot_price_list_to_tiers.sql apps/api/src/modules/price-lists/price-channel.ts apps/api/src/tests/helpers.ts apps/api/src/tests/setup.ts apps/api/src/tests/price-lists/price-channel.test.ts
git commit -m "feat(db): bot price list per presentation (migration 061)"
```

---

### Task 2: Catálogo del bot con sus listas

**Files:**

- Modify: `apps/api/src/modules/catalog/catalog.repository.ts`
- Modify: `apps/api/src/modules/bot/bot.domain.ts` (`searchProducts`, `getProduct`, `buildQuoteLines`)
- Modify: `apps/api/src/modules/bot/bot-units.ts` (`expandBotItems`)
- Modify: `apps/api/src/tests/bot/bot.units.test.ts` (describe "listas repetidas")
- Modify: `docs/BOT_API.md`
- Test: `apps/api/src/tests/bot/bot.channel-catalog.test.ts`

**Interfaces:**

- Consumes: `PriceChannel`, `PRICE_LIST_COLUMN` (Task 1).
- Produces:
  - `PublicProductOptions.channel?: PriceChannel` (default `'web'`), usado por `findPublicProducts(filters, options)` y `findPublicProductsByIds(ids, options)`.
  - `getActiveTiersByProductIds(productIds: string[], channel: PriceChannel = 'web'): Promise<Map<string, TierForDisplay[]>>` — para `bot`, `priceListId` de cada tier es `bot_price_list_id`.

- [ ] **Step 1: Escribir los tests que fallan**

Fixture común (en `beforeEach`): listas de test `A` (30%), `B` (17%), `D` (25%), `E` (5%); un producto `costPrice: 1000` con tiers `[{ minQuantity: 1, priceListId: A, botPriceListId: D }, { minQuantity: 10, priceListId: B, botPriceListId: null }]`. Precio esperado: `TRUNC(1000 × 1,30) = 1300` web y `1250` bot.

```ts
it('el bot ve solo presentaciones con lista del bot, a precio del bot', async () => {
  const bot = await botDomain.getProduct(p.id);
  expect(bot.presentations.map((x) => [x.price_list_id, x.bundle_size, x.unit_price])).toEqual([[D, 1, 1250]]);
  const [web] = await catalogRepository.findPublicProductsByIds([p.id]);
  expect(web.tiers.map((t) => [t.price_list_id, t.unit_price])).toEqual([[A, 1300], [B, 1170]]);
});
it('sin ninguna lista del bot: presentations [], summary null, purchasable false', ...);
it('lista del bot inactiva o borrada: esa presentación no se ofrece', ...);   // isActive false y deleted true
it('lista web inactiva: el bot la sigue vendiendo con la suya', ...);          // A inactiva → bot ve D
it('sort por precio usa el precio del bot y deja al final los sin precio, en los dos sentidos', async () => {
  // 3 productos en la MISMA categoría (categoryId), costo 1000, un tier de 1 cada uno:
  // p1 web E(5%)=1050 / bot A(30%)=1300; p2 web A=1300 / bot E=1050; p3 web B(17%)=1170 / bot null
  const asc = await botDomain.searchProducts({ category_id: cat, sort: 'price_asc' } as CatalogProductsQuery);
  expect(asc.products.map((x) => x.id)).toEqual([p2, p1, p3]);
  const desc = await botDomain.searchProducts({ category_id: cat, sort: 'price_desc' } as CatalogProductsQuery);
  expect(desc.products.map((x) => x.id)).toEqual([p1, p2, p3]);
  const web = await catalogRepository.findPublicProducts({ category_id: cat, sort: 'price_asc' });
  expect(web.products.map((x) => x.id)).toEqual([p1, p3, p2]);
});
```

En `bot.units.test.ts`, describe "listas repetidas entre presentaciones": con la 061 una lista del bot repetida es imposible. Renombrarlo a `'bot units: presentaciones sin lista del bot'`; crear el producto con el tier de 1 en `botPriceListId: null` (el de 5 conserva la suya) y dejar el tier extra de `addTierOnSameList` sin lista del bot (no cambia su `INSERT`). Las aserciones quedan iguales: el bot solo ve la presentación de 5.

- [ ] **Step 2: Correr y ver que fallan**

Run: `cd apps/api && bunx vitest run src/tests/bot/bot.channel-catalog.test.ts src/tests/bot/bot.units.test.ts`
Expected: FAIL (el bot todavía ve las listas web).

- [ ] **Step 3: Implementar el canal en `catalog.repository.ts`**

- `PRICE_LATERAL` y `EFFECTIVE_PRICE_SQL` pasan a funciones `priceLateral(channel)` y `effectivePriceSql(channel)`: el `JOIN price_lists pl` va contra `ppt.${PRICE_LIST_COLUMN[channel]}`. Web: `COALESCE(ep.tier_price, p.cost_price)` como hoy. Bot: `ep.tier_price`, sin reemplazo.
- `ORDER_BY_CLAUSE` pasa a `orderByClause(sort, channel)`: para `bot`, `price_asc`/`price_desc` agregan `NULLS LAST` (en `DESC` Postgres pone los `NULL` primero por defecto). Web sin cambios.
- `PageQuery` suma `channel`. `findPageIds` y el detalle de `findPublicProductsByIds` usan el canal.
- `price` del producto en el canal bot: el de la menor presentación con lista del bot, `0` si no tiene (no sale en la respuesta del bot: `toBotProduct` no lo mapea).

- [ ] **Step 4: Pasar `channel: 'bot'` desde el bot**

`searchProducts` y `getProduct`: `{ includeTags: true, channel: 'bot' }`. `buildQuoteLines`: `findPublicProductsByIds(productIds, { channel: 'bot' })`. `expandBotItems`: `getActiveTiersByProductIds(unitsProductIds, 'bot')`.

- [ ] **Step 5: Correr los tests**

Run: `cd apps/api && bunx vitest run src/tests/bot src/tests/catalog src/tests/products`
Expected: PASS salvo la línea de base.

- [ ] **Step 6: Actualizar `docs/BOT_API.md`**

En "4. Presentaciones y bultos" y "Reglas generales": los precios y `priceListId` son los del canal bot; un producto puede no tener todas sus presentaciones (o ninguna: `purchasable: false`); no guardar `priceListId` entre versiones del catálogo (`catalogVersion` sube al cambiar una lista del bot).

- [ ] **Step 7: Commit**

```bash
git add apps/api/src/modules/catalog/catalog.repository.ts apps/api/src/modules/bot/bot.domain.ts apps/api/src/modules/bot/bot-units.ts apps/api/src/tests/bot docs/BOT_API.md
git commit -m "feat(bot): catalog uses bot price lists"
```

---

### Task 3: Cotización y pedidos del bot con sus listas

**Files:**

- Modify: `apps/api/src/modules/cart/cart.repository.ts` (`getTiersForCartItems`)
- Modify: `apps/api/src/modules/orders/order-pricing.ts` (`OrderPricingOptions`, `priceOrderItems`)
- Modify: `apps/api/src/modules/orders/order.domain.ts` (`CreateOrderOptions`, `createOrder`)
- Modify: `apps/api/src/modules/bot/bot.domain.ts` (`quote`, `createOrder`)
- Test: `apps/api/src/tests/bot/bot.channel-pricing.test.ts`

**Interfaces:**

- Consumes: `PriceChannel`, `PRICE_LIST_COLUMN`, `priceChannelForSalesChannel` (Task 1).
- Produces:
  - `getTiersForCartItems(items: Array<{ productId: string; priceListId: string }>, channel: PriceChannel = 'web'): Promise<Map<string, TierInfo>>` — clave `"productId:priceListId"` con la lista del canal.
  - `OrderPricingOptions.priceChannel?: PriceChannel` (default `'web'`). Se llama `priceChannel` porque `CreateOrderOptions` ya tiene `channel` (canal de venta).
  - `CreateOrderOptions extends CreateOrderChannelOptions, Pick<OrderPricingOptions, 'requireTier'>`: `createOrder` deriva `priceChannel = priceChannelForSalesChannel(options.channel ?? 'web')`; el llamador no puede pasar otro.

- [ ] **Step 1: Escribir los tests que fallan**

Mocks y fixtures como `bot.orders.test.ts` (mock de `createOrderPreference`, `createCustomer`, `createAddress`, `createTestShipping`). Listas de test `A` (30%), `B` (17%), `D` (25%), `E` (5%). Producto `p` con `costPrice: 1000` y tiers `[{1, web A, bot D}, {10, web B, bot E}]`; producto `p2` con `costPrice: 1000` y tiers `[{1, web A, bot D}, {10, web B, bot null}]`.

```ts
it('/quote y POST /orders cobran lo mismo con price_list_id, y la línea guarda la lista del bot', async () => {
  const items = [{ product_id: p.id, price_list_id: E, quantity: 2 }];
  const q = await botDomain.quote({ items });
  const { order } = await botDomain.createOrder({ ...orderBase, items, idempotency_key: key() });
  expect(q.subtotal).toBe(21000);            // TRUNC(1000 × 1,05) × 10 × 2
  expect(order.subtotal).toBe(q.subtotal);
  const line = await query('SELECT price_list_id, bundle_size_snapshot, real_quantity FROM order_items WHERE order_id = $1', [order.id]);
  expect(line.rows[0]).toMatchObject({ price_list_id: E, bundle_size_snapshot: 10, real_quantity: 20 });
});
it('mismo total con units', ...);                      // units: 21; quote.subtotal === order.subtotal y todas las líneas con D o E
it('units: planifica solo con las presentaciones del bot', async () => {
  // producto con tiers [{1, web A, bot D}, {10, web B, bot null}]
  const q = await botDomain.quote({ items: [{ product_id: p2.id, units: 3 }] });
  expect(q.items.map((l) => [l.price_list_id, l.bundle_size, l.quantity])).toEqual([[D, 1, 3]]);
});
it('pedir con una lista web en el bot → PRICE_TIER_NOT_FOUND', async () => {
  const q = await botDomain.quote({ items: [{ product_id: p.id, price_list_id: A, quantity: 1 }] });
  expect(q.problems[0]).toMatchObject({ code: 'PRICE_TIER_NOT_FOUND', price_list_id: A });
  await expect(botDomain.createOrder({ ...orderBase, items: [{ product_id: p.id, price_list_id: A, quantity: 1 }], idempotency_key: key() }))
    .rejects.toMatchObject({ code: 'PRICE_TIER_NOT_FOUND' });
});
it('producto sin lista del bot: pedirlo da PRICE_TIER_NOT_FOUND', ...);
it('el checkout web del mismo producto cobra la lista web', async () => {
  const { order } = await orderDomain.createOrder(userId, { ..., items: [{ product_id: p.id, price_list_id: B, quantity: 1 }] });
  expect(order.subtotal).toBe(11700);       // TRUNC(1000 × 1,17) × 10
});
```

- [ ] **Step 2: Correr y ver que fallan**

Run: `cd apps/api && bunx vitest run src/tests/bot/bot.channel-pricing.test.ts`
Expected: FAIL (pricing busca la lista web).

- [ ] **Step 3: Implementar**

`getTiersForCartItems`: el `JOIN price_lists` y el `IN (unnest…)` usan `ppt.${PRICE_LIST_COLUMN[channel]}`, y se selecciona como `price_list_id`. `priceOrderItems` pasa `options.priceChannel ?? 'web'`. Bot `quote` y el chequeo previo de `createOrder`: `{ requireTier: true, priceChannel: 'bot' }`.

- [ ] **Step 4: Correr los tests**

Run: `cd apps/api && bunx vitest run src/tests/bot src/tests/orders src/tests/cart src/tests/integration`
Expected: PASS salvo la línea de base, incluido el test de `units` de Task 2.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/modules/cart/cart.repository.ts apps/api/src/modules/orders/order-pricing.ts apps/api/src/modules/orders/order.domain.ts apps/api/src/modules/bot/bot.domain.ts apps/api/src/tests/bot/bot.channel-pricing.test.ts
git commit -m "feat(bot): quote and orders price with bot lists"
```

---

### Task 4: Edición de pedidos por el admin conserva el bulto

**Files:**

- Modify: `apps/api/src/modules/orders/order.repository.ts` (nueva `findOrderItemSnapshots`)
- Modify: `apps/api/src/modules/orders/order.domain.ts` (`resolveAdminItemPricing`, `createAdminOrder`, `updateAdminOrder`)
- Test: `apps/api/src/tests/orders/order.admin-update-bundles.test.ts`

**Interfaces:**

- Consumes: `getTiersForCartItems(items, channel)` (Task 3), `priceChannelForSalesChannel` (Task 1).
- Produces:
  - `findOrderItemSnapshots(orderId: string): Promise<Array<{ product_id: string; price_list_id: string | null; bundle_size_snapshot: number; presentation_label_snapshot: string | null }>>` — columnas explícitas, sin `SELECT *`.
  - `resolveAdminItemPricing(items, options: { priceChannel: PriceChannel; snapshots?: ReadonlyMap<string, { bundleSize: number; presentationLabel: string | null }> })` — clave `"productId:priceListId"`. Con snapshot: bulto y texto de la línea; sin snapshot: tier del canal; sin tier: bulto 1. El precio unitario se recalcula como hoy (costo y margen actuales).

- [ ] **Step 1: Escribir los tests que fallan**

Setup como `order.admin-update.test.ts` (usuario, dirección, envío vitest). Listas de test `A`, `B`, `D`, `E`, `F`. Producto `p` con tiers `[{1, web A, bot D}, {10, web B, bot E}]`; producto `p2` con tiers `[{1, web A, bot null}, {10, web B, bot E}]`. Pedido WSP: `orderDomain.createOrder(userId, {..., items: [{ product_id, price_list_id: E, quantity: 2 }] }, { channel: 'whatsapp', requireTier: true })`, luego `updateOrderStatus` a `payment_confirmed` y `processing`. Leer `real_quantity` y `bundle_size_snapshot` de `order_items`.

```ts
it('editar un pedido WSP con 2 bultos de 10 conserva 20 unidades', ...);
it('…también si la lista del bot cambió después', async () => {
  await query('UPDATE product_price_tiers SET bot_price_list_id = $1 WHERE id = $2', [F, p.tierIds[1]]);
  await orderDomain.updateAdminOrder(orderId, { items: [{ product_id: p.id, price_list_id: E, quantity: 2 }] }, adminId);
  expect(line).toMatchObject({ bundle_size_snapshot: 10, real_quantity: 20 });
});
it('…y si el pedido es anterior a la migración (línea con lista web)', async () => {
  // pedido creado por canal web con B (bulto 10) y después UPDATE orders SET sales_channel = 'whatsapp'
});
it('un ítem nuevo en un pedido WSP toma el bulto de la lista del bot', ...);           // suma p2 con E, quantity 1 → bundle_size_snapshot 10
it('un ítem nuevo con una lista que no es del bot para ese producto: bulto 1, precio de esa lista', ...);  // suma p2 con A → bulto 1, unit_price TRUNC(1000 × 1,30)
it('editar un pedido web sigue usando las listas web', ...);                           // pedido web; suma p2 con B → bulto 10
```

- [ ] **Step 2: Correr y ver que fallan**

Run: `cd apps/api && bunx vitest run src/tests/orders/order.admin-update-bundles.test.ts`
Expected: FAIL (con E, el tier web no existe → bulto 1, 2 unidades).

- [ ] **Step 3: Implementar**

`updateAdminOrder`: `findOrderItemSnapshots(orderId)` → `Map` (la primera línea de cada clave gana) → `resolveAdminItemPricing(activeItems, { priceChannel: priceChannelForSalesChannel(order.sales_channel), snapshots })`. `createAdminOrder`: `{ priceChannel: 'web' }`.

- [ ] **Step 4: Correr los tests**

Run: `cd apps/api && bunx vitest run src/tests/orders`
Expected: PASS salvo la línea de base.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/modules/orders/order.repository.ts apps/api/src/modules/orders/order.domain.ts apps/api/src/tests/orders/order.admin-update-bundles.test.ts
git commit -m "fix(orders): admin edit keeps bundle size of existing lines"
```

---

### Task 5: API de admin por producto (GET y PUT de price-tiers)

**Files:**

- Modify: `apps/api/src/modules/products/price-tiers/price-tier.types.ts`
- Modify: `apps/api/src/modules/products/price-tiers/price-tier.validator.ts`
- Modify: `apps/api/src/modules/products/price-tiers/price-tier.repository.ts`
- Modify: `apps/api/src/modules/products/price-tiers/price-tier.service.ts`
- Modify: `apps/api/src/modules/products/price-tiers/price-tier.routes.ts`
- Modify: `docs/API_ENDPOINTS.md`
- Test: `apps/api/src/tests/products/price-tiers-admin.test.ts`

**Interfaces:**

- Produces:
  - `ProductPriceTier` queda: `id, productId, priceListId: string, priceListName: string, priceListActive: boolean, minQuantity, label, unitPrice: number | null, botPriceListId: string | null, botPriceListName: string | null, botPriceListActive: boolean | null, botUnitPrice: number | null, isActive, createdAt, updatedAt`. "Activa" = `is_active AND deleted_at IS NULL`; precio `null` si la lista no está activa.
  - `ProductPriceTierInput` suma `botPriceListId?: string | null` (solo lo lee el PUT; la masiva web lo ignora).
  - `replaceProductTiersSchema` usa `tierInputSchema.extend({ botPriceListId: z.string().uuid().nullable().optional() })`, con el refine actual de listas web y otro: sin `botPriceListId` repetidos (no nulos) → `'No puede haber dos presentaciones con la misma lista del bot'`.
  - Repositorio: `findTiersByProductId(productId)` (todas las presentaciones activas, sin filtrar por estado de la lista), `findTierListsForUpdate(client: PoolClient, productId): Promise<Array<{ minQuantity: number; priceListId: string; botPriceListId: string | null }>>` (`FOR UPDATE`), `replaceProductTiers(client: PoolClient, productId, tiers: Array<{ priceListId: string; botPriceListId: string | null; minQuantity: number; label: string | null }>)`.
  - Error nuevo: `AppError('DUPLICATE_BOT_PRICE_LIST', 'No puede haber dos presentaciones con la misma lista del bot', 400)`.
  - Se borran `getTierByProductAndPriceList` y `findTierByProductAndPriceList`: no tienen llamadores.

- [ ] **Step 1: Escribir los tests que fallan**

App express como `product-presentation-routes.test.ts` (token admin con `generateAccessToken`). Listas de test `A`, `B`, `D`, `E`.

```ts
it('GET sin sesión → 401', async () => expect((await fetch(`${base}/${p.id}/price-tiers`)).status).toBe(401));
it('GET devuelve lista web y del bot con precios', async () => {
  // tiers [{1, A 30%, bot D 25%}, {10, B, bot null}], costo 1000
  expect(tiers[0]).toMatchObject({ priceListId: A, priceListActive: true, unitPrice: 1300,
    botPriceListId: D, botPriceListName: d.name, botPriceListActive: true, botUnitPrice: 1250 });
  expect(tiers[1]).toMatchObject({ botPriceListId: null, botPriceListName: null, botPriceListActive: null, botUnitPrice: null });
});
it('GET muestra presentaciones con lista web inactiva o del bot borrada, sin precio', ...);   // Review Focus 3
it('PUT sin botPriceListId conserva la lista del bot de esa cantidad', ...);
it('PUT con botPriceListId null deja de venderla en el bot; con UUID la asigna', ...);
it('PUT acepta una lista inactiva solo si esa presentación ya la tenía', async () => {
  // A inactiva en el tier de 1: reenviar A → 200 y el tier sigue; asignar otra inactiva nueva → 400 PRICE_LIST_NOT_FOUND
});
it('PUT rechaza lista del bot repetida, también contra una conservada', async () => {
  // tier 10 ya tiene bot E; mandar tier 1 con bot E y tier 10 sin el campo → 400 DUPLICATE_BOT_PRICE_LIST
});
it('PUT acepta la misma lista como web de una presentación y bot de otra', ...);            // Review Focus 2
it('PUT que cambia el bulto 10 → 12 mandando botPriceListId la conserva; sin el campo queda null', ...); // Review Focus 4
it('si falla el guardado quedan los precios anteriores', async () => {
  // llamar a service.replaceProductTiers directo con un label de 41 caracteres (VARCHAR(40)) → rechaza
  // y findTiersByProductId devuelve los tiers de antes
});
it('cambiar solo una lista del bot sube catalogVersion', ...);   // getCatalogState() antes y después del PUT
it('la masiva web conserva las listas del bot', ...);            // bulk-confirm overwrite con filter { categoryId } de la categoría de test
```

- [ ] **Step 2: Correr y ver que fallan**

Run: `cd apps/api && bunx vitest run src/tests/products/price-tiers-admin.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar repositorio, validador y rutas**

`findTiersByProductId`: `JOIN price_lists pl` (web) sin filtro de estado, `LEFT JOIN price_lists bpl ON bpl.id = ppt.bot_price_list_id`, precios con `CASE WHEN <activa> THEN TRUNC(...) END`. GET: `authMiddleware, requireRole(['admin', 'owner'])`. Bloques `@swagger` para GET y PUT.

- [ ] **Step 4: Implementar `replaceProductTiers` en el servicio**

Dentro de `transaction(async (client) => …)`:

1. `assertProductExists` y `validateTiersInput` como hoy.
2. `findTierListsForUpdate` → mapa por `minQuantity`.
3. Resolver cada `botPriceListId`: `undefined` → el de esa cantidad (o `null`); si no, el recibido.
4. Repetidos entre los resueltos no nulos → `DUPLICATE_BOT_PRICE_LIST`.
5. Listas a validar: las de cada columna que **difieren** de lo que esa cantidad tenía en esa columna. Tienen que estar activas y sin borrar → si no, `PRICE_LIST_NOT_FOUND` (mensaje actual). Las que no cambian pasan aunque estén inactivas.
6. `DELETE` + `INSERT` con `client`.
   Después del commit: `return repository.findTiersByProductId(productId)`.

- [ ] **Step 5: Correr los tests**

Run: `cd apps/api && bunx vitest run src/tests/products src/tests/catalog`
Expected: PASS salvo la línea de base (incluye `product-presentation-fields` y `product-presentation-routes`, que llaman a `replaceProductTiers` y `findTiersByProductId`: ajustar sus llamadas a la firma nueva si las usan directo).

- [ ] **Step 6: Actualizar `docs/API_ENDPOINTS.md`**

Sección price-tiers: GET pasa a admin/owner; campos nuevos de respuesta; `botPriceListId` del PUT (UUID, `null`, ausente = conservar); error `DUPLICATE_BOT_PRICE_LIST`.

- [ ] **Step 7: Commit**

```bash
git add apps/api/src/modules/products/price-tiers apps/api/src/tests/products docs/API_ENDPOINTS.md
git commit -m "feat(products): bot price list per presentation in admin tiers API"
```

---

### Task 6: Asignación masiva de listas del bot (API)

**Files:**

- Create: `apps/api/src/modules/products/price-tiers/bot-bulk-plan.ts`
- Modify: `price-tier.types.ts`, `price-tier.validator.ts`, `price-tier.repository.ts`, `price-tier.service.ts`, `price-tier.controller.ts`, `price-tier.routes.ts` (todos en `apps/api/src/modules/products/price-tiers/`)
- Modify: `docs/API_ENDPOINTS.md`
- Test: `apps/api/src/tests/products/bot-bulk-plan.test.ts` (unitario), `apps/api/src/tests/products/bot-bulk-routes.test.ts` (HTTP + DB)

**Interfaces:**

- Consumes: `BulkAssignFilter`, `assertPriceListsExist`, `assertFilterValid` (existentes).
- Produces:
  - Rutas `POST /api/products/price-tiers/bot-bulk-preview` y `POST /api/products/price-tiers/bot-bulk-confirm` (admin/owner, `@swagger`).
  - Body: `{ mappings: Array<{ webPriceListId: string; botPriceListId: string }>, filter: BulkAssignFilter }` (+ `conflictResolution: 'skip' | 'overwrite'` en confirm). Zod: `mappings` mín. 1, UUIDs, sin `webPriceListId` repetido (`'No puede haber dos filas con la misma lista web'`). Dos filas pueden ir a la misma lista del bot. Todas las listas activas (`assertPriceListsExist`).
  - `bot-bulk-plan.ts`:
    ```ts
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
      omitted: number;
      skippedProducts: Array<{ productId: string; productName: string; botPriceListId: string }>;
    }
    export function planBotAssignment(
      rows: BotAssignTierRow[],
      mappings: ReadonlyMap<string, string>,
      resolution: 'skip' | 'overwrite'
    ): BotAssignPlan;
    ```
  - Respuestas: preview `{ toAssign: number; conflicts: Array<{ productId; productName; minQuantity; currentBotPriceListName; newBotPriceListName }>; skippedProducts: { skip: SkippedProduct[]; overwrite: SkippedProduct[] } }` con `SkippedProduct = { productId; productName; botPriceListName }`; confirm `{ assigned: number; omitted: number; skippedProducts: SkippedProduct[] }`.
  - Repositorio: `findTiersForBotAssignment(filter, client?: PoolClient): Promise<BotAssignTierRow[]>` (todos los tiers de los productos activos del filtro, cualquier `is_active`, `FOR UPDATE OF ppt` cuando recibe `client`); `applyBotAssignments(client, updates)` con un solo `UPDATE … FROM unnest($1::uuid[], $2::uuid[])`.

Reglas de `planBotAssignment` (por presentación, luego por producto):

- Sin fila para su lista web → no cambia. Destino igual al actual → no cambia y no es conflicto.
- Sin lista del bot → se asigna.
- Con otra lista del bot → conflicto (siempre se informa). `overwrite` → se asigna; `skip` → no cambia y suma a `omitted`.
- Si el resultado del producto repite una lista del bot (no nula) entre sus presentaciones → el producto se saltea entero (ninguna de sus asignaciones entra en `updates`) y se informa con la lista repetida.

- [ ] **Step 1: Escribir los tests unitarios que fallan** (`bot-bulk-plan.test.ts`)

```ts
it('asigna bultos de distinto tamaño con una sola fila', ...);        // productos con A en bulto 10 y en bulto 20; A→D → 2 updates
it('dos listas web pueden ir a la misma lista del bot si no chocan', ...);
it('conflicto: skip omite, overwrite asigna; ambos lo informan', ...);
it('intercambio: A→Y y B→X sobre bots X e Y es válido con overwrite', ...);
it('choque: el producto se saltea entero e informa la lista repetida', ...);   // A→D, B→D en el mismo producto
it('choque contra una presentación no mapeada que ya tiene esa lista', ...);
it('volver a copiar sobre listas ya copiadas: 0 updates, 0 conflictos', ...);   // Review Focus 1
```

- [ ] **Step 2: Correr y ver que fallan; implementar `planBotAssignment`; correr y ver que pasan**

Run: `cd apps/api && bunx vitest run src/tests/products/bot-bulk-plan.test.ts`
Expected: FAIL y después PASS.

- [ ] **Step 3: Escribir los tests de integración que fallan** (`bot-bulk-routes.test.ts`)

Todos con `filter: { categoryId }` de una categoría de test (`createTestProduct({ categoryId })`), nunca `all`.

```ts
it('preview informa toAssign, conflictos y salteados para cada opción', ...);
it('confirm overwrite intercambia dos listas del bot en la DB (constraint diferible)', ...);
it('confirm skip respeta las existentes y devuelve omitted', ...);
it('confirm saltea e informa el producto con choque, y no toca sus tiers', ...);
it('nunca crea presentaciones ni cambia price_list_id', ...);
it('sin sesión → 401; lista inactiva en mappings → 400 PRICE_LIST_NOT_FOUND', ...);
```

- [ ] **Step 4: Correr y ver que fallan**

Run: `cd apps/api && bunx vitest run src/tests/products/bot-bulk-routes.test.ts`
Expected: FAIL (rutas inexistentes, 404).

- [ ] **Step 5: Implementar repositorio, servicio, controlador y rutas**

Preview: cargar filas sin lock, nombres de listas en una query (`id = ANY`), correr el planificador con `skip` y con `overwrite`. Confirm: en `transaction`, filas con `FOR UPDATE OF ppt`, planificar con la opción elegida, `applyBotAssignments`. Sin queries por producto.

- [ ] **Step 6: Correr los tests del módulo**

Run: `cd apps/api && bunx vitest run src/tests/products`
Expected: PASS salvo la línea de base.

- [ ] **Step 7: Documentar en `docs/API_ENDPOINTS.md` y commit**

```bash
git add apps/api/src/modules/products/price-tiers apps/api/src/tests/products docs/API_ENDPOINTS.md
git commit -m "feat(products): bulk assignment of bot price lists"
```

---

### Task 7: Panel — listas del bot por producto

**Files:**

- Modify: `apps/web/src/lib/services/price-tiers.service.ts`
- Modify: `apps/web/src/components/admin/price-tiers-section.tsx`

**Interfaces:**

- Consumes: GET/PUT de Task 5.
- Produces:
  - `export interface AdminPriceTier { minQuantity: number; label: string | null; priceListId: string; priceListName: string; priceListActive: boolean; unitPrice: number | null; botPriceListId: string | null; botPriceListName: string | null; botPriceListActive: boolean | null; botUnitPrice: number | null }` en `price-tiers.service.ts`. `getProductTiers` devuelve `AdminPriceTier[]` (el `PriceTier` público de `@/types` no cambia).
  - `ProductTierInput = BulkTierInput & { botPriceListId: string | null }` para `replaceProductTiers` (el panel nuevo manda siempre el campo).

- [ ] **Step 1: Leer la guía de Next en `apps/web/node_modules/next/dist/docs/` que aplique a client components**

- [ ] **Step 2: Implementar la columna "Lista bot WhatsApp"**

- `TierRow` suma `botPriceListId: string | null` y guarda el nombre/estado de las listas que vienen del GET.
- Encabezados: `Bulto`, `Nombre`, `Lista web`, `Precio/u`, `Lista bot WhatsApp`, `Precio/u bot`.
- Select del bot: primera opción "No se vende" (valor centinela `'__none__'`, porque Radix Select no acepta `''`), después las listas activas. Fila nueva: "No se vende".
- Lista asignada pero inactiva (web o bot): `SelectItem` extra deshabilitado con `"<nombre> (inactiva)"` para que el valor se vea; precio "—".
- Validaciones antes de guardar (toasts): las actuales + `'No puede haber dos presentaciones con la misma lista del bot'`.
- Mobile: la tabla sigue en `overflow-x-auto`.

- [ ] **Step 3: Verificar**

Run: `cd apps/web && bun run typecheck && bun run lint && bun run build`
Expected: sin errores.

- [ ] **Step 4: Commit**

```bash
git add apps/web/src/lib/services/price-tiers.service.ts apps/web/src/components/admin/price-tiers-section.tsx
git commit -m "feat(admin): bot price list column in product tiers"
```

---

### Task 8: Panel — tab "Bot WhatsApp" en asignación masiva

**Files:**

- Create: `apps/web/src/components/admin/bulk-assign/product-filter-picker.tsx` (filtro Todos / Por categoría / Por marca, sacado de la página actual)
- Create: `apps/web/src/components/admin/bulk-assign/web-bulk-assignment.tsx` (el flujo actual, movido sin cambios de comportamiento)
- Create: `apps/web/src/components/admin/bulk-assign/bot-bulk-assignment.tsx`
- Modify: `apps/web/src/app/admin/productos/asignar-precios/page.tsx` (carga categorías, marcas y listas activas una vez; `Tabs` con "Web" y "Bot WhatsApp")
- Modify: `apps/web/src/lib/services/price-tiers.service.ts`

**Interfaces:**

- Consumes: rutas de Task 6.
- Produces en `price-tiers.service.ts`: `botBulkPreview(mappings: BotListMapping[], filter: BulkPreviewFilter): Promise<BotBulkPreviewResult>` y `botBulkConfirm(mappings, filter, conflictResolution: 'skip' | 'overwrite'): Promise<BotBulkConfirmResult>`, con tipos espejo de las respuestas de Task 6.

- [ ] **Step 1: Mover el flujo web a `web-bulk-assignment.tsx` y el filtro a `product-filter-picker.tsx`; la página queda con `Tabs`**

Verificar a mano que el tab Web hace lo mismo que antes (mismos pasos, mismos textos).

- [ ] **Step 2: Implementar `bot-bulk-assignment.tsx`**

- Mismo filtro. Una fila por lista activa: "Donde la web usa…" (nombre y margen) → Select "…el bot usa" con "Sin cambios" (centinela) y las listas activas.
- Botón "Copiar listas de la web": cada fila elige su misma lista.
- "Ver vista previa" (loading): cuántas presentaciones se asignan, tabla de conflictos (producto, bulto, actual → nueva) y productos salteados según la opción.
- Botones "Omitir conflictos" y "Sobrescribir" (cada uno con su loading local) → toast `"Asignadas X · omitidas Y · productos salteados Z"`.
- Sin filas con destino → no se puede pedir la vista previa.

- [ ] **Step 3: Verificar**

Run: `cd apps/web && bun run typecheck && bun run lint && bun run build`
Expected: sin errores.

- [ ] **Step 4: Commit**

```bash
git add apps/web/src/components/admin/bulk-assign apps/web/src/app/admin/productos/asignar-precios/page.tsx apps/web/src/lib/services/price-tiers.service.ts
git commit -m "feat(admin): bot tab in bulk price assignment"
```

---

### Task 9: Verificación final

- [ ] **Step 1: Suite completa, typecheck y lint**

Run: `bun run typecheck && bun run lint && cd apps/api && bunx vitest run 2>&1 | tail -40`
Expected: sin errores de tipos ni lint; los únicos tests rojos son los de la línea de base (Task 0).

- [ ] **Step 2: Recorrer los 11 criterios de aceptación del spec**

Para cada uno, nombrar el test que lo cubre (Tasks 2–6). Si falta alguno, agregarlo en el archivo de la task dueña.

- [ ] **Step 3: Prueba manual en el panel local**

Con API y web locales contra la dev DB: cargar listas del bot en un producto de prueba; "Copiar listas de la web" con filtro por una categoría chica; ver que `GET /api/bot/catalog/products` muestra los precios del bot y la web los suyos.

- [ ] **Step 4: Avisar al usuario lo que falta y es suyo**

Push y PR contra `develop`; en staging y prod, correr la 061 **antes** del deploy, avisar al equipo del bot y cargar las listas con "Copiar listas de la web".
