# API Endpoints Reference

Base URL: `http://localhost:3001/api` (desarrollo) / `https://valplas-tienda-develop.up.railway.app/api` (producción)

## 🔐 Authentication

| Method | Endpoint         | Auth | Description             |
| ------ | ---------------- | ---- | ----------------------- |
| POST   | `/auth/register` | ❌   | Registrar nuevo usuario |
| POST   | `/auth/login`    | ❌   | Iniciar sesión          |
| POST   | `/auth/logout`   | ✅   | Cerrar sesión           |
| GET    | `/auth/me`       | ✅   | Obtener usuario actual  |
| POST   | `/auth/refresh`  | ✅   | Renovar access token    |

## 📦 Products

| Method | Endpoint               | Auth | Roles        | Description                |
| ------ | ---------------------- | ---- | ------------ | -------------------------- |
| GET    | `/products`            | ❌   | -            | Listar productos (público) |
| GET    | `/products/slug/:slug` | ❌   | -            | Obtener producto por slug  |
| GET    | `/products/:id`        | ❌   | -            | Obtener producto por ID    |
| POST   | `/products`            | ✅   | admin, owner | Crear producto             |
| PUT    | `/products/:id`        | ✅   | admin, owner | Actualizar producto        |
| DELETE | `/products/:id`        | ✅   | admin, owner | Eliminar producto          |

### Unidad de venta (admin, camelCase)

`POST /products` y `PUT /products/:id` aceptan tres campos opcionales que describen la unidad de venta
(sirven para armar los textos de las presentaciones en el catálogo, el carrito y el bot):

| Campo                 | Tipo             | Descripción                                                            |
| --------------------- | ---------------- | ---------------------------------------------------------------------- |
| `unitLabel`           | string ≤ 30/null | Nombre de la unidad: `"paquete"`, `"caja"`. `""` se guarda como `null` |
| `unitContentQuantity` | number > 0/null  | Cantidad que trae cada unidad: `100`                                   |
| `unitContentLabel`    | string ≤ 40/null | Qué contiene: `"bolsas"`. Va junto con `unitContentQuantity`           |

`unitContentQuantity` y `unitContentLabel` se envían **juntos** (ambos con valor o ambos vacíos); si no,
`400 VALIDATION_ERROR`.

### Atributos y tags (admin, camelCase)

`POST /products` y `PUT /products/:id` aceptan dos campos opcionales más:

| Campo        | Tipo                                       | Descripción                                                                                                                                                                |
| ------------ | ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `attributes` | `[{ attributeId, value }]` (máx. 100)      | Valores de atributos del diccionario (sección Atributos más abajo). **Reemplaza** todos los valores del producto (`[]` los borra). `value` es número o texto según el tipo |
| `tags`       | string[] (máx. 30 tags, 40 caracteres c/u) | Sinónimos de búsqueda. Se normalizan (minúscula, espacios colapsados, sin vacíos ni duplicados). Reemplaza los anteriores                                                  |

- Un valor que no cumple su definición (tipo, opción inexistente) responde `400 INVALID_ATTRIBUTE_VALUE`
  con el detalle por atributo en `error.details`.
- El detalle admin del producto devuelve `attributes: [{ attributeId, key, label, value, unit, valueType }]`
  y `tags`.
- El catálogo público (`/products`, `/products/slug/:slug`) devuelve `attributes: [{ key, label, value, unit }]`
  y **nunca** `tags`. El bot recibe `attributes` y `tags` (los del producto más los de su categoría y
  ancestros): ver [BOT_API.md](./BOT_API.md).

### Precios por cantidad (presentaciones, admin)

- `GET /products/:id/price-tiers` (solo admin/owner; sin sesión 401) y `PUT /products/:id/price-tiers`
  (reemplaza todas las presentaciones del producto, en una sola transacción). Cada tier del PUT:
  `{ priceListId, botPriceListId?, minQuantity, label? }`.
