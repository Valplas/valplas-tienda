# Listas de precio por canal: web y bot de WhatsApp

Fecha: 2026-12-14 · Rama: `feature/bot-price-lists` (desde `develop`)
Origen: pedidos del equipo del bot (`pedidos-al-backend-121226.md`) y decisiones del usuario.

Marcas: **[U]** lo decidió el usuario. **[P]** es propuesta nuestra: se puede corregir al revisar.

## Intención

Hoy el bot de WhatsApp vende con las mismas listas de precio que la tienda web. El negocio quiere
**precios propios para el bot**, administrados desde el panel, sin duplicar productos ni
presentaciones. Es la primera mitad de "configuración separada por canal". La segunda, el flete
propio por km del bot, es otro proyecto con su propio diseño y PR.

## Objetivos

1. Cada presentación de un producto (unidad, bulto, pallet) tiene una lista para la web y otra para
   el bot. **[U]**
2. `/api/bot` (catálogo, cotización y pedidos) usa solo las listas del bot.
3. El admin carga las listas del bot por producto y en forma masiva.
4. La web (catálogo, carrito, checkout) y los pedidos creados por un admin funcionan igual que hoy.

## No objetivos

- Flete por km y tabs Web/Bot en Envíos (proyecto siguiente).
- Costo o stock por canal: siguen siendo únicos. **[U]**
- Presentaciones distintas por canal: son las mismas. **[U]**
- Un tercer canal (mostrador, Mercado Libre). Si aparece, se rediseña.
- Quitar listas del bot en forma masiva. Se quitan por producto.
- Cambiar qué pasa en la web con un producto sin lista (hoy se vende a costo).
- Cambiar `copy-prod-to-dev`. Su trabajo es reemplazar dev con prod, y eso incluye las listas del bot (ver
  Puesta en marcha). **[P]**

## Anti-objetivos (sería un fracaso aunque funcione)

- Que la web muestre o cobre un precio del bot, o al revés.
- Que `/quote` y `POST /orders` del bot cobren distinto para los mismos ítems.
- Que guardar los precios web de un producto borre los del bot.
- Que editar un pedido del bot cambie cuántas unidades trae un bulto.
- Exponer en una ruta pública el costo, el margen, el nombre de una lista o un precio del bot.

## Restricciones

- Migración nueva **061**, con rollback comentado. Nunca editar existentes.
- Las migraciones se corren a mano en dev y en prod: los workflows de deploy que las correrían fallan. Staging
  usa la base de dev. `main` ya tiene el código del bot y del catálogo v2 (hasta la migración 060).
- Requests de `/api/bot` en snake_case, respuestas en camelCase. Sin N+1. Botones async con loading.
- El contrato de `/api/bot` no cambia de forma: cambian los valores.

## Enfoques considerados

| Enfoque                                                        | A favor                                                                                       | En contra                                                                                                                                    |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. Columna `bot_price_list_id` en `product_price_tiers`** ✅ | Una fila = una presentación con dos listas. No se desincronizan. Las consultas web no cambian | Un tercer canal pediría otra columna                                                                                                         |
| 2. Tabla intermedia `bot_product_price_tiers`                  | Más separado. Tampoco toca las consultas web                                                  | Guardar tiers hoy borra y recrea filas: editar la web borraría los precios del bot. Pide reescribir ese guardado, otro trigger y un join más |
| 3. Filas duplicadas con un campo `canal`                       | Sirve para N canales                                                                          | Repite presentaciones y nombres, que pueden divergir. Una consulta web sin el filtro mostraría precios del bot                               |

**Elegido por el usuario: el 1.**

## Diseño

### Datos (migración 061)

- `product_price_tiers.bot_price_list_id UUID NULL REFERENCES price_lists(id)`, mismo comportamiento de
  borrado que `price_list_id`. `NULL` = el bot no ofrece esa presentación. **[U]**: sin precio cargado,
  no se vende; no se usa el precio web como reemplazo.
- `UNIQUE (product_id, bot_price_list_id) DEFERRABLE INITIALLY IMMEDIATE`. El bot identifica una
  presentación por (producto, lista): repetir la lista haría ambigua la compra. Los `NULL` no chocan
  entre sí. `DEFERRABLE` hace que se valide al final de la sentencia, así un `UPDATE` masivo puede
  intercambiar listas entre presentaciones.
- Índice sobre `bot_price_list_id` (FK).
- El trigger `product_price_tiers_catalog_bump` ya cubre la columna: cambiar una lista del bot sube
  `catalogVersion`.
- Sin carga inicial: todas las filas quedan en `NULL`.

### Regla de precio por canal

- Tipo `PriceChannel = 'web' | 'bot'`. El canal elige la columna desde un mapa fijo, nunca por texto
  recibido en un request.
