# API del bot de WhatsApp (canal WSP)

Contrato entre la API de Valplas y el bot de WhatsApp, que corre como servicio aparte. El bot consulta
productos, stock y precios, identifica al cliente por su teléfono, cotiza el envío, crea la orden y le
manda al cliente el link de pago de Mercado Pago. La API le avisa al bot por webhook cuando cambia el
estado de una orden.

Las órdenes del bot tienen número `WSP-YYYYMMDD-NNNNNN` y `salesChannel = "whatsapp"`. Precio, stock,
envío y pago salen de los mismos servicios que usa el checkout web.

| Ambiente | Base URL                                                |
| -------- | ------------------------------------------------------- |
| Local    | `http://localhost:3001/api/bot`                         |
| Develop  | `https://valplas-tienda-develop.up.railway.app/api/bot` |

Swagger: `GET /api/docs`, tag **Bot**.

### Resumen de endpoints

Todos van bajo la base URL y llevan el header `X-Api-Key`.

| Método | Ruta                                                                                                               | Para qué                                                      |
| ------ | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| GET    | [`/catalog/status`](#get-catalogstatus)                                                                            | Versión del catálogo: saber cuándo volver a descargarlo       |
| GET    | [`/catalog/categories`](#get-catalogcategories)                                                                    | Árbol de categorías                                           |
| GET    | [`/catalog/products`](#get-catalogproducts)                                                                        | Buscar o listar productos (texto libre del cliente)           |
| GET    | [`/catalog/products/:id`](#get-catalogproductsid)                                                                  | Detalle de un producto con precio y stock actuales            |
| GET    | [`/store/info`](#get-storeinfo)                                                                                    | Horarios, reparto, medios de pago y contacto del negocio      |
| POST   | [`/customers`](#post-customers-buscar-o-crear-por-teléfono)                                                        | Buscar o crear el cliente por teléfono                        |
| GET    | [`/customers/by-phone/:phone`](#get-customersby-phonephone)                                                        | Buscar el cliente sin crearlo                                 |
| GET    | [`/customers/:id/addresses`](#get-customersidaddresses)                                                            | Direcciones del cliente                                       |
| POST   | [`/customers/:id/addresses`](#post-customersidaddresses)                                                           | Agregar una dirección                                         |
| PUT    | [`/customers/:id/addresses/:addressId/location`](#14-ubicación-por-whatsapp-cuando-no-podemos-ubicar-la-dirección) | Fijar la ubicación de WhatsApp de una dirección no ubicada    |
| GET    | [`/customers/:id/orders`](#get-customersidorders)                                                                  | Historial de órdenes del cliente                              |
| POST   | [`/quote`](#post-quote)                                                                                            | Cotizar el carrito: precios, stock y envío (no crea nada)     |
| POST   | [`/orders`](#post-orders)                                                                                          | Crear la orden y obtener el link de pago                      |
| GET    | [`/orders/:orderNumber`](#get-ordersordernumbercustomer_id)                                                        | Estado y detalle de una orden                                 |
| POST   | [`/orders/:orderNumber/payment-link`](#post-ordersordernumberpayment-link)                                         | Generar un link de pago nuevo                                 |
| POST   | [`/orders/:orderNumber/cancel`](#post-ordersordernumbercancel)                                                     | Cancelar una orden sin pagar                                  |
| ←      | [Webhook `order.status_changed`](#7-webhook-saliente-api--bot)                                                     | La API le avisa al bot cada cambio de estado de una orden WSP |

---

## 1. Autenticación

Mandá el header `X-Api-Key: <key>` en todos los requests. El equipo de Valplas te pasa la key por un
canal privado.

- La key es solo para server-to-server: no la pongas en un cliente web ni la loguees.
- **Rotación:** la API acepta varias keys a la vez (variable `BOT_API_KEYS`). Se agrega la nueva, el bot
  pasa a usarla y después se da de baja la vieja, sin cortar el servicio.
- Sin key o con una key inválida: `401 INVALID_API_KEY`. Si la API del bot está deshabilitada en ese
  ambiente: `503 BOT_API_DISABLED`.
- No uses cookies ni token CSRF: estas rutas no los usan.

```bash
curl -H "X-Api-Key: $VALPLAS_BOT_KEY" \
  "https://valplas-tienda-develop.up.railway.app/api/bot/catalog/status"
```

## 2. Convenciones

- **Requests en `snake_case`, respuestas en `camelCase`**: se manda `customer_id`, se recibe `customerId`.
- **Respuesta exitosa:** `{ "success": true, "data": … }`
- **Respuesta paginada:**
  `{ "success": true, "data": [ … ], "pagination": { "page", "limit", "total", "totalPages", "hasMore" } }`.
  Se pagina con `page` (desde 1) y `limit` (hasta 50; por defecto 10).
- **Error:** `{ "success": false, "error": { "code", "message", "details"? } }`. Lógica del bot sobre
  `code`, nunca sobre `message` (el texto puede cambiar). Ver la [tabla de errores](#9-errores).
- **Montos:** números en pesos argentinos (ARS) con hasta 2 decimales. Ej: `12450.5` = $12.450,50.
- **Teléfonos:** E.164 (`+5491122334455`). La API también acepta el `wa_id` de WhatsApp tal cual llega
  (`5491122334455`, sin `+`).
- **Fechas:** ISO 8601 en UTC (`2026-11-16T18:30:00.000Z`).
- **Validación:** un body o query inválido devuelve
  `400 VALIDATION_ERROR` con `details.issues: [{ path, message }]`.
- **Strings:** todos los strings que recibe la API se normalizan en el servidor (se recortan los
  espacios al principio y al final), excepto las contraseñas.
- **Textos listos:** los campos `summary`, `label` y `description` de catálogo y cotización vienen
  redactados y con los montos formateados (`$46.980`, `$5.872,50`). Mostralos tal cual en lugar de
  componerlos. Los campos numéricos siguen siendo la fuente para cálculos.

## 3. Flujo recomendado

```
Cliente (WhatsApp)        Bot                                API Valplas                     Mercado Pago
       |  "hola"           |                                      |                                |
       |------------------>| POST /customers {phone, first_name}  |                                |
       |                   |------------------------------------->| busca por teléfono o crea      |
       |                   | GET /customers/:id/addresses         |                                |
       |                   |------------------------------------->|                                |
       |  "bolsas 40x50"   | GET /catalog/products?search=…       |                                |
       |------------------>|------------------------------------->|                                |
       |  elige y cantidad | (carrito en el estado del bot)       |                                |
       |                   | POST /quote {items, address}         |                                |
       |                   |------------------------------------->| precios, stock, envíos         |
       |  confirma         | POST /orders {…, idempotency_key}    |                                |
       |------------------>|------------------------------------->| crea WSP-…, reserva stock ---->| preferencia
       |  link de pago     |<------------------ { order, paymentUrl }                              |
       |<------------------|                                      |                                |
       |  paga ------------------------------------------------------------------------------------>|
       |                   |                                      |<----------- webhook de pago ---|
       |                   |<--- webhook order.status_changed ----| (payment_confirmed, processing)|
       |  "¡pago recibido!"|                                      |                                |
       |<------------------|                                      |                                |
```

1. **Identificar al cliente:** `POST /customers` con el `wa_id` y el nombre del perfil de WhatsApp. Si el
   teléfono ya existe (web, CRM o una charla anterior) devuelve ese cliente. Si no, lo crea. Guardá el
   `customer.id` en la sesión del bot.
2. **Dirección de envío:** `GET /customers/:id/addresses`. Si no tiene ninguna, o quiere otra, pedile los
   datos y creala con `POST /customers/:id/addresses`. `isDeliverable: false` = no podemos enviar a esa
   dirección (no se pudo ubicar o está más lejos que el máximo; ver [§13](#13-cambios-por-envío-por-distancia-2026-12)).
3. **Catálogo:** `GET /catalog/products?search=…` (o por `category_id`). Mostrá las **presentaciones**
   de cada producto (ver §4).
4. **Carrito:** lo guarda el bot. La API no tiene carrito para este canal.
5. **Cotizar:** `POST /quote` con los ítems y la dirección. Devuelve precio actual, stock por línea y las
   opciones de envío con su costo. El cliente elige una.
6. **Crear la orden:** `POST /orders` con una `idempotency_key` (ver §6). Devuelve la orden y el
   `paymentUrl` de Mercado Pago.
7. **Pago:** mandá el `paymentUrl`. Cuando Mercado Pago confirma, la API te avisa por webhook (§7).
8. **Postventa:** `GET /orders/:orderNumber` para el estado. Si el cliente perdió el link,
   `POST /orders/:orderNumber/payment-link`. Si quiere cancelar antes de pagar,
   `POST /orders/:orderNumber/cancel`.

## 4. Presentaciones y bultos

Un producto se vende en una o más **presentaciones**. Cada una tiene una lista de precios y un tamaño de
bulto (`bundleSize`, en unidades): por ejemplo, el paquete suelto (1) o un bulto de 10 paquetes. La
presentación de menor `bundleSize` es la **base** (la unidad de venta del producto) y las demás son bultos.

Los precios y el `priceListId` son los de las **listas del bot**, que se configuran aparte de las de la web.
Un producto puede no tener todas sus presentaciones disponibles en el bot, o ninguna (`purchasable: false`).
No guardes un `priceListId` entre versiones del catálogo: cuando cambia una lista del bot, `catalogVersion`
sube y los ids pueden dejar de ser válidos.

```json
"unit": { "label": "paquete", "contains": { "quantity": 100, "of": "bolsas" } },
"presentations": [
  {
    "priceListId": "6b1f…", "bundleSize": 1, "unitPrice": 5872.5, "bundlePrice": 5872.5,
    "availableBundles": 240,
    "label": "Paquete", "contains": "100 bolsas", "savingsPercent": 0,
    "description": "Paquete de 100 bolsas: $5.872,50"
  },
  {
    "priceListId": "a92c…", "bundleSize": 10, "unitPrice": 4698, "bundlePrice": 46980,
    "availableBundles": 24,
    "label": "Bulto", "contains": "10 paquetes (1.000 bolsas)", "savingsPercent": 20,
    "description": "Bulto de 10 paquetes (1.000 bolsas): $46.980 ($4.698 c/paquete, 20% menos)"
  }
]
```

| Campo            | Descripción                                                                                                                                                       |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `unit`           | Producto: unidad de venta (`label`) y qué trae cada una (`contains`). `null` si el producto no los define. Si solo se cargó el contenido, `label` vale `"unidad"` |
| `summary`        | Producto: texto listo con todas las presentaciones (`"<nombre> viene en: <descripción>; <descripción>"`). `null` si no tiene                                      |
| `unitPrice`      | Precio por **unidad** (la unidad de venta) en esa presentación                                                                                                    |
| `bundlePrice`    | Precio del bulto completo = `unitPrice × bundleSize`                                                                                                              |
| `label`          | Nombre de la presentación (`"Paquete"`, `"Bulto"`, `"Bulto x12"`). Lo define Valplas; nunca es `null`                                                             |
| `contains`       | Qué trae el bulto (`"10 paquetes (1.000 bolsas)"`). `null` si no hay datos de la unidad                                                                           |
| `savingsPercent` | Ahorro por unidad frente a la presentación base, en puntos enteros (la base y los empates dan 0)                                                                  |
| `description`    | Texto listo para mostrar con nombre, contenido, precio y ahorro                                                                                                   |

**Cómo responder "¿cómo viene X?"**: mostrá `summary` (todo el producto) o el `description` de la
presentación que corresponda. **No compongas los textos vos**: los montos, los plurales y los porcentajes
ya vienen formateados y pueden cambiar de fórmula sin aviso. Si un campo de texto es `null`, omitilo.

Ejemplo de `GET /catalog/products/:id`:

```json
{
  "success": true,
  "data": {
    "product": {
      "id": "3f6c…",
      "sku": "BOL-6090-N",
      "name": "Bolsa Residuo 60x90 Negra",
      "slug": "bolsa-residuo-60x90-negra",
      "imageUrl": "https://…/bolsa-residuo.webp",
      "availableStock": 240,
      "inStock": true,
      "category": { "id": "…", "name": "Bolsas y Films" },
      "brand": { "id": "…", "name": "Valplas" },
      "purchasable": true,
      "unit": { "label": "paquete", "contains": { "quantity": 100, "of": "bolsas" } },
      "summary": "Bolsa Residuo 60x90 Negra viene en: Paquete de 100 bolsas: $5.872,50; Bulto de 10 paquetes (1.000 bolsas): $46.980 ($4.698 c/paquete, 20% menos)",
      "presentations": [
        {
          "priceListId": "6b1f…",
          "bundleSize": 1,
          "unitPrice": 5872.5,
          "bundlePrice": 5872.5,
          "availableBundles": 240,
          "label": "Paquete",
          "contains": "100 bolsas",
          "savingsPercent": 0,
          "description": "Paquete de 100 bolsas: $5.872,50"
        },
        {
          "priceListId": "a92c…",
          "bundleSize": 10,
          "unitPrice": 4698,
          "bundlePrice": 46980,
          "availableBundles": 24,
          "label": "Bulto",
          "contains": "10 paquetes (1.000 bolsas)",
          "savingsPercent": 20,
          "description": "Bulto de 10 paquetes (1.000 bolsas): $46.980 ($4.698 c/paquete, 20% menos)"
        }
      ]
    }
  }
}
```

### Cómo pedir: por presentación o por unidades

Cada ítem de `/quote` y `/orders` tiene **uno de dos formatos**, y no se pueden mezclar **dentro de un
mismo ítem** (un ítem con `units` junto con `price_list_id` o `quantity` responde `400 VALIDATION_ERROR`). Entre
ítems distintos sí se pueden combinar.

| Formato                                               | Significado                                                                                                                                                                              |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{ product_id, price_list_id, quantity }` (histórico) | `quantity` = cantidad de **bultos** de esa presentación (3 bultos de 10 = `quantity: 3`). `price_list_id` obligatorio. Sigue funcionando igual que siempre (las claves extra se ignoran) |
| `{ product_id, units }` (nuevo)                       | `units` = unidades de venta (1 a 100000). El servidor elige la combinación **exacta más barata** de presentaciones                                                                       |
| `{ product_id, units, backorder_units }`              | Igual, vendiendo hasta `backorder_units` unidades **sin stock** que el equipo confirmó reponer (faltante confirmado, ver [§16](#16-faltantes-confirmados-backorder_units-2026-12))       |

- Con `units`, la API reparte las unidades en presentaciones sin pasarse ni quedarse corta. Pedir 12
  paquetes cuesta 1 bulto de 10 + 2 paquetes (no 12 paquetes sueltos).
- Si el mismo producto aparece en varios ítems `units`, se planifican **juntos** (suma de unidades): el
  desglose completo va en el primero y los demás vuelven con `mergedInto` (ver `requested` en §5).
- Si no existe una combinación exacta (por ejemplo, el producto solo se vende en bultos de 10 y el cliente
  pide 12), la API responde `UNITS_NOT_ACHIEVABLE` con las cantidades alcanzables más cercanas
  (`nearestBelow` y `nearestAbove`): ofrecele esas.
- Las presentaciones cuya lista de precios está repetida en el mismo producto no entran en el armado por
  unidades (el precio se resuelve por producto y lista, y sería ambiguo). Es una situación de datos que el
  admin ya no puede cargar; si un producto quedó así y no queda ninguna presentación utilizable, la
  respuesta es `PRICE_TIER_NOT_FOUND`.
- **Cotizar y ordenar cobran lo mismo**: `/quote` y `/orders` arman las presentaciones con la misma
  función. Si entre ambos pasos cambiaron las presentaciones del producto y el plan ya no coincide con lo
  que se cobraría, `/orders` responde `409 UNITS_PLAN_MISMATCH` (nunca cobra otra cantidad): volvé a
  cotizar y mostrale el nuevo total al cliente.

### Reglas generales

- En el formato por presentación, **`price_list_id` es obligatorio**. Si la lista no corresponde a ese
  producto, la API responde `PRICE_TIER_NOT_FOUND`.
- Un producto con `purchasable: false` no se puede pedir por el bot: o no tiene presentaciones (lista del bot) o no tiene
  stock (`availableStock` es 0).
- Precios y `priceListId` son los del canal bot; sin lista del bot, la presentación no se ofrece (no se usa el precio web).
- `availableBundles` = stock disponible ÷ `bundleSize`. El stock real se valida al crear la orden.
- Por defecto el catálogo solo lista productos activos **con stock**. Con `include_out_of_stock=true`
  también lista los agotados (ver `GET /catalog/products`).
- **Cambio de contrato:** `purchasable` ahora es `true` solo si el producto tiene presentaciones **y**
  `availableStock > 0`. Antes, un producto agotado devuelto por `GET /catalog/products/:id` decía
  `purchasable: true`. Es el único cambio de significado; el resto de los campos nuevos (`unit`,
  `summary`, y `label`, `contains`, `savingsPercent`, `description` en cada presentación) son opcionales
  y se pueden ignorar.

## 5. Endpoints

### Catálogo

#### `GET /catalog/categories`

Árbol de categorías activas.

```json
{ "success": true, "data": { "categories": [
  { "id": "…", "name": "Bolsas y Films", "slug": "bolsas-y-films", "children": [ … ] }
] } }
```

#### `GET /catalog/products`

| Query                  | Tipo                                                                          | Descripción                                                                                                               |
| ---------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `search`               | string                                                                        | Texto del cliente tal cual (máx. 100). Ver [Búsqueda](#búsqueda-qué-hace-el-backend)                                      |
| `category_id`          | uuid                                                                          | Filtra por categoría                                                                                                      |
| `brand_id`             | uuid                                                                          | Filtra por marca                                                                                                          |
| `sort`                 | `featured` · `price_asc` · `price_desc` · `name_asc` · `name_desc` · `newest` | Orden. Default `featured`. `price_*` ordena por el precio del bot; sin presentación del bot va al final en ambos sentidos |
| `include_out_of_stock` | `true` · `false`                                                              | Si es `true` incluye productos agotados (`inStock: false`). Default `false` (como antes)                                  |
| `page`, `limit`        | int                                                                           | Paginación (`limit` ≤ 50)                                                                                                 |

Cada producto trae `inStock` (`availableStock > 0`). `purchasable` es `true` solo si el producto tiene
presentaciones **y** `availableStock > 0`: un producto agotado nunca es `purchasable`.

```json
{
  "success": true,
  "data": [
    {
      "id": "3f6c…",
      "sku": "BOL-4050-T",
      "name": "Bolsa Camiseta 40x50 Transparente",
      "slug": "bolsa-camiseta-40x50-transparente",
      "imageUrl": "https://…/bolsa.webp",
      "availableStock": 3600,
      "inStock": true,
      "category": { "id": "…", "name": "Bolsas y Films" },
      "brand": { "id": "…", "name": "Valplas" },
      "purchasable": true,
      "attributes": [
        { "key": "ancho", "label": "Ancho", "value": 40, "unit": "cm" },
        { "key": "alto", "label": "Alto", "value": 50, "unit": "cm" },
        { "key": "color", "label": "Color", "value": "Transparente", "unit": null }
      ],
      "tags": ["camiseta", "bolsa de mano"],
      "unit": { "label": "paquete", "contains": { "quantity": 100, "of": "bolsas" } },
      "summary": "Bolsa Camiseta 40x50 Transparente viene en: Paquete de 100 bolsas: $1.240",
      "presentations": [
        {
          "priceListId": "6b1f…",
          "bundleSize": 1,
          "unitPrice": 1240,
          "bundlePrice": 1240,
          "availableBundles": 36,
          "label": "Paquete",
          "contains": "100 bolsas",
          "savingsPercent": 0,
          "description": "Paquete de 100 bolsas: $1.240"
        }
      ]
    }
  ],
  "pagination": { "page": 1, "limit": 10, "total": 12, "totalPages": 2, "hasMore": true },
  "searchMode": "exact"
}
```

`searchMode` va al lado de `data` y `pagination` (no dentro de `pagination`). Ver la sección siguiente.

#### Atributos y tags

Cada producto (lista y detalle) trae dos campos, siempre presentes:

- **`attributes`**: características con valor cargado, `[{ key, label, value, unit }]`. `value` es un número
  para los atributos numéricos (`40`) y un texto para los de texto u opción (`"Transparente"`); `unit` es la
  unidad (`"cm"`, `"mic"`) o `null`. Es `[]` si el producto no tiene ninguno. Sirven para mostrar y
  comparar (`"mide 40 x 50 cm"`).
- **`tags`**: sinónimos de búsqueda del producto **más** los de su categoría y de sus categorías
  ancestras (sin repetir, en minúscula). Es `[]` si no hay. **Son solo para el bot**: los endpoints
  públicos de la web no los devuelven. Usalos como índice para tu propio matching si lo necesitás (por
  ejemplo, `"bolsa de mano"` apunta a la camiseta) y **nunca se los muestres al cliente**.

#### Búsqueda: qué hace el backend

Mandá en `search` el texto del cliente **tal cual lo escribió** (hasta 100 caracteres), sin armar familias,
sin extraer medidas y sin sacar saludos. El servidor se encarga de:

- **Descartar palabras vacías** (`hola`, `quiero`, `cuánto`, `salen`, `precio`…) y signos.
- **Palabras:** cada palabra significativa (singular o plural, sin importar acentos) tiene que estar en el
  nombre, SKU, marca, categoría, `tags` (del producto o de su categoría y ancestros) o en el texto de un
  atributo. Los sinónimos se resuelven con los tags: no hace falta una lista `FAMILIAS` en el bot.
- **Medidas:** `40x50`, `40 x 50`, `40/50` o `40*50` coinciden con el nombre o con los atributos
  ancho/alto. **Número + unidad** (`20 mic`, `80 m`, `5 litros`) coincide con el atributo o con el nombre.
  El bot puede borrar sus reglas de medidas.
- **Números de 4 dígitos:** `4050` se busca tal cual en el nombre o en el SKU (incluidos ceros a la
  izquierda, `0042`).
- **Orden de intentos:** (1) exacto: coinciden **todos** los términos; (2) si no hay resultados y hay un
  número de 4 dígitos, se reintenta como medida (`4050` → `40x50`); (3) **relajado**: alcanza con una
  palabra significativa de al menos 3 caracteres con alguna letra. Si ninguno encuentra nada, la lista
  viene vacía con `searchMode: "exact"`.
- **Relevancia:** sin `sort` (o con `featured`) los resultados vienen ordenados por relevancia. Con
  cualquier otro `sort` se respeta ese orden.

Ejemplo. El cliente escribió `"hola, quiero bolsas camiseta 40x50, cuánto salen?"`:

```
GET /catalog/products?search=hola, quiero bolsas camiseta 40x50, cuánto salen?
```

(Con el valor URL-encoded.) Devuelve `Bolsa Camiseta 40x50 Transparente` y otras de esa medida, con
`"searchMode": "exact"`.

| `searchMode` | Significado                                                                                                                                           |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `"exact"`    | Coinciden todos los términos (también cuando no se encontró nada: lista vacía)                                                                        |
| `"relaxed"`  | Ningún producto cumplía con todo y el modo relajado **sí** encontró algo: son resultados parecidos, no exactos. Solo se informa cuando hay resultados |
| `null`       | No hubo búsqueda, o el texto eran solo palabras vacías o signos (se lista el catálogo)                                                                |

Con `"relaxed"` aclaralo en la respuesta, por ejemplo: **"No encontré exactamente eso, pero tengo…"**, y
mostrá los productos. No lo presentes como coincidencia exacta.

#### `GET /catalog/products/:id`

El mismo objeto, con precio y stock actuales, dentro de `data.product` (ejemplo completo con dos presentaciones en §4). Devuelve `404 PRODUCT_NOT_FOUND` si el producto no existe,
está inactivo o fue borrado. Este endpoint sí devuelve productos sin stock (`availableStock: 0`).

#### `GET /catalog/status`

Versión global del catálogo, para saber cuándo volver a descargarlo.

```json
{
  "success": true,
  "data": {
    "catalogVersion": 1287,
    "catalogUpdatedAt": "2026-11-22T14:03:11.000Z",
    "storeInfoUpdatedAt": "2026-11-20T09:15:00.000Z"
  }
}
```

**Contrato:** consultá este endpoint periódicamente (por ejemplo, cada minuto) y volvé a descargar el
catálogo cuando `catalogVersion` sea **distinto** del último valor que viste. Compará siempre por
**desigualdad**, nunca por "mayor que".

`catalogVersion` cambia ante cualquier modificación de: productos (incluido stock y reservas por
pedidos), presentaciones y precios por cantidad, listas de precios y márgenes, categorías, marcas e
imágenes de productos. Cambia **una sola vez por transacción confirmada**, al momento del commit y junto
con los datos: si ves una versión nueva, los datos nuevos ya son visibles.

`storeInfoUpdatedAt` cambia cuando se guarda la información del negocio (ver `GET /store/info`). También
puede cambiar al actualizar el logo: es un refresco extra inofensivo. Si cambió, volvé a pedir
`/store/info`.

### Información del negocio

#### `GET /store/info`

Horarios, entregas, medios de pago, datos de contacto y demás información del negocio, para responder
preguntas frecuentes sin inventar datos.

```json
{
  "success": true,
  "data": {
    "businessHours": "Lunes a viernes de 9 a 18 hs. Sábados de 9 a 13 hs.",
    "deliveryDays": ["monday", "wednesday", "friday"],
    "deliveryZones": ["CABA", "Zona Norte", "Zona Oeste"],
    "minimumOrder": 20000,
    "freeShippingFrom": 80000,
    "paymentMethods": ["mercadopago", "transfer", "cash_pickup"],
    "transferDetails": {
      "alias": "ejemplo.alias.falso",
      "cbu": "0000000000000000000000",
      "holder": "Titular de Ejemplo SRL",
      "bank": "Banco de Ejemplo"
    },
    "pickupAddress": "Calle Falsa 123, Buenos Aires",
    "priceListUrl": "https://example.com/lista-de-precios.pdf",
    "contactPhone": "+5491100000000",
    "contactEmail": "contacto@example.com",
    "additionalInfo": "Texto libre con aclaraciones adicionales.",
    "shippingZones": [],
    "updatedAt": "2026-11-20T09:15:00.000Z"
  }
}
```

Campos:

- `businessHours`: horario de atención, texto libre.
- `deliveryDays`: días de reparto, valores `monday`, `tuesday`, `wednesday`, `thursday`, `friday`,
  `saturday`, `sunday` (lunes a domingo).
- `deliveryZones`: zonas a las que se reparte (texto libre, ej. "CABA").
- `minimumOrder`: monto mínimo de compra en pesos.
- `freeShippingFrom`: monto del carrito desde el cual el envío es gratis, en pesos.
- `paymentMethods`: medios de pago aceptados. Valores: `mercadopago` (Mercado Pago), `transfer`
  (transferencia bancaria), `cash_on_delivery` (efectivo contra entrega), `cash_pickup` (efectivo al
  retirar en el local).
- `transferDetails`: `{ alias, cbu, holder, bank }` para pagar por transferencia. Es `null` si no se
  cargó ningún dato.
- `pickupAddress`: dirección para retirar en el local.
- `priceListUrl`: link (https) a la lista de precios.
- `contactPhone` (formato E.164), `contactEmail`: contacto del negocio.
- `additionalInfo`: aclaraciones libres.
- `shippingZones`: zonas de envío del bot (ver [§15](#15-envío-por-zonas-2026-12)). `[]` si el bot cobra
  por km.
- `updatedAt`: última vez que se guardó esta información.

**Campo sin dato → `null`.** Si el dato que necesitás viene `null`, no lo inventes: derivá esa pregunta a
una persona. Los arreglos vacíos (`deliveryDays`, `deliveryZones`, `paymentMethods`) también vuelven como
`null`. Los duplicados de esos arreglos se eliminan sin avisar al guardar. `0` es un monto válido
(`minimumOrder: 0` = sin mínimo, `freeShippingFrom: 0` = envío siempre gratis), no "sin dato".

**Caché:** la respuesta se cachea hasta 60 s en cada instancia de la API (la caché es por instancia, no compartida); al guardar desde el admin se invalida. Para saber
cuándo refrescar, usá `storeInfoUpdatedAt` de `GET /catalog/status`.

**Con envío por zonas** (`shippingZones` con elementos), `minimumOrder` y `freeShippingFrom` vienen
`null`: cada zona tiene su propia compra mínima.

**Informativo vs. fuente de verdad:** `freeShippingFrom` y `deliveryZones` son informativos. El costo y la
disponibilidad real de envío salen siempre de `POST /quote` con `postcode`. Del mismo modo, los
`paymentMethods` son informativos: las órdenes creadas por el bot son **siempre Mercado Pago**.

### Clientes

#### `POST /customers`: buscar o crear por teléfono

```json
{ "phone": "5491122334455", "first_name": "Juan", "last_name": "Pérez", "email": "juan@mail.com" }
```

`last_name` y `email` son opcionales. Límites: `phone` de 8 a 20 caracteres, `first_name` de 1 a 100,
`last_name` hasta 100, `email` hasta 255 (se guarda en minúscula).

- **200** `{ customer, created: false }`: el teléfono ya existía. **No se modifica ningún dato** del
  cliente (ni el nombre que mandaste).
- **201** `{ customer, created: true }`: cliente nuevo.

```json
{
  "success": true,
  "data": {
    "customer": {
      "id": "9d2e…",
      "firstName": "Juan",
      "lastName": "Pérez",
      "phone": "+5491122334455",
      "email": null
    },
    "created": true
  }
}
```

La búsqueda compara el **número nacional**, sin importar cómo esté guardado: `+5491122334455` encuentra
a un cliente cargado como `+541122334455`, `1122334455`, `11 2233-4455` u `011 15 2233-4455`. Si un
mismo número aparece en más de una cuenta, se usa la que tiene el número idéntico. El admin recibe una
sugerencia para unificar las cuentas.

Errores: `400 INVALID_PHONE`, `403 CUSTOMER_INACTIVE`, `409 EMAIL_IN_USE` (el email es de otra cuenta:
reintentá sin email), `409 PHONE_IN_USE` (el número es de una cuenta del staff).

> Los clientes creados por el bot no tienen contraseña. Pueden entrar a la web con Google usando el
> mismo email, o el admin les completa los datos.

#### `GET /customers/by-phone/:phone`

Solo busca, no crea. Devuelve `{ customer }` o `404 CUSTOMER_NOT_FOUND`. Misma comparación por número
nacional que `POST /customers`. Otros errores: `400 INVALID_PHONE`, `403 CUSTOMER_INACTIVE`.

> **Errores comunes a todas las rutas `/customers/:id/…`** (y a `/quote` cuando manda
> `shipping_address_id`): `404 CUSTOMER_NOT_FOUND` si el id no existe, no es un cliente o la cuenta se
> unificó con otra (volvé a identificarlo con `POST /customers`), y `403 CUSTOMER_INACTIVE` si la cuenta
> está desactivada.

#### `GET /customers/:id/addresses`

Direcciones activas, paginadas.

```json
{
  "success": true,
  "data": [
    {
      "id": "…",
      "alias": "Casa",
      "street": "Av. Corrientes",
      "streetNumber": "1234",
      "floor": "3",
      "apartment": "B",
      "city": "CABA",
      "province": "CABA",
      "postcode": "1043",
      "notes": null,
      "isDefault": true,
      "geocodeStatus": "located",
      "isDeliverable": true,
      "distanceKm": 4.2,
      "zoneName": null
    }
  ],
  "pagination": { "page": 1, "limit": 10, "total": 1, "totalPages": 1, "hasMore": false }
}
```

#### `POST /customers/:id/addresses`

```json
{
  "alias": "Casa",
  "street": "Av. Corrientes",
  "street_number": "1234",
  "floor": "3",
  "apartment": "B",
  "city": "CABA",
  "province": "CABA",
  "postcode": "1043",
  "notes": "Timbre roto, llamar",
  "is_default": true
}
```

- Obligatorios: `street` (2 a 100 caracteres), `street_number` (1 a 10), `city` (2 a 100), `province`,
  `postcode` (4 a 8 dígitos).
- Opcionales: `alias` (2 a 50, default `"WhatsApp"`), `floor` y `apartment` (hasta 10), `notes` (hasta
  500), `is_default` (booleano). La primera dirección del cliente queda como default.
- `province` tiene que ser una de: Buenos Aires, CABA, Catamarca, Chaco, Chubut, Córdoba, Corrientes,
  Entre Ríos, Formosa, Jujuy, La Pampa, La Rioja, Mendoza, Misiones, Neuquén, Río Negro, Salta, San Juan,
  San Luis, Santa Cruz, Santa Fe, Santiago del Estero, Tierra del Fuego, Tucumán.

Responde **201** `{ address }`. La dirección se guarda aunque no tengamos envío a esa dirección
(`isDeliverable: false`). Con envío por zonas, `zoneName` es la zona de la dirección (`null` si su
localidad no está en ninguna) y `distanceKm` es `null`.

#### `GET /customers/:id/orders`

Órdenes del cliente en todos los canales (web, WhatsApp, CRM), las más recientes primero.

```json
{
  "id": "…",
  "orderNumber": "WSP-20261116-000123",
  "status": "processing",
  "statusLabel": "Procesando",
  "salesChannel": "whatsapp",
  "total": 170500,
  "createdAt": "2026-11-16T18:30:00.000Z"
}
```

### Cotización

#### `POST /quote`

Calcula precio, stock y envío **sin crear nada ni reservar stock**.

```json
{
  "customer_id": "9d2e…",
  "shipping_address_id": "51aa…",
  "items": [{ "product_id": "3f6c…", "price_list_id": "6b1f…", "quantity": 3 }]
}
```

Cada ítem va por presentación (`price_list_id` + `quantity` en bultos) **o** por unidades
(`{ "product_id": "…", "units": 12 }`), nunca ambos en el mismo ítem (ver §4). El formato anterior sigue
funcionando sin cambios.

- Para cotizar el envío mandá `shipping_address_id` (requiere `customer_id`) o solo `postcode` (4 a 8
  dígitos). Sin ninguno de los dos, `shipping` vuelve `null`.
- Máximo 50 ítems. `quantity`: de 1 a 10000 bultos. `units`: de 1 a 100000.
- Errores del request (no de los ítems): `400 VALIDATION_ERROR` (por ejemplo, `shipping_address_id` sin
  `customer_id`), `400 INVALID_SHIPPING_ADDRESS` (la dirección no es del cliente o está inactiva),
  `404 CUSTOMER_NOT_FOUND`, `403 CUSTOMER_INACTIVE`. Los problemas de cada ítem no son errores HTTP:
  vuelven en `problems` con `200`.

```json
{
  "success": true,
  "data": {
    "items": [
      {
        "productId": "3f6c…",
        "productName": "Bolsa Camiseta 40x50 Transparente",
        "productSku": "BOL-4050-T",
        "priceListId": "6b1f…",
        "quantity": 3,
        "bundleSize": 1,
        "units": 3,
        "bundlePrice": 1240,
        "subtotal": 3720,
        "availableStock": 3600,
        "label": "Paquete",
        "description": "Paquete de 100 bolsas: $1.240"
      }
    ],
    "requested": [
      {
        "productId": "3f6c…",
        "units": 3,
        "subtotal": 3720,
        "breakdown": [
          {
            "productId": "3f6c…",
            "productName": "Bolsa Camiseta 40x50 Transparente",
            "productSku": "BOL-4050-T",
            "priceListId": "6b1f…",
            "quantity": 3,
            "bundleSize": 1,
            "units": 3,
            "bundlePrice": 1240,
            "subtotal": 3720,
            "availableStock": 3600,
            "label": "Paquete",
            "description": "Paquete de 100 bolsas: $1.240"
          }
        ]
      }
    ],
    "problems": [],
    "subtotal": 3720,
    "orderable": true,
    "shipping": {
      "postcode": "1043",
      "options": [
        {
          "carrierId": "c0ff…",
          "carrierName": "Moto Valplas",
          "price": 1500,
          "estimatedDays": "1-2 días",
          "total": 5220
        }
      ],
      "error": null
    }
  }
}
```

- **`items`** son las líneas planas que se cobran (una por presentación). **`requested`** tiene una
  entrada por cada ítem que mandaste, en el mismo orden: `{ productId, units, backorderUnits, subtotal, breakdown }`,
  donde `breakdown` son las líneas (mismo formato que `items`) en las que se resolvió ese ítem. `units`:
  en un ítem por `units` es la cantidad de unidades que pidió ese ítem; en un ítem histórico (por
  presentación) es la suma de `units` de sus líneas. Un ítem `units` fusionado con uno anterior del mismo
  producto conserva su propio `units`, con `breakdown: []`, `subtotal: 0` y `mergedInto`.
- `label` y `description` de cada línea salen de la presentación (pueden ser `null` si no hay datos).
- **`orderable: false`** = hay `problems` (o ninguna línea se pudo cotizar). Mostrale al cliente qué pasa
  y ajustá el carrito antes de crear la orden. Cada problema tiene `code` y datos del ítem:
  - `PRODUCT_NOT_FOUND` `{ productId }`
  - `PRODUCT_UNAVAILABLE` `{ productId, productName }`
  - `PRICE_TIER_NOT_FOUND` `{ productId, productName, priceListId }`. En modo `units` no hay lista
    elegida: `priceListId` es `null`.
  - `INSUFFICIENT_STOCK` `{ productId, productName, available, requested }`. `available` y
    `requested` están en **unidades**, no en bultos. Con stock en 0 también es este código (no
    `PRODUCT_UNAVAILABLE`, que es solo para productos dados de baja). Con faltante confirmado, ver §16.
  - `UNITS_NOT_ACHIEVABLE` `{ productId, productName, requested, nearestBelow, nearestAbove }` (solo
    ítems por `units`). No hay combinación exacta de presentaciones para esas unidades; `nearestBelow` y
    `nearestAbove` son las cantidades alcanzables más cercanas (`null` si no hay de ese lado).
  - `UNITS_PLAN_MISMATCH` `{ productId, productName, requested }`: las presentaciones cambiaron mientras
    se cotizaba. Volvé a cotizar.
- **`shipping.error`** = no hay envío para esa dirección (`SHIPPING_NOT_CONFIGURED`, `ADDRESS_NOT_FOUND`,
  `OUT_OF_RANGE`, `SHIPPING_UNAVAILABLE`, `ADDRESS_REQUIRED`; ver [§13](#13-cambios-por-envío-por-distancia-2026-12);
  con envío por zonas, `LOCALITY_NOT_COVERED` y `SHIPPING_NOT_CONFIGURED`; ver [§15](#15-envío-por-zonas-2026-12)).
  Los precios de los ítems igual son válidos.
- La forma de `shipping.options[]` depende de cómo cobre el bot: `pricingMode: "per_km"` (§13) o
  `pricingMode: "per_zone"` (§15).
- `options[].total` = subtotal + envío. El precio puede cambiar entre la cotización y la orden: el total
  que se cobra es el de la orden.

**Ejemplo por unidades.** El producto de §4 (paquete a $5.872,50, bulto de 10 paquetes a $46.980),
pidiendo 12 paquetes:

```json
{ "items": [{ "product_id": "3f6c…", "units": 12 }] }
```

La API arma la combinación exacta más barata: 1 bulto + 2 paquetes (en vez de 12 paquetes sueltos).

```json
{
  "success": true,
  "data": {
    "items": [
      {
        "productId": "3f6c…",
        "productName": "Bolsa Residuo 60x90 Negra",
        "productSku": "BOL-6090-N",
        "priceListId": "a92c…",
        "quantity": 1,
        "bundleSize": 10,
        "units": 10,
        "bundlePrice": 46980,
        "subtotal": 46980,
        "availableStock": 240,
        "label": "Bulto",
        "description": "Bulto de 10 paquetes (1.000 bolsas): $46.980 ($4.698 c/paquete, 20% menos)"
      },
      {
        "productId": "3f6c…",
        "productName": "Bolsa Residuo 60x90 Negra",
        "productSku": "BOL-6090-N",
        "priceListId": "6b1f…",
        "quantity": 2,
        "bundleSize": 1,
        "units": 2,
        "bundlePrice": 5872.5,
        "subtotal": 11745,
        "availableStock": 240,
        "label": "Paquete",
        "description": "Paquete de 100 bolsas: $5.872,50"
      }
    ],
    "requested": [
      {
        "productId": "3f6c…",
        "units": 12,
        "subtotal": 58725,
        "breakdown": [
          {
            "priceListId": "a92c…",
            "quantity": 1,
            "bundleSize": 10,
            "units": 10,
            "bundlePrice": 46980,
            "subtotal": 46980,
            "label": "Bulto"
          },
          {
            "priceListId": "6b1f…",
            "quantity": 2,
            "bundleSize": 1,
            "units": 2,
            "bundlePrice": 5872.5,
            "subtotal": 11745,
            "label": "Paquete"
          }
        ]
      }
    ],
    "problems": [],
    "subtotal": 58725,
    "orderable": true,
    "shipping": null
  }
}
```

(En `breakdown` las líneas traen todos los campos de `items` (`productId`, `productName`, `productSku`, `availableStock`, `description`…); en el JSON de arriba se abrevian.) Si dos ítems por
unidades son del mismo producto, el primero lleva el `breakdown` y el `subtotal` de la suma y los
siguientes vienen con `breakdown: []`, `subtotal: 0` y `mergedInto` = índice (desde 0) del primero.

Si el cliente pide 12 de un producto que solo se vende en bultos de 10, `problems` trae
`{ "code": "UNITS_NOT_ACHIEVABLE", "productId": "…", "productName": "…", "requested": 12, "nearestBelow": 10, "nearestAbove": 20 }`
y `orderable: false`.

### Órdenes y pago

#### `POST /orders`

```json
{
  "customer_id": "9d2e…",
  "shipping_address_id": "51aa…",
  "shipping_carrier_id": "c0ff…",
  "items": [{ "product_id": "3f6c…", "price_list_id": "6b1f…", "quantity": 3 }],
  "notes": "Entregar después de las 14",
  "idempotency_key": "5491122334455:cart-8f2a"
}
```

- `items` acepta los mismos dos formatos que `/quote` (por presentación o `{ product_id, units }`). Con
  `units` la orden se arma con la misma combinación que cotizó `/quote`, así que se cobra lo mismo.
  Cada línea de la orden guarda el nombre de su presentación (`presentationLabel`).
- El medio de pago es siempre Mercado Pago. `shipping_carrier_id` sale de `quote.shipping.options`
  (`carrierId`).
- Obligatorios: `customer_id`, `shipping_address_id`, `shipping_carrier_id`, `items` (1 a 50) e
  `idempotency_key`. `notes` es opcional (hasta 500 caracteres).
- Si algún ítem tiene un problema, la orden **no se crea** y se responde el error del primer problema
  (mismos códigos que `problems` de `/quote`). Cotizá antes para mostrarle todo junto al cliente.
- La orden queda en `pending_payment` y **reserva el stock** hasta que se paga, se cancela o vence.
  Con faltante confirmado (`backorder_units`, §16) reserva solo las unidades que hay en stock.
- Cada línea de la orden trae `units` (unidades reales), `backorderUnits` (a reponer, 0 si no hubo) y
  `backorderArrivedAt` (`null` mientras no llegó).

**201**: orden creada.

```json
{
  "success": true,
  "data": {
    "order": {
      "id": "…",
      "orderNumber": "WSP-20261116-000123",
      "status": "pending_payment",
      "statusLabel": "Pendiente de pago",
      "salesChannel": "whatsapp",
      "subtotal": 3720,
      "shippingCost": 1500,
      "total": 5220,
      "carrierName": "Moto Valplas",
      "paymentMethod": "mercadopago",
      "createdAt": "2026-11-16T18:30:00.000Z",
      "updatedAt": "2026-11-16T18:30:00.000Z",
      "shippingAddress": {
        "street": "Av. Corrientes",
        "streetNumber": "1234",
        "floor": "3",
        "apartment": "B",
        "city": "CABA",
        "province": "CABA",
        "postcode": "1043"
      },
      "items": [
        {
          "productId": "3f6c…",
          "productName": "Bolsa Camiseta 40x50 Transparente",
          "productSku": "BOL-4050-T",
          "quantity": 3,
          "bundleSize": 1,
          "bundlePrice": 1240,
          "subtotal": 3720,
          "presentationLabel": "Paquete"
        }
      ]
    },
    "paymentUrl": "https://www.mercadopago.com.ar/checkout/v1/redirect?pref_id=…",
    "created": true
  }
}
```

- **`paymentUrl: null`**: la orden se creó pero Mercado Pago no respondió. No vuelvas a crear la orden:
  pedí el link con `POST /orders/:orderNumber/payment-link`.
- **200** con `created: false`: reintento con una `idempotency_key` ya usada (§6).

Errores: `400 INVALID_SHIPPING_ADDRESS` (la dirección no es del cliente o está inactiva),
`400 INVALID_CARRIER`, `400 PRODUCT_NOT_FOUND`, `400 PRODUCT_UNAVAILABLE`, `400 PRICE_TIER_NOT_FOUND`,
`400 SHIPPING_NOT_CONFIGURED`, `400 OUT_OF_RANGE`, `400 ADDRESS_NOT_LOCATED`, `400 SHIPPING_UNAVAILABLE`,
`400 LOCALITY_NOT_COVERED` (envío por zonas, §15), `409 INSUFFICIENT_STOCK` (`error.details` trae
`productId`, `available` y `requested`, en unidades),
`409 IDEMPOTENCY_KEY_CONFLICT`, `409 UNITS_PLAN_MISMATCH` (modo `units`: las presentaciones
cambiaron desde la cotización; volvé a cotizar; `error.details` solo trae `productId`), `422 UNITS_NOT_ACHIEVABLE` (modo `units`: no hay
combinación exacta; `error.details` trae `productId`, `requested`, `nearestBelow`, `nearestAbove`),
`404 CUSTOMER_NOT_FOUND`, `403 CUSTOMER_INACTIVE`.

#### `GET /orders/:orderNumber?customer_id=…`

Estado y detalle (el mismo objeto `order`). `items[].presentationLabel` es el nombre de la
presentación **al momento de la compra** (se guarda con la orden y no cambia si después se renombra); es
`null` en órdenes anteriores a esta función o sin presentación. Si la orden no existe o es de otro cliente:
`404 ORDER_NOT_FOUND`.

`customer_id` es obligatorio en todas las rutas `/orders/:orderNumber…`. `orderNumber` tiene el formato
`AAA-YYYYMMDD-NNNNNN` (sin importar mayúsculas: `wsp-…` también vale); otro formato responde
`400 VALIDATION_ERROR`. Sirve para órdenes de cualquier canal (`WSP-`, `VLP-`…) mientras sean del cliente.

#### `POST /orders/:orderNumber/payment-link`

```json
{ "customer_id": "9d2e…" }
```

Genera un link nuevo para una orden `pending_payment`. El link vence a las 24 h de **creada la orden**,
no del link.

```json
{
  "success": true,
  "data": {
    "orderNumber": "WSP-20261116-000123",
    "paymentUrl": "https://www.mercadopago.com.ar/checkout/v1/redirect?pref_id=…",
    "expiresAt": "2026-11-17T18:30:00.000Z"
  }
}
```

Errores:

- `409 ORDER_NOT_PAYABLE`: ya está paga, cancelada o no es de Mercado Pago.
- `409 ORDER_PAYMENT_EXPIRED`: pasaron 24 h. La orden se cancela sola; ofrecé armar una nueva.
- `502 PAYMENT_PROVIDER_ERROR`: Mercado Pago no respondió. Reintentá en unos minutos.

#### `POST /orders/:orderNumber/cancel`

```json
{ "customer_id": "9d2e…", "reason": "Se equivocó de producto" }
```

Cancela una orden **pendiente de pago** y libera el stock reservado. Devuelve `{ order }` con
`status: "cancelled"`. `reason` es opcional (hasta 300 caracteres) y queda en el historial de la orden.
Si la orden ya está paga: `409 ORDER_NOT_CANCELLABLE` (las devoluciones las gestiona el equipo de
Valplas).

Si el pago se confirma en el mismo instante en que se cancela, puede volver `409 ORDER_STATUS_CONFLICT` o
`400 ORDER_NOT_CANCELLABLE`: consultá la orden con `GET /orders/:orderNumber` y respondé según su estado
real.

## 6. Idempotencia

WhatsApp y las redes reintentan: un mismo "confirmar" puede llegar dos veces. `POST /orders` exige
`idempotency_key` (8 a 100 caracteres: letras, números y `_ - : .`).

- Generá una clave **por intento de compra**, estable entre reintentos. Ej: `"<wa_id>:<id del carrito>"`.
  Cambiala cuando el cliente arma un carrito nuevo.
- Misma clave y mismo cliente: **200** con la orden original (`created: false`) y un `paymentUrl` vigente
  si sigue pendiente. No se crea otra orden ni se reserva stock de nuevo.
- Misma clave con otro cliente: `409 IDEMPOTENCY_KEY_CONFLICT`.

## 7. Webhook saliente (API → bot)

Cuando cambia el estado de una orden **WSP**, la API hace `POST` a la URL que configure el bot
(`BOT_WEBHOOK_URL`). Cubre los cambios que vienen de Mercado Pago, del admin, de la cancelación automática
y de `/cancel`.

**Headers**

| Header                 | Valor                                           |
| ---------------------- | ----------------------------------------------- |
| `Content-Type`         | `application/json`                              |
| `X-Valplas-Event-Id`   | UUID del evento (igual en todos los reintentos) |
| `X-Valplas-Event-Type` | `order.status_changed`                          |
| `X-Valplas-Signature`  | `t=<unix seconds>,v1=<hex HMAC-SHA256>`         |

**Body**

```json
{
  "id": "0b7e…",
  "type": "order.status_changed",
  "occurredAt": "2026-11-16T18:42:10.123Z",
  "data": {
    "orderNumber": "WSP-20261116-000123",
    "status": "payment_confirmed",
    "statusLabel": "Pago confirmado",
    "previousStatus": "pending_payment",
    "total": 5220,
    "customer": { "id": "9d2e…", "phone": "+5491122334455", "firstName": "Juan" }
  }
}
```

**Verificar la firma (obligatorio).** Calculá el HMAC sobre `"<t>.<body crudo>"` con el secreto
compartido (`BOT_WEBHOOK_SECRET`) **antes** de parsear el JSON:

```js
import crypto from 'node:crypto';

// rawBody: el body tal cual llegó (string/Buffer). Con Express: express.raw({ type: 'application/json' })
export function verifyValplasSignature(rawBody, signatureHeader, secret, toleranceSeconds = 300) {
  const match = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(signatureHeader ?? '');
  if (!match) return false;
  const [, t, v1] = match;
  if (Math.abs(Date.now() / 1000 - Number(t)) > toleranceSeconds) return false; // replay
  const expected = crypto.createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
  return crypto.timingSafeEqual(Buffer.from(v1, 'hex'), Buffer.from(expected, 'hex'));
}
```

**Reintentos y orden**

- Respondé **2xx en menos de 5 s** y procesá en segundo plano. Cualquier otra respuesta o un timeout se
  reintenta: 30 s, 2 min, 10 min, 30 min, 2 h, 6 h, 6 h (8 intentos en total, ~15 h). Después el evento se
  descarta.
- La entrega es **al menos una vez**: deduplicá por `id`.
- Un reintento puede llegar después de un evento más nuevo de la misma orden. Quedate con el de
  `occurredAt` más reciente, o consultá `GET /orders/:orderNumber` ante la duda.
- Hay una demora de hasta ~15 s entre el cambio de estado y el envío.

**Estados**

| `status`            | Significado                                                            | Mensaje sugerido                          |
| ------------------- | ---------------------------------------------------------------------- | ----------------------------------------- |
| `pending_payment`   | Esperando pago                                                         | –                                         |
| `payment_confirmed` | Mercado Pago aprobó el pago                                            | "¡Recibimos tu pago!"                     |
| `processing`        | En preparación (llega justo después de `payment_confirmed`)            | –                                         |
| `ready_to_ship`     | Listo para despachar (envío generado con el transportista)             | –                                         |
| `shipped`           | En camino                                                              | "Tu pedido está en camino"                |
| `delivered`         | Entregado                                                              | –                                         |
| `failed`            | Pago rechazado                                                         | Ofrecer otro intento con un carrito nuevo |
| `cancelled`         | Cancelado (por el cliente, el admin o vencimiento a las 25 h sin pago) | –                                         |
| `refunded`          | Reembolsado                                                            | –                                         |

**Envíos con transportista externo.** Cuando el admin genera el envío con un transportista integrado (o se
crea solo al confirmarse el pago, si está configurado) el pedido avanza por `ready_to_ship` → `shipped` (el
transportista admitió el paquete) → `delivered`, y cada cambio llega por este webhook. Puede llegar
`ready_to_ship` y `shipped` casi juntos si el polling se atrasó. Además existe una transición hacia atrás:
**`ready_to_ship` → `processing`** (el envío fue rechazado o cancelado por el transportista y el admin tiene
que rehacerlo). Tratala como "volvemos a
preparar tu pedido": no repitas el mensaje de "en preparación" si ya lo mandaste, y ante `previousStatus`
`ready_to_ship` + `status` `processing` no asumas error del cliente. `shipped` y `delivered` pueden demorar
horas respecto del hecho real (polling cada 30–360 min según el estado).

## 8. Pago con Mercado Pago

- El link (`paymentUrl`) abre el Checkout Pro de Mercado Pago. Al terminar, el comprador vuelve a la URL
  configurada en `BOT_PAYMENT_RETURN_URL` (en general, el link `wa.me` del bot).
- El link vence a las **24 h** de creada la orden. A las **25 h** sin pago, la orden se cancela sola y
  libera el stock (te llega `cancelled` por webhook).
- **No confirmes el pago por la vuelta del comprador** (puede volver sin pagar). La confirmación es el
  webhook `payment_confirmed`.

## 9. Errores

| HTTP | `code`                                                                  | Qué hacer                                                                                                                                             |
| ---- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400  | `VALIDATION_ERROR`                                                      | Bug del bot: revisar `details.issues`                                                                                                                 |
| 400  | `INVALID_PHONE`                                                         | Teléfono no válido para Argentina                                                                                                                     |
| 400  | `INVALID_SHIPPING_ADDRESS`                                              | La dirección no es del cliente o está inactiva                                                                                                        |
| 400  | `INVALID_CARRIER`                                                       | Volver a cotizar y elegir otra opción de envío                                                                                                        |
| 400  | `PRODUCT_NOT_FOUND` / `PRODUCT_UNAVAILABLE`                             | Sacar el producto del carrito                                                                                                                         |
| 400  | `PRICE_TIER_NOT_FOUND`                                                  | Presentación inválida: refrescar el producto                                                                                                          |
| 400  | `SHIPPING_NOT_CONFIGURED` / `OUT_OF_RANGE`                              | No hay envío: ofrecer otra dirección o un asesor                                                                                                      |
| 400  | `LOCALITY_NOT_COVERED`                                                  | Envío por zonas: la localidad no está en ninguna zona. Derivar a una persona ([§15](#15-envío-por-zonas-2026-12))                                     |
| 400  | `SHIPPING_UNAVAILABLE`                                                  | Google no responde (envío por km): reintentar en unos minutos                                                                                         |
| 400  | `ADDRESS_NOT_LOCATED` (y `ADDRESS_NOT_FOUND` en el body de `/quote`)    | Pedile al cliente su ubicación de WhatsApp y mandala con `PUT .../location` ([§14](#14-ubicación-por-whatsapp-cuando-no-podemos-ubicar-la-dirección)) |
| 400  | `INVALID_LOCATION`                                                      | El punto está fuera de Argentina: pedí otra ubicación                                                                                                 |
| 400  | `LOCATION_NOT_NEEDED`                                                   | No es un error para el cliente: la dirección ya está ubicada o hay que cotizar primero (no le muestres el mensaje)                                    |
| 401  | `INVALID_API_KEY`                                                       | Revisar la key                                                                                                                                        |
| 403  | `CUSTOMER_INACTIVE`                                                     | Derivar a un asesor                                                                                                                                   |
| 404  | `CUSTOMER_NOT_FOUND`                                                    | Volver a identificar con `POST /customers`: el admin puede haber unificado cuentas y cambiado el `customer.id`                                        |
| 404  | `ORDER_NOT_FOUND` / `PRODUCT_NOT_FOUND`                                 | No existe o no es de ese cliente                                                                                                                      |
| 409  | `INSUFFICIENT_STOCK`                                                    | Bajar la cantidad (ver `quote`) o, si el equipo confirma reponer, mandar `backorder_units` (§16)                                                      |
| 409  | `UNITS_PLAN_MISMATCH`                                                   | Las presentaciones cambiaron: volvé a cotizar y confirmá el nuevo total con el cliente                                                                |
| 409  | `IDEMPOTENCY_KEY_CONFLICT`                                              | Generar una clave nueva                                                                                                                               |
| 409  | `EMAIL_IN_USE` / `PHONE_IN_USE`                                         | Crear el cliente sin email / derivar a un asesor                                                                                                      |
| 409  | `ORDER_NOT_PAYABLE` / `ORDER_PAYMENT_EXPIRED` / `ORDER_NOT_CANCELLABLE` | Informar el estado; ofrecer una orden nueva si corresponde                                                                                            |
| 409  | `ORDER_STATUS_CONFLICT`                                                 | El estado cambió durante el request: consultar la orden y responder según su estado real                                                              |
| 422  | `UNITS_NOT_ACHIEVABLE`                                                  | No hay combinación exacta para esas unidades: ofrecer `nearestBelow` / `nearestAbove`                                                                 |
| 429  | `RATE_LIMIT_EXCEEDED`                                                   | Esperar y reintentar con backoff                                                                                                                      |
| 500  | `INTERNAL_ERROR` / `ORDER_OPERATION_FAILED`                             | Reintentar con backoff; si persiste, avisar al equipo de Valplas                                                                                      |
| 502  | `PAYMENT_PROVIDER_ERROR`                                                | Reintentar el link en unos minutos                                                                                                                    |
| 503  | `BOT_API_DISABLED`                                                      | La API del bot no está habilitada en ese ambiente                                                                                                     |

## 10. Límites

- **600 requests por minuto** por IP para todo `/api/bot`. Al pasarte, `429 RATE_LIMIT_EXCEEDED` (header
  `RateLimit` con el tiempo restante).
- Búsquedas: `limit` hasta 50 por página. `quote` y `orders`: hasta 50 ítems.

## 11. Pruebas en develop

- Mercado Pago está en modo sandbox: pagá con un **usuario de prueba comprador** y las tarjetas de
  prueba de la documentación de Checkout Pro de Mercado Pago. Con el titular `APRO` el pago se aprueba y
  con `OTHE` se rechaza.
- Para recibir webhooks en local, exponé el bot con un túnel (ngrok, cloudflared) y pasale la URL al
  equipo de Valplas para configurar `BOT_WEBHOOK_URL` en develop.
- Secuencia mínima de humo:
  1. `POST /customers` → `POST /customers/:id/addresses`
  2. `GET /catalog/products?search=bolsa` → `POST /quote`
  3. `POST /orders` → pagar con `APRO`
  4. Webhooks `payment_confirmed` y `processing`

## 12. Notas para el equipo de Valplas

- **Variables de la API:** `BOT_API_KEYS`, `BOT_PAYMENT_RETURN_URL`, `BOT_WEBHOOK_URL` y
  `BOT_WEBHOOK_SECRET` (ver `apps/api/.env.example`).
- **Datos:** `orders.sales_channel` (`web` · `admin` · `whatsapp` · `legacy`) para reportes por canal;
  `orders.client_reference` guarda la `idempotency_key`; `users.signup_channel = 'whatsapp'` marca los
  clientes que creó el bot.
- **Duplicados:** `/admin/usuarios/duplicados` sugiere unificar un cliente del bot con su cuenta del CRM
  cuando coinciden el teléfono (en cualquier formato) o la dirección.
- **Teléfonos:** la comparación usa `phone_match_key()` (migración 052): número nacional de 10 dígitos,
  con o sin `+54`, 9 de móvil, 0 troncal o el 15 de AMBA. No resuelve el 15 de áreas del interior
  (`351 15 1234567`) ni números de 8 dígitos sin código de área. Para dejar todo en E.164 (y cubrir
  esos casos), desde `apps/api`: `npx tsx src/infrastructure/database/scripts/normalize-phones.ts`
  (dry-run), revisá el reporte y corré con `--apply`.
- **Outbox:** `outbound_webhook_events` (pendientes: `delivered_at IS NULL AND failed_at IS NULL`). Los
  eventos de más de 30 días se borran solos.

## 13. Cambios por envío por distancia (2026-12)

El envío ya no se calcula por zona y código postal: se cobra **por kilómetro de ruta** desde el depósito,
con una configuración propia del canal bot (precio por km, distancia máxima y tramos de envío gratis).
Cambios de contrato para el bot:

- **El envío exige `shipping_address_id`.** `POST /quote` solo con `postcode` ya no cotiza: responde
  `shipping.error.code = "ADDRESS_REQUIRED"` y `shipping.options = []`. Los precios de los ítems siguen
  siendo válidos. Para cotizar el envío hace falta `customer_id` + `shipping_address_id`.
- **Campos nuevos en `shipping.options[]`:** `pricingMode` (`"per_km"`), `pricePerKm`, `distanceKm` y
  `freeShippingFrom` (monto del carrito desde el que el envío es gratis a esa distancia; `null` si no
  aplica). `options` tiene 0 o 1 elemento.
- **`estimatedDays` cambió de formato:** ahora es el texto `"1-3"`, `"2"` o `null` (antes un número).
- **`shipping_carrier_id` de `POST /orders` tiene que ser el `carrierId` que devolvió `/quote`** (el
  transportista del canal bot). Un id cacheado de una cotización por zonas anterior responde
  `400 INVALID_CARRIER`: volvé a cotizar.
- **Errores:** en `/quote` viajan en el body (`shipping.error`, HTTP 200) y son `SHIPPING_NOT_CONFIGURED`,
  `ADDRESS_NOT_FOUND`, `OUT_OF_RANGE`, `SHIPPING_UNAVAILABLE` y `ADDRESS_REQUIRED`. En `POST /orders` son
  errores HTTP 400 (todos, incluido `SHIPPING_UNAVAILABLE`). La dirección que no se pudo ubicar es
  `ADDRESS_NOT_FOUND` en el body de `/quote` y `ADDRESS_NOT_LOCATED` en `/orders`, con el mismo mensaje.
  `SHIPPING_UNAVAILABLE` (Google no responde) es transitorio: reintentá en unos minutos.
- **`isDeliverable` en las direcciones** es `false` solo si la dirección no se pudo ubicar o su distancia
  ya calculada supera el máximo del canal; `true` si todavía no se calculó. Nuevo campo `distanceKm`
  (`null` si no se calculó).
- **`/store/info` trae `shippingPolicy`:** texto libre del negocio sobre cómo se cobra el envío, para que
  el bot lo use al explicarle al cliente.
- **`POSTCODE_NOT_COVERED` ya no existe**, ni `NO_SHIPPING_ZONES` ni `SHIPPING_RATE_NOT_FOUND`. Las zonas
  de envío y las tarifas por código postal fueron reemplazadas por esta configuración.

---

## 14. Ubicación por WhatsApp cuando no podemos ubicar la dirección

Si Google no encuentra una dirección, no se puede calcular el envío. En ese caso el cliente puede mandar
su **ubicación de WhatsApp** (el pin) y el bot nos la reenvía: el pedido se entrega en ese punto.

**Cuándo pedirla:**

- una dirección con `geocodeStatus: "not_found"` en `GET /customers/:id/addresses`;
- `shipping.error.code = "ADDRESS_NOT_FOUND"` en la respuesta de `POST /quote`;
- `400 ADDRESS_NOT_LOCATED` en `POST /orders`.

Pedile al cliente: "No pudimos ubicar tu dirección. ¿Nos mandás tu ubicación desde WhatsApp?".

**Request:** `PUT /customers/:id/addresses/:addressId/location`

```json
{ "latitude": -34.6037, "longitude": -58.3816 }
```

`latitude` y `longitude` son **números** (no strings). El punto tiene que estar en Argentina: latitud entre
-55.2 y -21.7, longitud entre -73.6 y -53.5.

Responde **200** `{ address }` con `geocodeStatus: "pinned"` e `isDeliverable`. `distanceKm` es `null` justo
después de fijar el punto: la ruta se calcula en el siguiente `POST /quote`. Después de fijarla, volvé a cotizar con `POST /quote`: el envío se calcula por ruta hasta ese punto.

**Errores:**

| HTTP | Código                     | Cuándo                                                                                                                              |
| ---- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| 400  | `INVALID_LOCATION`         | El punto está fuera de Argentina                                                                                                    |
| 400  | `LOCATION_NOT_NEEDED`      | La dirección ya está ubicada (`located`) o todavía está `pending` (cotizá primero). No le muestres este mensaje al cliente tal cual |
| 400  | `INVALID_SHIPPING_ADDRESS` | La dirección no existe, es de otro cliente o está inactiva                                                                          |
| 400  | `VALIDATION_ERROR`         | Coordenadas que no son números (por ejemplo strings)                                                                                |
| 403  | `CUSTOMER_INACTIVE`        | La cuenta del cliente está inactiva: derivar a un asesor                                                                            |
| 404  | `CUSTOMER_NOT_FOUND`       | El cliente no existe                                                                                                                |

**Cosas a tener en cuenta:**

- Se puede volver a llamar para **corregir** un punto ya fijado (`pinned`): la distancia anterior se descarta.
- Si la dirección se edita (calle, número, ciudad, provincia o código postal), el punto se descarta y se
  vuelve a ubicar con Google. Editar solo piso, departamento, notas o alias lo conserva.
- El pedido se entrega en el punto compartido, no en la dirección escrita.

**Valores de `geocodeStatus`** en las direcciones:

| Valor       | Significado                                                   |
| ----------- | ------------------------------------------------------------- |
| `pending`   | Todavía no se intentó ubicar (la primera cotización la ubica) |
| `located`   | Google la ubicó                                               |
| `not_found` | Google no la encontró: pedí la ubicación de WhatsApp          |
| `pinned`    | Ubicada con el punto que mandó el cliente                     |

---

## 15. Envío por zonas (2026-12)

El negocio puede pasar el envío del bot de **por km** a **por zona** desde el panel (`/admin/envios`,
pestaña Bot WhatsApp, "Modo de cobro"). La web sigue cobrando por km. Mientras el modo sea "por km", todo
sigue como en §13.

**Regla:** cada zona tiene un nombre, sus localidades, una **compra mínima** (`freeShippingFrom`) y un
**costo fijo** (`price`). Si el subtotal de productos llega a la compra mínima, el envío es gratis; si
no, se cobra el costo de la zona.

**Cómo se reconoce la zona** (en este orden, la primera que encuentra):

1. Dirección en CABA (`province: "CABA"`): la zona que tenga una localidad de CABA, cualquiera sea el
   barrio escrito en `city`.
2. El `city` de la dirección, sin importar tildes, mayúsculas ni abreviaturas comunes ("Gral." =
   "General", "El Palomar" = "Palomar"), dentro de la misma provincia.
3. De respaldo, la localidad y el partido que devuelve Google para esa dirección o para la ubicación de
   WhatsApp. Cubre errores de tipeo y localidades que no están listadas pero cuyo partido sí. Si Google
   no responde, no falla la cotización: queda `LOCALITY_NOT_COVERED`.

**`POST /quote`**, con zona:

```json
"shipping": {
  "postcode": "1744",
  "options": [
    {
      "carrierId": "c0ff…",
      "carrierName": "Flete Valplas",
      "pricingMode": "per_zone",
      "zoneName": "Oeste 1",
      "locality": "Moreno",
      "freeShippingFrom": 40000,
      "price": 5000,
      "total": 35000,
      "estimatedDays": "1-2"
    }
  ],
  "error": null
}
```

- `locality` es el nombre de la localidad de la zona que matcheó (como lo cargó el negocio), no
  necesariamente el `city` de la dirección.
- No trae `pricePerKm` ni `distanceKm`.
- Ejemplos con Moreno (compra mínima $40.000, costo $5.000): subtotal $30.000 → `price: 5000`,
  `total: 35000`; $40.000 → `price: 0`, `total: 40000`; "moreno" con $39.999 → `price: 5000`,
  `total: 44999`.

**Errores en `/quote`** (HTTP 200, `options: []`):

- `LOCALITY_NOT_COVERED`: la localidad no está en ninguna zona ("Todavía no hacemos envíos a Rosario.").
  Derivá a una persona.
- `SHIPPING_NOT_CONFIGURED`: la zona no tiene costo cargado y el subtotal no llega a la compra mínima
  (con el subtotal sobre el mínimo, el envío es gratis igual). También si el envío del bot está apagado.

Con zonas, el envío **no** devuelve `ADDRESS_NOT_FOUND`/`ADDRESS_NOT_LOCATED`, `OUT_OF_RANGE` ni
`SHIPPING_UNAVAILABLE`.

**`POST /orders`** cobra exactamente lo mismo que `/quote` y responde `400 LOCALITY_NOT_COVERED` o
`400 SHIPPING_NOT_CONFIGURED` en los mismos casos. `shipping_carrier_id` sigue siendo el `carrierId` de
`/quote`.

**`GET /store/info`** suma las zonas activas, para contestar "¿llegan a X?" antes de tener la dirección:

```json
"minimumOrder": null,
"freeShippingFrom": null,
"shippingZones": [
  {
    "name": "Oeste 1",
    "localities": ["Gral. Rodríguez", "Moreno", "Paso del Rey"],
    "freeShippingFrom": 40000,
    "price": 5000
  }
]
```

- `localities` trae todos los nombres cargados, incluidos los alternativos de una misma localidad.
- `price: null` = costo sin dato (ver `SHIPPING_NOT_CONFIGURED`).
- Con envío por zonas, `minimumOrder` y `freeShippingFrom` generales vienen `null`.
- Cualquier cambio de zonas o del modo de cobro sube `storeInfoUpdatedAt` de `GET /catalog/status`.

**Direcciones:** `isDeliverable` es `true` si la dirección cae en una zona (con los datos ya guardados) y
`zoneName` dice cuál; `distanceKm` es `null`. La cotización puede encontrar la zona aunque la dirección
diga `isDeliverable: false`, porque recién ahí se consulta el respaldo de Google: ante la duda, cotizá.

## 16. Faltantes confirmados (`backorder_units`, 2026-12)

Si el cliente pide 500 y hay 300, el bot puede confirmar con la persona a cargo que se reponen las 200
que faltan y vender igual. Se activa en el bot con `ECOM_ACEPTA_FALTANTES=true`.

**Request.** Campo opcional en los ítems por `units` de `/quote` y `/orders`:

```json
{ "product_id": "3f6c…", "units": 500, "backorder_units": 200 }
```

- `backorder_units` son las unidades **sin stock** que el equipo autorizó vender (1 a `units`). El ítem
  se acepta si `units <= availableStock + backorder_units`. Vale también con stock en 0.
- Solo en ítems por `units`: en un ítem por presentación, o mayor que `units`, responde
  `400 VALIDATION_ERROR`. Sin el campo, todo funciona como antes.
- Si el mismo producto viene en varios ítems `units`, los `backorder_units` se suman.
- Es un **máximo**: la orden guarda lo que realmente falta al crearse. Si entre la autorización y la
  orden entró stock, se usa primero el stock (con 450 disponibles, `units: 500, backorder_units: 200`
  guarda 50 a reponer).

**Verificación** (300 en stock):

| `units` | `backorder_units` | Resultado                                                |
| ------- | ----------------- | -------------------------------------------------------- |
| 500     | –                 | `INSUFFICIENT_STOCK`, `available: 300`, `requested: 500` |
| 500     | 200               | Se acepta: reserva 300, quedan 200 a reponer             |
| 500     | 150               | `INSUFFICIENT_STOCK`, `available: 300`, `requested: 500` |
| 300     | –                 | Se acepta                                                |

**Respuestas.**

- `/quote`: cada línea de `items` y cada entrada de `requested` traen `backorderUnits` (lo que se
  guardaría a reponer). El `subtotal` se informa aunque falte stock, para mostrar el precio.
- `/orders` `409 INSUFFICIENT_STOCK`: `error.details = { productId, available, requested }`.
- La orden (`POST /orders` y `GET /orders/:orderNumber`): cada línea trae `units`, `backorderUnits` y
  `backorderArrivedAt`.

**Stock y reposición.**

- La orden reserva y, al pagarse, descuenta **solo lo que había en stock**.
- Las unidades a reponer quedan en el pedido y en el panel (`/admin/reposicion` y el detalle del
  pedido). Cuando entra la mercadería, la persona a cargo aprieta **"Llegó"**: ahí se asignan al pedido
  (se reservan si el pago está pendiente, se descuentan si ya se pagó).
- Hasta que llegue, el pedido no se puede preparar, enviar ni editar.
- Si el pedido se cancela o vence antes de que llegue, se devuelve solo lo reservado o descontado.
- El bot puede seguir escribiendo `A reponer: 200 de Bolsa 40x50 (R12)` en `notes`: el panel lo muestra
  en el detalle del pedido.