- Respuesta (GET y PUT) por tier: `{ id, productId, priceListId, priceListName, priceListActive, minQuantity,
label, unitPrice, botPriceListId, botPriceListName, botPriceListActive, botUnitPrice, isActive, createdAt,
updatedAt }`. "Activa" = `is_active` y sin borrar; `unitPrice` / `botUnitPrice` son `null` si la lista de esa
  columna no está activa (el GET igual devuelve la presentación). Sin lista del bot los cuatro campos `bot*`
  son `null`.
- `botPriceListId` del PUT: UUID = asigna esa lista del bot, `null` = el bot no vende la presentación,
  **ausente = conserva** la que tenía esa `minQuantity`. Una lista que cambia (web o bot) debe estar activa
  (`400 PRICE_LIST_NOT_FOUND`); una inactiva se acepta solo si esa presentación ya la tenía en esa columna.
  La lista del bot no puede repetirse entre presentaciones:
  - repetida dentro del body: `400 VALIDATION_ERROR` (refine de Zod, "No puede haber dos presentaciones con
    la misma lista del bot");
  - choque contra una lista del bot conservada (ausente en el body): `400 DUPLICATE_BOT_PRICE_LIST`.

  La misma lista puede ser web de una presentación y del bot de otra. La asignación masiva web ignora
  `botPriceListId` y conserva las listas del bot.

- `label` (opcional, ≤ 40 caracteres, `""` se guarda como `null`): nombre de la presentación, por ejemplo
  `"Bulto de 10 paquetes"`. Si falta, se usa un nombre por defecto (`Bulto`, `Bulto x12`, o la unidad de venta
  para la presentación base).
- **Validación:** no puede haber dos presentaciones con la misma `priceListId` en un mismo producto
  (`400 VALIDATION_ERROR`, "No puede haber dos presentaciones con la misma lista de precios"). Lo mismo
  aplica a `POST /products/price-tiers/bulk-preview` y `bulk-confirm`. Motivo: el precio se busca por
  (producto, lista) y con listas repetidas la línea podría resolverse a otro bulto.

### Asignación masiva de listas del bot (admin)

- `POST /products/price-tiers/bot-bulk-preview` y `POST /products/price-tiers/bot-bulk-confirm` (solo
  admin/owner; sin sesión 401). Body en camelCase:
  `{ mappings: [{ webPriceListId, botPriceListId }], filter: { all | categoryId | brandId }, conflictResolution? }`
  (`conflictResolution: 'skip' | 'overwrite'` solo en confirm). `mappings`: mínimo 1, UUIDs, sin
  `webPriceListId` repetido (`400 VALIDATION_ERROR`, "No puede haber dos filas con la misma lista web"); dos
  filas sí pueden ir a la misma lista del bot. Todas las listas deben estar activas
  (`400 PRICE_LIST_NOT_FOUND`).
- Por cada presentación cuya lista web tiene fila: sin lista del bot se asigna; con otra distinta es un
  **conflicto** (`overwrite` asigna, `skip` no cambia y suma a `omitted`); si el destino ya es la actual no
  hace nada. Nunca crea presentaciones ni cambia `priceListId`.
- **Choque:** si el resultado dejaría una lista del bot repetida dentro de un producto, ese producto se
  saltea entero (también con `overwrite`) y se informa en `skippedProducts`.
- Preview (no escribe): `{ toAssign: { skip, overwrite }, conflicts: [{ productId, productName, minQuantity,
currentBotPriceListName, newBotPriceListName }], skippedProducts: { skip: [...], overwrite: [...] } }`,
  con `skippedProducts[i] = { productId, productName, botPriceListName }`. `toAssign` es la cantidad de
  presentaciones que se asignarían con cada opción (`skip` / `overwrite`).
- Confirm: `{ assigned, omitted, skippedProducts }`. Recalcula todo en el servidor, en una transacción, con
  los productos y presentaciones bloqueados, y un solo `UPDATE` (el intercambio de listas entre
  presentaciones es válido).

## 📂 Categories

| Method | Endpoint                        | Auth | Roles        | Description                  |
| ------ | ------------------------------- | ---- | ------------ | ---------------------------- |
| GET    | `/categories`                   | ❌   | -            | Listar categorías (público)  |
| GET    | `/categories/:id`               | ❌   | -            | Obtener categoría por ID     |
| POST   | `/categories`                   | ✅   | admin, owner | Crear categoría              |
| PUT    | `/categories/:id`               | ✅   | admin, owner | Actualizar categoría         |
| DELETE | `/categories/:id`               | ✅   | admin, owner | Eliminar categoría           |
| PATCH  | `/categories/:id/toggle-active` | ✅   | admin, owner | Activar/desactivar categoría |

- `POST /categories` y `PUT /categories/:id` aceptan `tags` (string[], mismas reglas y límites que en
  productos). Los tags de una categoría se heredan a sus productos y subcategorías en la búsqueda del bot.
- `GET /categories` y `GET /categories/:id` tienen **auth opcional**: los `tags` solo se devuelven si el
  request viene autenticado como `admin` u `owner`; para el resto de los usuarios y el público se omiten.

## 🧩 Atributos

Diccionario de características de producto (ancho, alto, micrones, color…). Solo `admin` y `owner`. Los
requests van en **snake_case** (a diferencia de `attributes`/`tags` de productos, que van en camelCase); las
respuestas, en camelCase.

| Method | Endpoint                               | Auth | Roles        | Description                                                                     |
| ------ | -------------------------------------- | ---- | ------------ | ------------------------------------------------------------------------------- |
| GET    | `/attributes`                          | ✅   | admin, owner | Listar definiciones con sus categorías (`page`, `limit` ≤ 200; 200 por defecto) |
| GET    | `/attributes/for-category/:categoryId` | ✅   | admin, owner | Atributos activos de la categoría y sus ancestros, sin duplicados               |
| POST   | `/attributes`                          | ✅   | admin, owner | Crear definición                                                                |
| PATCH  | `/attributes/:id`                      | ✅   | admin, owner | Editar definición (`key` y `value_type` son inmutables)                         |
| DELETE | `/attributes/:id`                      | ✅   | admin, owner | Eliminar una definición sin valores cargados                                    |
| PUT    | `/attributes/:id/categories`           | ✅   | admin, owner | Reemplazar las categorías asignadas: `{ category_ids: string[] }`               |

- **Crear (`POST`)**: `key` (`^[a-z][a-z0-9_]{1,39}$`), `label` (≤ 60), `value_type` (`number` · `text` ·
  `option`), `unit` (≤ 20, opcional), `options` (obligatorio y no vacío solo para `option`; prohibido para
  los otros tipos), `aliases` (≤ 30 sinónimos en minúscula), `display_order`, `is_active`.
- **Editar (`PATCH`)**: `label`, `unit`, `options`, `aliases`, `display_order`, `is_active` (al menos uno).
  Mandar `key` o `value_type` responde `400 VALIDATION_ERROR`.
- `for-category` devuelve los atributos de la categoría y de todas sus ancestras, ordenados por
  `display_order` de la asignación y luego de la definición.
- **Errores:**
  - `404 ATTRIBUTE_NOT_FOUND`, `404 CATEGORY_NOT_FOUND` (categoría inexistente en `for-category` o en
    `category_ids`).
  - `409 ATTRIBUTE_KEY_EXISTS`: ya existe un atributo con esa `key`.
  - `409 ATTRIBUTE_IN_USE` (`DELETE`): tiene valores cargados en productos; desactivarlo con
    `PATCH { "is_active": false }`.
  - `409 ATTRIBUTE_OPTION_IN_USE` (`PATCH`): se quiso quitar una opción que usan productos; `error.details`
    lista los valores en uso.

## 🏷️ Brands

| Method | Endpoint             | Auth | Roles        | Description             |
| ------ | -------------------- | ---- | ------------ | ----------------------- |
| GET    | `/brands`            | ❌   | -            | Listar marcas (público) |
| GET    | `/brands/slug/:slug` | ❌   | -            | Obtener marca por slug  |
| GET    | `/brands/:id`        | ❌   | -            | Obtener marca por ID    |
| POST   | `/brands`            | ✅   | admin, owner | Crear marca             |
| PUT    | `/brands/:id`        | ✅   | admin, owner | Actualizar marca        |
| DELETE | `/brands/:id`        | ✅   | admin, owner | Eliminar marca          |

## 🗂️ Catalog

| Method | Endpoint            | Auth | Description                                                                                                            |
| ------ | ------------------- | ---- | ---------------------------------------------------------------------------------------------------------------------- |
| GET    | `/catalog/products` | ❌   | Catálogo público: productos activos con stock, precio y presentaciones (solo productos con lista de precio web activa) |

## 🛒 Cart

| Method | Endpoint                 | Auth | Description                 |
| ------ | ------------------------ | ---- | --------------------------- |
| GET    | `/cart`                  | ✅   | Obtener carrito del usuario |
| POST   | `/cart/items`            | ✅   | Agregar item al carrito     |
| PUT    | `/cart/items/:productId` | ✅   | Actualizar cantidad de item |
| DELETE | `/cart/items/:productId` | ✅   | Eliminar item del carrito   |
| DELETE | `/cart`                  | ✅   | Vaciar carrito              |
| POST   | `/cart/sync`             | ✅   | Sincronizar carrito         |

## 📍 Addresses

| Method | Endpoint                     | Auth | Description                      |
| ------ | ---------------------------- | ---- | -------------------------------- |
| GET    | `/addresses/me`              | ✅   | Listar mis direcciones           |
| GET    | `/addresses/me/default`      | ✅   | Obtener mi dirección por defecto |
| POST   | `/addresses`                 | ✅   | Crear dirección                  |
| GET    | `/addresses/:id`             | ✅   | Obtener dirección por ID         |
| PATCH  | `/addresses/:id`             | ✅   | Actualizar dirección             |
| DELETE | `/addresses/:id`             | ✅   | Eliminar dirección               |
| POST   | `/addresses/:id/set-default` | ✅   | Establecer como predeterminada   |

## 📋 Orders

| Method | Endpoint                                          | Auth | Roles        | Description                                                                                     |
| ------ | ------------------------------------------------- | ---- | ------------ | ----------------------------------------------------------------------------------------------- |
| GET    | `/orders/me`                                      | ✅   | customer     | Listar mis pedidos                                                                              |
| GET    | `/orders/me/summary`                              | ✅   | customer     | Resumen de mis pedidos                                                                          |
| POST   | `/orders`                                         | ✅   | customer     | Crear pedido                                                                                    |
| GET    | `/orders/:id`                                     | ✅   | -            | Obtener pedido por ID                                                                           |
| GET    | `/orders/number/:orderNumber`                     | ✅   | -            | Obtener pedido por número                                                                       |
| PATCH  | `/orders/:id/status`                              | ✅   | admin, owner | Actualizar estado; 409 `BACKORDER_PENDING` al preparar/enviar con faltantes sin reponer         |
| POST   | `/orders/:id/cancel`                              | ✅   | -            | Cancelar pedido                                                                                 |
| GET    | `/orders/admin/all`                               | ✅   | admin, owner | Listar todos los pedidos (filtros, cursor o página)                                             |
| POST   | `/orders/admin/create`                            | ✅   | admin, owner | Crear pedido para un cliente                                                                    |
| PATCH  | `/orders/admin/:id`                               | ✅   | admin, owner | Editar ítems y dirección (solo "En proceso"); 409 `BACKORDER_PENDING` con faltantes sin reponer |
| GET    | `/orders/admin/backorders`                        | ✅   | admin, owner | Faltantes confirmados del bot sin reponer, por (pedido, producto), paginado                     |
| POST   | `/orders/admin/:id/backorders/:productId/arrived` | ✅   | admin, owner | "Llegó": `{ received_units? }` suma stock y asigna el faltante al pedido (reserva o descuenta)  |

Faltantes confirmados (`order_items.backorder_units`, migración 067): el bot vende unidades sin stock
que el equipo autorizó reponer. El pedido reserva y descuenta solo lo que había; el resto se asigna al
pedido con "Llegó". Errores del "Llegó": 409 `INSUFFICIENT_STOCK` (cargá primero el stock),
409 `BACKORDER_ALREADY_ARRIVED`, 409 `ORDER_NOT_ACTIVE` (cancelado, fallido o reembolsado),
404 `BACKORDER_NOT_FOUND`. Ver [BOT_API.md §16](./BOT_API.md).

## 🚚 Shipping

Envío por km desde el depósito, configurable por canal (web / bot). El bot puede cobrar **por zona**
(`pricing_mode: "per_zone"`): zonas con localidades, compra mínima para envío gratis y costo fijo. Las
zonas y tarifas por código postal viejas ya no existen.

| Method | Endpoint                               | Auth | Roles        | Description                                                                                     |
| ------ | -------------------------------------- | ---- | ------------ | ----------------------------------------------------------------------------------------------- |
| GET    | `/shipping/quote`                      | ✅   | -            | Cotizar envío a una dirección guardada (`address_id`, `cart_total`; staff: `channel`)           |
| GET    | `/shipping/carriers`                   | ❌   | -            | Transportistas activos y propios (sin integraciones externas ni `config`)                       |
| GET    | `/shipping/settings`                   | ✅   | admin, owner | Depósito y configuración de los canales web y bot                                               |
| PUT    | `/shipping/settings/depot`             | ✅   | admin, owner | Guardar y ubicar la dirección del depósito                                                      |
| PUT    | `/shipping/settings/channels/:channel` | ✅   | admin, owner | Configurar un canal; `pricing_mode` opcional (`per_zone` solo en bot; sin el campo se conserva) |
| POST   | `/shipping/settings/simulate`          | ✅   | admin, owner | Simular el envío por km a una dirección de texto                                                |
| GET    | `/shipping/settings/zones`             | ✅   | admin, owner | Zonas del bot con sus localidades                                                               |
| POST   | `/shipping/settings/zones`             | ✅   | admin, owner | Crear zona; 409 `LOCALITY_IN_OTHER_ZONE` / `ZONE_NAME_TAKEN`                                    |
| PUT    | `/shipping/settings/zones/:id`         | ✅   | admin, owner | Editar zona (reemplaza montos y la lista completa de localidades)                               |
| DELETE | `/shipping/settings/zones/:id`         | ✅   | admin, owner | Borrar zona (los pedidos conservan su snapshot)                                                 |
| POST   | `/shipping/settings/zones/match`       | ✅   | admin, owner | Probar en qué zona cae `{ city, province, subtotal }` (`LOCALITY_NOT_COVERED` si en ninguna)    |
| GET    | `/shipping/admin/carriers`             | ✅   | admin, owner | Listar todos los transportistas                                                                 |
| GET    | `/shipping/admin/carriers/:id`         | ✅   | admin, owner | Detalle de un transportista                                                                     |
| POST   | `/shipping/admin/carriers`             | ✅   | admin, owner | Crear transportista                                                                             |
| PATCH  | `/shipping/admin/carriers/:id`         | ✅   | admin, owner | Actualizar transportista                                                                        |
| DELETE | `/shipping/admin/carriers/:id`         | ✅   | admin, owner | Eliminar transportista                                                                          |

## 📦 Shipments (transportistas integrados)

Backoffice de envíos tercerizados (Andreani; Correo Argentino en camino). Todas las rutas son solo `admin`/`owner`.
Arquitectura y cómo sumar un transportista: [SHIPPING_CARRIERS.md](./SHIPPING_CARRIERS.md). Andreani:
[ANDREANI_INTEGRATION.md](./ANDREANI_INTEGRATION.md).

Un transportista está **activo** si tiene integración, su variable de entorno (`<PREFIX>_MODE`) no está en `disabled` y
el switch del admin está encendido. Crear o previsualizar con uno inactivo da 409 `CARRIER_DISABLED` (`details.reason`:
`env_disabled` / `admin_disabled`); sin integración, 404 `CARRIER_NOT_INTEGRATED`. Los envíos ya creados se siguen
operando (tracking, etiqueta, cancelar) mientras el entorno lo permita.

| Method | Endpoint                             | Auth  | Roles        | Description                                                                       |
| ------ | ------------------------------------ | ----- | ------------ | --------------------------------------------------------------------------------- |
| GET    | `/shipments/config`                  | ✅    | admin, owner | Transportistas activos con sus capacidades (`{ carriers }`)                       |
| GET    | `/shipments/integrations`            | ✅    | admin, owner | Integraciones con estado de entorno/admin (`?active=true\|false`)                 |
| PATCH  | `/shipments/integrations/:code`      | ✅    | admin, owner | Prender/apagar (`{ enabled }`); 409 `CARRIER_ENV_DISABLED` si el entorno lo apaga |
| POST   | `/shipments/branches/search`         | ✅    | admin, owner | Sucursales de retiro (body `carrier`, `postcode`, `limit`)                        |
| GET    | `/shipments/orders/:orderId/preview` | ✅    | admin, owner | Bultos, campos del transportista y warnings (`?carrier=`)                         |
| POST   | `/shipments/orders/:orderId`         | ✅    | admin, owner | Crear envío (body `carrier`, `service_type`, `carrier_fields`)                    |
| POST   | `/shipments/:id/cancel`              | ✅    | admin, owner | Cancelar envío (Andreani: asíncrono, confirma el job)                             |
| POST   | `/shipments/:id/discard`             | ✅    | admin, owner | Descartar envío trabado (solo local)                                              |
| POST   | `/shipments/:id/refresh`             | ✅    | admin, owner | Actualizar tracking ahora                                                         |
| GET    | `/shipments/:id/label`               | ✅    | admin, owner | Descargar etiqueta (PDF)                                                          |
| POST   | `/webhooks/andreani`                 | Basic | Andreani     | Novedades PUSH (opcional; 404 si no hay credenciales PUSH)                        |

Notas de pedidos: `GET /orders/:id` incluye `shipments` (con eventos) y `GET /orders` incluye `active_shipment`;
`PATCH /orders/:id/status` es solo admin/owner y devuelve 409 `ORDER_STATUS_CONFLICT` si el estado cambió en el medio;
los clientes solo pueden cancelar pedidos `pending_payment`; cancelar un pedido con envío activo da 409 `SHIPMENT_ACTIVE`.

## 👥 Users

| Method | Endpoint                | Auth | Roles        | Description              |
| ------ | ----------------------- | ---- | ------------ | ------------------------ |
| GET    | `/users`                | ✅   | admin, owner | Listar usuarios          |
| GET    | `/users/stats`          | ✅   | admin, owner | Estadísticas de usuarios |
| POST   | `/users`                | ✅   | admin, owner | Crear usuario            |
| GET    | `/users/:id`            | ✅   | admin, owner | Obtener usuario por ID   |
| GET    | `/users/:id/stats`      | ✅   | admin, owner | Estadísticas de usuario  |
| PATCH  | `/users/:id`            | ✅   | admin, owner | Actualizar usuario       |
| PATCH  | `/users/:id/role`       | ✅   | owner        | Cambiar rol de usuario   |
| DELETE | `/users/:id`            | ✅   | owner        | Eliminar usuario         |
| POST   | `/users/:id/activate`   | ✅   | admin, owner | Activar usuario          |
| POST   | `/users/:id/deactivate` | ✅   | admin, owner | Desactivar usuario       |

## 🤖 Bot de WhatsApp

Auth por header `X-Api-Key` (server-to-server, sin cookies ni CSRF). Contrato completo, ejemplos y
webhook saliente: [BOT_API.md](./BOT_API.md).

| Method | Endpoint                                | Description                                   |
| ------ | --------------------------------------- | --------------------------------------------- |
| GET    | `/bot/catalog/categories`               | Árbol de categorías activas                   |
| GET    | `/bot/catalog/status`                   | Versión del catálogo (para detectar cambios)  |
| GET    | `/bot/store/info`                       | Info del negocio (horarios, pagos, contacto)  |
| GET    | `/bot/catalog/products`                 | Buscar productos con stock y presentaciones   |
| GET    | `/bot/catalog/products/:id`             | Detalle de producto (precio y stock actuales) |
| GET    | `/bot/customers/by-phone/:phone`        | Buscar cliente por teléfono                   |
| POST   | `/bot/customers`                        | Buscar o crear cliente por teléfono           |
| GET    | `/bot/customers/:id/addresses`          | Direcciones del cliente                       |
| POST   | `/bot/customers/:id/addresses`          | Agregar dirección                             |
| GET    | `/bot/customers/:id/orders`             | Órdenes del cliente                           |
| POST   | `/bot/quote`                            | Cotizar carrito (precio, stock y envío)       |
| POST   | `/bot/orders`                           | Crear orden `WSP-` y link de Mercado Pago     |
| GET    | `/bot/orders/:orderNumber`              | Estado y detalle de la orden                  |
| POST   | `/bot/orders/:orderNumber/payment-link` | Regenerar link de pago                        |
| POST   | `/bot/orders/:orderNumber/cancel`       | Cancelar orden pendiente de pago              |

## 🏪 Info del negocio (admin)

Datos que consume el bot en `GET /bot/store/info` (ver [BOT_API.md](./BOT_API.md)). Roles: `admin`, `owner`.

| Method | Endpoint               | Auth | Roles        | Description                                              |
| ------ | ---------------------- | ---- | ------------ | -------------------------------------------------------- |
| GET    | `/settings/store-info` | ✅   | admin, owner | Info del negocio. Respuesta envuelta: `{ storeInfo }`    |
| PUT    | `/settings/store-info` | ✅   | admin, owner | Reemplaza todo: los campos omitidos o vacíos quedan null |

Body del `PUT` en **snake_case** (todos opcionales; `''`/omitido → null):

- `business_hours` (texto, máx. 2000), `additional_info` (máx. 5000), `pickup_address` (máx. 500).
- `delivery_days`: array de `monday`…`sunday` (los duplicados se eliminan sin avisar; un array vacío se guarda y se devuelve como `null`). `delivery_zones`: array de textos (máx. 50, 100 c/u).
- `payment_methods`: array de `mercadopago`, `transfer`, `cash_on_delivery`, `cash_pickup`.
- `minimum_order`, `free_shipping_from`: número >= 0.
- `transfer_alias` (máx. 40), `transfer_cbu` (exactamente 22 dígitos), `transfer_holder` (máx. 100), `transfer_bank` (máx. 60).
- `price_list_url`: URL `https://` (máx. 500). `contact_phone`: se normaliza a E.164 (inválido → 400). `contact_email`: email válido, en minúsculas.
- Errores de validación: `400 VALIDATION_ERROR`. `0` es un monto válido (no equivale a "sin dato"). Guardar invalida el caché de 60 s del bot, que es por instancia de la API.

Respuesta (camelCase): `{ success: true, data: { storeInfo: { businessHours, deliveryDays, deliveryZones, minimumOrder, freeShippingFrom, paymentMethods, transferDetails: { alias, cbu, holder, bank } | null, pickupAddress, priceListUrl, contactPhone, contactEmail, additionalInfo, updatedAt } } }`.

## 🔑 Roles y Permisos

| Rol        | Descripción                                       |
| ---------- | ------------------------------------------------- |
| `customer` | Cliente - puede comprar y ver sus pedidos         |
| `driver`   | Chofer - puede ver y actualizar pedidos asignados |
| `admin`    | Administrador - gestión completa excepto usuarios |
| `owner`    | Dueño - acceso completo a todo el sistema         |

## 📝 Notas

- **Auth**: ✅ = Requiere autenticación (Bearer token), ❌ = Público
- **Base URL producción**: Las rutas NO incluyen `/admin` - todas las operaciones administrativas se protegen con roles
- **Formato de respuesta**: Todas las respuestas siguen el formato `ApiResponse`:
  ```typescript
  {
    success: boolean;
    data?: T;
    error?: { code: string; message: string; };
    pagination?: { page, limit, total, totalPages };
  }
  ```