- Canal del pedido → canal de precio: `whatsapp` → `bot`; `web`, `admin` y `legacy` → `web`.
- La fórmula no cambia: `TRUNC(cost_price * (1 + margin / 100), 2)`.
- Una presentación está disponible para el bot si el tier está activo y su lista del bot existe, está
  activa y no está borrada. Desactivar o borrar esa lista la saca de la venta en el bot, sin caer a otra.
- Cada canal depende solo de su lista: si se desactiva la lista web de una presentación, el bot la sigue
  vendiendo con la suya. **[P]**

### API del bot

Reciben el canal `bot`: `findPublicProducts`, `findPublicProductsByIds`, `getActiveTiersByProductIds`,
`getTiersForCartItems`, `priceOrderItems` y `order.domain.createOrder` (cuando el canal es `whatsapp`).
Los llamadores web no cambian.

- **Presentaciones:** solo las que tienen lista del bot. `summary`, `savingsPercent` y `description` se
  calculan con los precios del bot.
- **Producto sin ninguna lista del bot:** sigue apareciendo, con `presentations: []`, `summary: null` y
  `purchasable: false`. Es el comportamiento actual para productos sin lista. **[P]**
- **Orden por precio (`sort`):** usa el precio del bot. Un producto sin precio del bot va al final, en los dos
  sentidos. No se usa el costo como reemplazo, a diferencia de la web. **[P]** El bot no tiene filtros
  `min_price`/`max_price` y no se agregan.
- **Precio de referencia del producto:** el de la menor presentación con lista del bot.
- **Pedido con una lista que no es del bot para ese producto:** `PRICE_TIER_NOT_FOUND`, como hoy.
- **Solo el bulto tiene precio:** el bot vende múltiplos del bulto. Otras cantidades dan
  `UNITS_NOT_ACHIEVABLE`, como hoy.
- **Pedidos ya creados:** no cambian. El link de pago usa los precios guardados en el pedido.

### Edición de pedidos por el admin

Al editar un pedido, `resolveAdminItemPricing` busca el tamaño del bulto por (producto, lista) en los
tiers y, si no lo encuentra, usa 1. Con listas del bot, un bulto de 10 pasaría a contar como 1 unidad.
Nueva regla para `updateAdminOrder`:

1. Si (producto, lista) ya estaba en el pedido, conserva `bundle_size_snapshot` y
   `presentation_label_snapshot` de esa línea. Vale para todos los canales. Cubre también los pedidos WSP
   anteriores a este cambio, que usaron listas web, y las listas cambiadas después de la compra. **[P]**
2. Si es un ítem nuevo, busca el tier en el canal de precio del pedido (`orders.sales_channel`).
3. Si no hay tier, bulto = 1, como hoy.

El precio se recalcula igual que hoy, con costo y margen actuales. `createAdminOrder` no cambia: usa `web`.

### API de administración

- **`GET /products/:id/price-tiers`**: suma `botPriceListId`, `botPriceListName` y `botUnitPrice` (`null` sin
  lista). Hoy es **pública** y ya muestra el nombre de la lista. Solo la usa el formulario del panel, así
  que pasa a exigir rol `admin` u `owner`. **[P]**
  - Devuelve todas las presentaciones, también si su lista web o del bot está inactiva o borrada. En ese caso
    el precio de esa columna va en `null` y se indica que la lista no está activa. Hoy una presentación con la
    lista web inactiva no aparece en el panel y se borra al guardar, sin aviso. **[P]**
- **`PUT /products/:id/price-tiers`**: cada tier acepta `botPriceListId` opcional.
  - UUID = asignar. `null` = el bot no la vende. **Campo ausente = conservar** la que tenía la presentación
    con esa cantidad. Protege durante el deploy, cuando el panel viejo todavía no manda el campo.
  - Una lista nueva en cualquiera de las dos columnas tiene que estar activa. Una inactiva se acepta solo si esa
    presentación ya la tenía: si no, el producto no se podría guardar hasta cambiarla.
  - No se repite una lista del bot entre presentaciones del producto. Se valida también contra las
    conservadas. Error legible, no un 500 por la constraint.
  - Una lista puede estar a la vez en la columna web y en la del bot, incluso en presentaciones distintas.
  - Todo el reemplazo corre en **una transacción**. Hoy el borrado y la inserción van sueltos: si falla la
    inserción, el producto queda sin precios.
- **Asignación masiva web** (`bulk-preview`, `bulk-confirm`): sin cambios. Al sobrescribir una lista web, la
  del bot queda intacta. Una presentación nueva nace sin lista del bot.
