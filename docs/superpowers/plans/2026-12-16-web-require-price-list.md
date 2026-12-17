# La web nunca vende a costo — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ningún camino público muestra ni cobra `cost_price`: pedido y carrito exigen un tier web activo, y los productos sin lista web desaparecen de la web.

**Architecture:** Se elimina el fallback a `cost_price` en cuatro lugares (precio de pedido, carrito, catálogo, detalle por slug). La regla "tiene tier web activo" = existe `product_price_tiers` con `is_active` cuya lista (`price_list_id` en web, `bot_price_list_id` en bot) está activa y sin borrar. El bot conserva su comportamiento de catálogo (muestra sin precio, no vende).

**Tech Stack:** Express 5 + TS ESM (imports `.js`), `pg`, Zod, Vitest contra la DB de dev (compartida con staging); Next.js 16 + Zustand en `apps/web`.

**Spec:** `docs/superpowers/specs/2026-12-16-web-require-price-list-design.md`

## Global Constraints

- Rama `fix/web-require-price-list` (nunca commitear en `develop`/`main`).
- Sin migraciones nuevas; nunca editar migraciones existentes.
- Códigos de error existentes, sin inventar nuevos: `PRICE_TIER_NOT_FOUND` (pedido, 400, mensaje `El producto ${name} no tiene precio en la lista indicada`), `TIER_NOT_FOUND` (carrito, 400), `PRODUCT_NOT_FOUND` (detalle, 404, `Producto no encontrado`).
- Sin N+1 (CLAUDE.md §12): condiciones SQL en el mismo query, nunca un query por producto.
- Respuestas JSON camelCase (middleware); bodies de request del carrito ya son camelCase (`priceListId`).
- Tests: `cd apps/api && bunx vitest run <ruta>`; nunca dos procesos de vitest a la vez. Productos de test con `createTestProduct` / `createTestTier` de `src/tests/helpers.ts` (nunca modificar productos reales).
- Arreglar tests rotos dándoles un tier, nunca reintroduciendo un camino a costo.
- Commits conventional, terminando con `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. Pedido web con el `price_list_id` de una lista que solo es del bot (tier válido en `bot_price_list_id`, no en `price_list_id`) → debe rechazarse con `PRICE_TIER_NOT_FOUND` (Task 1).
2. Cookie de carrito con una línea vieja sin `priceListId` → `getCartWithDetails` la descarta y `GET /cart` reescribe la cookie sin ella (Task 2).
3. Tier que se desactiva (o lista que se desactiva) con la línea ya en el carrito → la línea desaparece, no se cobra a precio base (Task 2).
4. Catálogo web con búsqueda o filtro/orden por precio → el producto sin tier no aparece y `total` no lo cuenta (Task 3).
5. Producto cuyo único tier está en una lista inactiva → oculto en catálogo web y 404 en el detalle (Task 3).

---

### Task 1: Pedido — tier obligatorio en todos los canales

**Files:**

- Modify: `apps/api/src/modules/orders/order-pricing.ts` (opción `requireTier`, fallback `tier?.unitPrice ?? product.costPrice`, comentarios)
- Modify: `apps/api/src/modules/orders/order.domain.ts:179,211-215` (`CreateOrderOptions` y llamada a `priceOrderItems`)
- Modify: `apps/api/src/modules/bot/bot.domain.ts:276,416,438` (quitar `requireTier: true`)
- Test: `apps/api/src/tests/orders/order-pricing.test.ts`, más los tests de pedidos que rompan

**Interfaces:**

- Produces: `OrderPricingOptions = { priceChannel?: PriceChannel }` (sin `requireTier`); `CreateOrderOptions` sin `requireTier`. `priceOrderItems` devuelve el problema `PRICE_TIER_NOT_FOUND` para todo ítem sin tier del canal.

- [ ] **Step 1: Tests que fallan** en `order-pricing.test.ts` (con los mocks del archivo; `getTiersForCartItems` mockeado):
  - `it('web: ítem sin price_list_id → PRICE_TIER_NOT_FOUND')`: `priceOrderItems([{ product_id: 'prod-1', quantity: 1 }])` → `problems[0]` `toMatchObject({ code: 'PRICE_TIER_NOT_FOUND', product_id: 'prod-1', price_list_id: null })` y `lines` sin el ítem.
  - `it('web: lista que no es tier del producto → PRICE_TIER_NOT_FOUND')`: `price_list_id: 'pl-otra'` → mismo código con `price_list_id: 'pl-otra'`.
  - `it('web: con tier cobra el precio del tier, nunca el costo')`: `price_list_id: 'pl-unit'` → `lines[0].unit_price === 100` (costPrice del mock es 50).
- [ ] **Step 2: Correr** `bunx vitest run src/tests/orders/order-pricing.test.ts` → los dos primeros FAIL (hoy cobran a costo).
- [ ] **Step 3: Implementar**: en `priceOrderItems` todo ítem sin tier empuja `PRICE_TIER_NOT_FOUND` y `continue`; `unitPrice = tier.unitPrice`. Quitar `requireTier` de `OrderPricingOptions`, de `CreateOrderOptions` y de las tres llamadas del bot; actualizar los comentarios que hablan de "se vende a costo".
- [ ] **Step 4: Correr** el archivo → PASS.
- [ ] **Step 5: Test de integración** en `apps/api/src/tests/orders/order.service.test.ts` (o el archivo de pedidos web que ya crea órdenes por `createOrder`): `it('pedido web con la lista del bot (no web) → PRICE_TIER_NOT_FOUND')` usando `createTestProduct({ tiers: [{ minQuantity: 1, priceListId: webList, botPriceListId: botList }] })` con dos listas activas distintas (`createTestPriceList`), pidiendo con `price_list_id: botList` → rechaza `{ code: 'PRICE_TIER_NOT_FOUND' }`.
- [ ] **Step 6: Arreglar el resto**: correr `bunx vitest run src/tests/orders src/tests/bot src/tests/integration src/tests/payments` y, en cada test que ahora falla por pedir sin tier, darle tier (`createTestTier` / `createTestProduct` y mandar su `price_list_id`). Esperado: todo PASS salvo el baseline conocido `catalog.repository.test.ts > el precio efectivo sale del tier cuando existe` (no está en estas carpetas).
- [ ] **Step 7: `cd apps/api && bun run typecheck`** sin errores; **commit** `fix(orders): never price a web sale at cost`.

### Task 2: Carrito — sin líneas a costo

**Files:**

- Modify: `apps/api/src/modules/cart/cart.validator.ts` (`addToCartSchema.priceListId` obligatorio)
- Modify: `apps/api/src/modules/cart/cart.service.ts` (`addToCart`, `updateCartItem`, `getCartWithDetails`, comentarios "a costo")
- Modify: `apps/api/src/modules/cart/cart.repository.ts` (`getProductForCart`, `getProductsForCart`: quitar la columna `price` con su `COALESCE(..., p.cost_price)`), `cart.types.ts` (comentario de `price`)
- Test: `apps/api/src/tests/cart/cart.service.test.ts` y un test de ruta del carrito si existe en `src/tests/cart/`

**Interfaces:**

- Consumes: nada de Task 1.
- Produces: `AddToCartData.priceListId: string` (obligatorio). En `CartItemWithProduct`, `price` = `unitPrice` del tier de la línea. El row de producto del repositorio ya no trae `price`.

- [ ] **Step 1: Tests que fallan** en `cart.service.test.ts` (reemplazar `producto sin lista: suma unidades…` y `sin tier usa la presentación base`):
  - `it('addToCart sin priceListId → TIER_NOT_FOUND')`: `addToCart({ items: [] }, { productId: PRODUCT_ID, quantity: 1 } as AddToCartData)` rechaza `{ code: 'TIER_NOT_FOUND' }`.
  - `it('getCartWithDetails descarta la línea vieja sin priceListId')`: carrito `[{ productId, quantity: 2 }, { productId, quantity: 1, priceListId: 'pl-unit' }]` → `items` tiene una sola línea con `priceListId: 'pl-unit'`, `subtotal === 100`.
  - `it('getCartWithDetails descarta la línea cuyo tier ya no está activo')`: línea con `priceListId: 'pl-vieja'` (no está en `TIERS`) → `items` vacío, `subtotal === 0`.
  - `it('price de la línea es el precio unitario del tier')`: línea `pl-10` → `items[0].price === 80`.
  - `it('updateCartItem de una línea sin tier activo → TIER_NOT_FOUND')`: carrito con `pl-vieja` → rechaza `{ code: 'TIER_NOT_FOUND' }`.
  - Validator: `it('addToCartSchema exige priceListId')`: `addToCartSchema.safeParse({ productId: uuid, quantity: 1 }).success === false`.
- [ ] **Step 2: Correr** `bunx vitest run src/tests/cart` → FAIL los nuevos.
- [ ] **Step 3: Implementar**: `priceListIdSchema` sigue opcional para update/remove; `addToCartSchema` lo exige. `addToCart` y `updateCartItem` lanzan `TIER_NOT_FOUND` (mensaje actual) si la línea no tiene tier activo en `tiersMap`. `getCartWithDetails` hace `continue` para líneas sin tier activo (igual que las de cantidad 0), y usa `price: unitPrice`. `removeFromCart` no cambia (compatibilidad). El controller ya reescribe la cookie cuando el resumen difiere: no tocarlo.
- [ ] **Step 4: Correr** `bunx vitest run src/tests/cart` → PASS (ajustar los mocks de producto que tenían `price`).
- [ ] **Step 5: `bun run typecheck`** en `apps/api`; **commit** `fix(cart): drop at-cost lines and require a web price list`.

### Task 3: Catálogo web y detalle — ocultar productos sin lista web

**Files:**

- Modify: `apps/api/src/modules/catalog/catalog.repository.ts` (`effectivePriceSql`, `findPublicProducts`, `findPublicProductsByIds`, comentario de la línea 77)
- Modify: `apps/api/src/modules/products/product.service.ts` (`toPublicProduct`)
- Test: `apps/api/src/tests/catalog/catalog.repository.test.ts`, `catalog-search.test.ts`, `src/tests/products/product-public.test.ts`, `product-slug.route.test.ts`

**Interfaces:**

- Consumes: nada de Tasks 1-2.
- Produces: `function hasActiveTierSql(channel: PriceChannel): string` (privada del repositorio) → `EXISTS (SELECT 1 FROM product_price_tiers ppt JOIN price_lists pl ON pl.id = ppt.<columna del canal> WHERE ppt.product_id = p.id AND ppt.is_active = true AND pl.is_active = true AND pl.deleted_at IS NULL)`, columna desde `PRICE_LIST_COLUMN[channel]`. `effectivePriceSql(channel)` devuelve `'ep.tier_price'` en ambos canales. `toPublicProduct` lanza `AppError('PRODUCT_NOT_FOUND', 'Producto no encontrado', 404)` si no hay tiers web; `price = publicTiers[0].unitPrice`.

- [ ] **Step 1: Tests que fallan** (producto oculto = `createTestProduct({ tiers: [] })`; producto visible = `createTestProduct()`; ambos en la misma categoría de test vía `categoryId`):
  - `catalog.repository.test.ts` `it('web: no lista productos sin tier web y no los cuenta')`: `findPublicProducts({ category_id, include_out_of_stock: true })` → ids contienen el visible, no el oculto; `total === 1`.
  - `it('web: con filtro y orden por precio tampoco aparece')`: mismo con `min_price: 0, sort: 'price_asc'` → `total === 1`.
  - `it('web: producto con su único tier en una lista inactiva queda oculto')`: `createTestProduct({ tiers: [{ minQuantity: 1, priceListId: inactiveList.id }] })` con `createTestPriceList({ margin: 10, isActive: false })` → no aparece.
  - `it('web: findPublicProductsByIds omite el producto sin tier')` → `[]` para el oculto.
  - `it('bot: el producto sin lista del bot sigue listado')`: `createTestProduct({ tiers: [{ minQuantity: 1, botPriceListId: null }] })` con `{ channel: 'bot' }` → aparece (comportamiento actual del bot).
  - `catalog-search.test.ts` `it('web: la búsqueda no devuelve productos sin tier web')`: búsqueda por el `name` del oculto → `total === 0`.
  - `product-public.test.ts`: reemplazar `price cae a costPrice cuando el producto no tiene lista asignada` por `it('sin tiers web → PRODUCT_NOT_FOUND')` (`toPublicProduct` con `priceTiers: []` lanza `{ code: 'PRODUCT_NOT_FOUND' }`).
  - `product-slug.route.test.ts` `it('producto sin lista web → 404')`: `GET /api/products/slug/<slug del oculto>` → 404 `{ success: false, error: { code: 'PRODUCT_NOT_FOUND' } }`.
- [ ] **Step 2: Correr** `bunx vitest run src/tests/catalog src/tests/products` → FAIL los nuevos.
- [ ] **Step 3: Implementar**: en canal web, `findPublicProducts` agrega `hasActiveTierSql('web')` a `conditions` y `findPublicProductsByIds` al `WHERE`; `effectivePriceSql` sin `COALESCE(..., p.cost_price)`; `toPublicProduct` sin `costPrice` como precio. Ajustar los tests existentes que usaban productos sin tier esperando precio de costo.
- [ ] **Step 4: Correr** `bunx vitest run src/tests/catalog src/tests/products src/tests/bot` → PASS (salvo el baseline `el precio efectivo sale del tier cuando existe`, que hay que mirar: si ahora pasa o falla distinto, anotarlo en el reporte).
- [ ] **Step 5: `bun run typecheck`** en `apps/api`; **commit** `fix(catalog): hide products without a web price list`.

### Task 4: Web — siempre con presentación

**Files:**

- Modify: `apps/web/src/components/product/product-detail.tsx` (quitar la rama sin tiers: siempre `PriceTierSelector`; quitar imports y estado que queden sin uso)
- Delete: `apps/web/src/components/product/add-to-cart-button.tsx` (solo lo usa esa rama)
- Modify: `apps/web/src/stores/cart-store.ts` (`addItem(productId, quantity, priceListId: string)`), `apps/web/src/lib/services/cart.service.ts` (`addToCart(..., priceListId: string)`)
- Modify: `apps/web/src/components/product/product-card.tsx` (sin tier seleccionado el botón queda deshabilitado; pasa `selectedTier.priceListId`)

**Interfaces:**

- Consumes: Task 2 (`priceListId` obligatorio al agregar).

- [ ] **Step 1: Implementar** los cambios listados. `QuantitySelector` se sigue usando en `cart-item.tsx`: no borrarlo.
- [ ] **Step 2: Verificar** desde la raíz: `bun typecheck` y `bun lint` sin errores; `bun run build:web` OK.
- [ ] **Step 3: Commit** `fix(web): always add to cart with a presentation`.

### Task 5: Cierre

- [ ] **Step 1:** Suite completa de la API una vez: `cd apps/api && bunx vitest run`. Esperado: todo PASS salvo el baseline conocido (o con él resuelto, según Task 3).
- [ ] **Step 2:** En `CLAUDE.md` (raíz del repo), sección "Reglas de Negocio Críticas › Precios", agregar: `6. Web: sin lista de precio web activa el producto no se muestra ni se vende (nunca a costo)`. Commit `docs: web never sells at cost`.
