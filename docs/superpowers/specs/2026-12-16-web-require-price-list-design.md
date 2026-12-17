# La web nunca vende a costo — diseño

Fecha: 2026-12-16 · Rama: `fix/web-require-price-list` (desde `develop`)

## Por qué

El checkout web cobra `cost_price` (sin margen) cuando un ítem llega sin `price_list_id` o con una
lista que no es un tier web activo del producto (`order-pricing.ts`, fallback
`tier?.unitPrice ?? product.costPrice`). La web normal siempre manda una lista válida, pero un pedido
armado a mano (devtools, script) compra a costo y se paga por Mercado Pago como un pedido normal.
Además, los productos sin ninguna lista web se muestran y venden a costo a propósito (placeholder
de julio 2026), lo que expone el costo al público.

## Decisiones del usuario

- **Opción 2:** exigir siempre un tier web válido. Sin lista válida el pedido se rechaza, también para
  productos que no tienen ninguna lista web.
- **Opción 1 (catálogo):** un producto sin lista web **no aparece en la web** (listado, búsqueda,
  detalle) hasta que se le asigne una.

## Objetivos

1. **Pedido web:** ningún ítem se cobra a costo. `priceOrderItems` exige tier en todos los canales;
   sin tier → `PRICE_TIER_NOT_FOUND` (el error y el mensaje que ya usa el bot). Se elimina el fallback
   a `cost_price` y la opción `requireTier` (ya no hay camino que venda a costo).
2. **Carrito (cookie):**
   - Agregar exige `priceListId` y un tier web activo (`TIER_NOT_FOUND` como hoy si no existe).
   - Al leer el carrito, las líneas sin tier web activo (las viejas "a costo" o las de un tier que se
     desactivó) se descartan igual que hoy las que se quedan sin stock; `GET /cart` reescribe la
     cookie sin ellas. Así nunca llegan al checkout.
3. **Catálogo web** (`GET /api/catalog/products`, `findPublicProductsByIds` canal web): solo productos
   con tier web activo; el precio efectivo web deja de caer a `cost_price`. Filtros y orden por precio
   siguen igual sobre ese precio.
4. **Detalle** (`GET /api/products/slug/:slug`): un producto sin tiers web responde 404
   `PRODUCT_NOT_FOUND` (la página ya hace `notFound()`); `toPublicProduct` deja de usar `costPrice`
   como precio.

## No objetivos

- El bot no cambia: su catálogo ya muestra los productos sin lista del bot sin precio y no los vende.
- Pedidos de admin no cambian (ya exigen lista).
- Conteos de productos por categoría/marca no se tocan.
- Sin aviso nuevo en el admin de "productos sin lista web".
- El detalle por slug no filtra `is_active` hoy; no se cambia acá.

## Anti-objetivos

- Que quede cualquier camino público que muestre o cobre `cost_price`.
- Que un cliente con una línea vieja en el carrito llegue al pago y recién ahí falle.

## Enfoques considerados

- **Exigir lista solo si el producto tiene listas web** (opción 1 original): cerraba el agujero pero
  seguía vendiendo a costo los productos sin lista. Descartado por el usuario.
- **Usar la presentación más chica si falta la lista:** cobra un precio que el cliente no eligió.
  Descartado.
- **Mostrar los productos sin lista "sin precio" con "Consultar precio":** más cambios en la web
  (tarjetas, detalle, orden y filtros con precio nulo). El usuario eligió ocultarlos.

## Lo que queda al builder

- Ajustar los tests existentes que crean productos sin tier y piden por web (ahora necesitan tier).
- Tipos: `price` público ya no puede venir de `cost_price`; si algún tipo lo marcaba opcional/nullable
  por el bot, mantener el del bot.
- En la web, `addItem`/`addToCart` pasan a requerir `priceListId` en el tipo si el cambio es directo.

## Deploy

Antes del deploy, en prod, ver cuántos productos activos quedan ocultos:

```sql
SELECT count(*) FROM products p
WHERE p.is_active AND p.deleted_at IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM product_price_tiers t JOIN price_lists pl ON pl.id = t.price_list_id
    WHERE t.product_id = p.id AND t.is_active AND pl.is_active AND pl.deleted_at IS NULL);
```

En dev (copia del catálogo de prod) son 65 de 324 activos (45 con stock). Asignarles lista web
(asignación masiva) antes o después del deploy; mientras tanto no se ven en la web.