- **Asignación masiva bot** (dos rutas nuevas: vista previa y confirmación, rol `admin` u `owner`). Recibe
  pares "lista web → lista del bot" y el mismo filtro (todos, categoría o marca). **[P]**
  - Se asigna por lista web y no por cantidad: los bultos cambian de tamaño según el producto (10, 20,
    50…) y con una fila por lista se cubren todos.
  - Nunca crea presentaciones ni toca la lista web.
  - Dos listas web pueden ir a la misma lista del bot.
  - **Conflicto:** la presentación ya tiene otra lista del bot. Se elige omitir o sobrescribir, como en la web.
  - **Choque:** el resultado repetiría una lista del bot dentro del producto. Ese producto se saltea entero
    y se informa, también al sobrescribir.
  - La confirmación recalcula todo en el servidor, en una transacción y sin una consulta por producto.
    Devuelve presentaciones asignadas, omitidas y productos salteados por choque.

### Panel

**Producto** (`price-tiers-section.tsx`): la misma tabla, con dos columnas de lista y su precio.

```
Bulto   Nombre        Lista web              Lista bot WhatsApp
1       Paquete x10   [Lista A (30%)] $21.836   [Lista D (25%)] $20.996
10      Bulto         [Lista B (17%)] $19.672   [No se vende  ]     —
50      Pallet        [Lista C (7%) ] $18.033   [Lista E (5%) ] $17.696
```

- La lista web sigue siendo obligatoria. La del bot arranca en "No se vende".
- Una lista asignada pero inactiva se muestra con su nombre y "(inactiva)", sin precio.
- En mobile la tabla se desplaza en horizontal, como hoy.

**Asignación masiva** (`/admin/productos/asignar-precios`): tabs **Web** y **Bot WhatsApp**. **[U]** (tabs)

- Web: la pantalla actual.
- Bot: el mismo filtro y una fila por lista activa.

```
[ Web ] [ Bot WhatsApp ]

¿A qué productos aplicar?   (Todos) (Por categoría) (Por marca)

Donde la web usa…      …el bot usa                     [Copiar listas de la web]
Lista A (30%)          [Lista D (25%)]
Lista B (17%)          [Sin cambios  ]
Lista C (7%)           [Lista E (5%) ]

[Ver vista previa]
```

- "Copiar listas de la web" completa cada fila con la misma lista. Sirve para que el bot arranque con los
  precios web y después ajustar.
- La vista previa muestra cuántas presentaciones se asignan, los conflictos y los productos salteados.

### Documentación

- `docs/BOT_API.md`: los precios y `priceListId` son del canal bot; un producto puede no tener todas sus
  presentaciones; no hay que guardar `priceListId` entre versiones del catálogo.
- `docs/API_ENDPOINTS.md`: cambios de `price-tiers` y rutas nuevas.

## Puesta en marcha

Igual en staging y en prod:

1. Correr 061 **antes** de desplegar el código. La columna es nueva y opcional: el código viejo sigue andando.
   Al revés no: el código nuevo falla sin la columna.
2. Desplegar. Desde ese momento el bot **no vende nada** hasta cargar sus listas. **[U]** aceptado. Avisar antes
   al equipo del bot.
3. Cargar las listas con la asignación masiva. "Copiar listas de la web" deja al bot vendiendo con los precios de
   hoy en un paso, y después se ajusta. `catalogVersion` sube sola y el bot vuelve a descargar.

**Copias prod → dev:** `copy-prod-to-dev --catalog` trae los tiers de prod, así que pisa las listas del bot
cargadas en staging. Si en prod están vacías, o prod no tiene la 061, el bot de staging deja de vender hasta
repetir el paso 3. Lo mismo pasa hoy con cualquier dato del catálogo cargado solo en dev, como la unidad de venta.

## Criterios de aceptación

1. Con listas distintas por canal para el mismo producto, `GET /api/catalog/products` da el precio web y
   `GET /api/bot/catalog/products` el del bot, también al ordenar por precio.
2. Para los mismos ítems, `/quote` y `POST /orders` del bot dan el mismo total, con `units` y con `price_list_id`.
   La línea guarda la lista del bot.
3. El checkout web del mismo producto cobra la lista web.
4. Sin lista del bot: `purchasable: false`, sin presentaciones, y pedirlo da `PRICE_TIER_NOT_FOUND`.
5. Editar un pedido WSP con 2 bultos de 10 conserva 20 unidades, también si la lista del bot cambió después o
   si el pedido es anterior a la migración.
6. Guardar un producto sin mandar `botPriceListId` conserva las listas del bot. La masiva web también.
7. Si falla el guardado de un producto, quedan los precios anteriores.
8. Masiva bot: asigna bultos de distinto tamaño con una sola fila, respeta omitir o sobrescribir, puede
   intercambiar dos listas, y saltea e informa los choques.
9. `GET /products/:id/price-tiers` sin sesión da 401.
10. Cambiar solo una lista del bot sube `catalogVersion`.
11. Con la lista web de una presentación inactiva, el bot la sigue vendiendo, el panel la muestra y guardar el
    producto no la borra.

## Queda a criterio de quien construye

Nombres de rutas, funciones y archivos; forma exacta del SQL; cómo se pasa el canal entre funciones; textos
menores de la interfaz; organización de los tests, siempre que cubran los criterios de arriba.
