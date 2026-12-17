# Envío por distancia para la web y el bot

Fecha: 2026-12-15 · Rama: `feature/distance-shipping` (desde `develop`)
Origen: pedido 9 del equipo del bot (`pedidos-al-backend-121226.md`) y decisiones del usuario.

Marcas: **[U]** lo decidió el usuario. **[B]** lo pidió el equipo del bot y el usuario no lo cambió.
**[P]** es propuesta nuestra: se puede corregir al revisar.

## Intención

Hoy el envío se cobra por zonas y códigos postales. Cada carrier tiene una tarifa fija por zona,
con un monto de envío gratis. El negocio reparte con flete propio desde un depósito y quiere cobrar
lo que le cuesta: **un precio por km de ida desde el depósito**. Además quiere envío sin cargo por
tramos de distancia y monto de compra. Por ejemplo: hasta 10 km gratis comprando desde $40.000,
hasta 20 km desde $55.000. Algunos tramos pueden no tener envío sin cargo. **[U]**

Es la segunda mitad de "configuración separada por canal". La primera, las listas de precio por
canal, ya está en develop (PR #226). La web y el bot usan el mismo mecanismo, cada uno con su
propia configuración en tabs Web / Bot. **[U]** Esto reemplaza la decisión del equipo del bot
(2026-12-12) de que la web enviara solo por Andreani.

## Objetivos

1. Configurar un depósito único, desde donde salen los pedidos. **[U]**
2. Cada canal (web y bot) tiene su precio por km, su distancia máxima y sus tramos de envío gratis.
   **[U]**
3. La distancia es la real por calle, en auto, y no la línea recta. La calculan Google Geocoding
   API y Google Routes API. **[U]**
4. La cotización (checkout web, `/api/bot/quote`) y el pedido (`POST /orders` web y bot) cobran lo
   mismo con la misma regla.
5. Cada pedido guarda los km cobrados, el precio por km y el monto de envío gratis que aplicó. **[B]**
6. Dejan de usarse las zonas y las tarifas por zona. **[U]**

## No objetivos

- Cotizar Andreani en tiempo real en el checkout (PR-B de Andreani, otro proyecto). Andreani
  sigue igual: el admin crea el envío después de la venta. Verificado en `shipment.domain.ts`
  (`createForOrder`): el envío manual no depende del carrier del pedido, solo pide pago
  confirmado y dirección. La creación automática (`shipment-auto.ts`) corre solo si el carrier del
  pedido tiene `code = 'andreani'`, y el checkout nuevo nunca lo asigna, así que queda sin uso
  hasta el PR-B. Mientras tanto, un cliente web más lejos que la distancia máxima no puede comprar
  con envío por el checkout. Eso se aceptó al elegir la opción B. **[U]**
- Más de un depósito.
- Un cargo mínimo de envío o un precio distinto para la vuelta. **[P]**
- Autocompletado de direcciones de Google en el formulario. El backend geocodifica lo que el
  cliente escribe. **[P]** Si después hace falta, se agrega sin cambiar este diseño.
- Corregir a mano la distancia de una dirección. Si Google no la ubica, el cliente la corrige o el
  admin arma el pedido con `createAdminOrder`, que no valida el envío. **[P]**
- Borrar las tablas `shipping_zones` y `shipping_rates`. Dejan de usarse; se borran en otra
  migración cuando esto esté en producción. **[P]**

## Anti-objetivos (sería un fracaso aunque funcione)

- Que el cliente pueda elegir su distancia: mandar `place_id`, `latitude` o `longitude` propios
  y pagar menos.
- Que `/quote` y `POST /orders` cobren distinto para la misma dirección, subtotal y canal. Ver
  "Qué subtotal se usa".
- Que la web use la configuración del bot o al revés.
- Cobrar con una ubicación aproximada, como el centro de la ciudad o del código postal.
- Que un listado de direcciones llame a Google una vez por dirección.
- Que los tests modifiquen la configuración real de envíos. La base de dev es la misma que usa
  staging.

## Restricciones

- **Términos de Google [U, ya aceptado]:** `place_id` se puede guardar sin límite. Cualquier otro
  dato de Google (coordenadas, distancias, dirección formateada) se puede guardar como máximo
  30 días. No se guardan coordenadas.
- **Costo:** Geocoding y Routes Compute Routes Essentials tienen 10.000 consultas gratis por mes
  cada uno. Hay que mantenerse en el SKU Essentials: Routes sin tráfico y pidiendo solo
  `routes.distanceMeters`.
- `orders.shipping_cost` es `INTEGER` (pesos). El precio del envío se redondea al peso.
- Próxima migración: `062`. Nunca editar una migración existente.
- Prohibidas las consultas N+1. Las llamadas a Google se hacen solo al guardar una dirección y al
  cotizar una dirección puntual.
- Hoy `GOOGLE_MAPS_API_KEY` en `apps/api/.env` es un placeholder que Google rechaza. Hace falta
  una clave real.

## Enfoques considerados

**Proveedor de mapas:**

| Opción                                          | Calidad en el conurbano                                          | Costo                                                      | Operación                              |
| ----------------------------------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------- | -------------------------------------- |
| **Google Geocoding + Routes** (elegido **[U]**) | La mejor: calles y alturas                                       | $0 con este volumen (10k/mes gratis por SKU), pide tarjeta | Ninguna                                |
| OpenStreetMap propio (Nominatim + OSRM)         | Menos alturas cargadas                                           | Servidor propio                                            | Instalar, actualizar mapas, monitorear |
| OpenRouteService                                | Igual que OSM                                                    | Plan pago para uso comercial                               | Ninguna                                |
| Georef (gobierno)                               | Solo ubica, no calcula rutas. Falló 1 de 3 direcciones de prueba | Gratis                                                     | Ninguna                                |

Los servidores públicos de Nominatim y OSRM no permiten uso en producción.

**Dónde vive la configuración por canal:**

1. **Tabla nueva con una fila por canal** (elegido **[P]**). Cada fila tiene carrier, precio por km,
   máximo y tramos, y se valida con constraints.
2. Un modo "por km" dentro de `shipping_carriers.config` (jsonb). Mezcla qué es el transportista
   con cuánto cobra cada canal, y no se puede validar en la base.
3. Conservar las zonas y agregar tarifas por km. Mantiene dos sistemas y el bug de cobertura:
   `zoneCoversPostcode` ignora las provincias.

## Regla de precio

Para un canal con configuración activa, la dirección `D` y un subtotal `S`:

1. `metros` = `routes[0].distanceMeters` de Google Routes, desde el depósito hasta `D`, en auto.
2. `km = ceil(metros / 100) / 10`, con un decimal. Por ejemplo, 18.040 m son 18,1 km. **[B]**
   Este `km` se usa en todas las comparaciones y es el que se muestra.
3. Si `km > max_distance_km`, el error es `OUT_OF_RANGE`.
4. `tramo` es el primer tramo, en orden de `max_km` ascendente, con `km <= max_km`. El límite es
   inclusivo: 10,0 km entra en "hasta 10 km".
5. `free_shipping_from = tramo?.min_amount ?? null`. Pasado el último tramo, siempre se cobra.
6. `price = (free_shipping_from != null && S >= free_shipping_from) ? 0 : round(km × price_per_km)`.

`S` es el subtotal de productos del canal, el mismo que calcula `priceOrderItems`.

**Qué subtotal se usa [P]:**

- `createOrder` siempre recalcula `S` en el servidor y es el que manda.
- `/api/bot/quote` también lo calcula en el servidor (ya lo hace).
- `GET /api/shipping/quote` de la web usa el `cart_total` que manda el cliente, como hoy, y es
  solo para mostrar. El carrito web se arma con los precios del servidor, así que coinciden salvo
  que un precio cambie entre la cotización y el pedido. En ese caso cobra lo que calcula
  `createOrder`, igual que hoy con los productos.

**Ejemplos que fijan la regla [B]:** precio por km $2.000; tramos 10 km/$40.000, 20 km/$55.000 y
30 km/$80.000; máximo 300 km.

| Metros  | Subtotal | km    | free_shipping_from | price        |
| ------- | -------- | ----- | ------------------ | ------------ |
| 18.040  | 14.400   | 18,1  | 55.000             | 36.200       |
| 18.040  | 60.000   | 18,1  | 55.000             | 0            |
| 10.000  | 40.000   | 10,0  | 40.000             | 0            |
| 10.001  | 40.000   | 10,1  | 55.000             | 20.200       |
| 45.000  | 500.000  | 45,0  | null               | 90.000       |
| 300.050 | 1.000    | 300,1 |                    | OUT_OF_RANGE |

## Datos (migración 062)

**`shipping_channel_settings`, tabla nueva** **[P]**. Tiene una fila por canal:

- `id` UUID PK
- `channel` `VARCHAR(10)` UNIQUE, con CHECK en `('web','bot')`
- `is_active` BOOLEAN NOT NULL DEFAULT false
- `carrier_id` UUID, FK a `shipping_carriers`
- `price_per_km` `NUMERIC(12,2)`, CHECK > 0
- `max_distance_km` `NUMERIC(6,1)`, CHECK > 0
- `free_shipping_bands` JSONB NOT NULL DEFAULT `'[]'`. Es un array de `{max_km, min_amount}`,
  ordenado por `max_km` ascendente y sin repetir. Cada `max_km` tiene que ser `<= max_distance_km`
  y cada `min_amount > 0`. El orden lo valida Zod; el tipo array, un CHECK.
- `estimated_days_min` y `estimated_days_max` SMALLINT NULL. El checkout los muestra, igual que
  hoy con las tarifas.
- `created_at`, `updated_at`, `updated_by`
- CHECK: si está activa, `carrier_id`, `price_per_km` y `max_distance_km` no son NULL.

**Seed de la migración [P]:**

- Crea el carrier "Flete Valplas" (`code = 'flete_valplas'`, `is_external = false`) si no existe.
- Crea las filas `web` y `bot` con ese carrier, $2.000/km, máximo 300 km, tramos 10 km/$40.000,
  20 km/$55.000 y 30 km/$80.000, y 1 a 3 días. Son los valores que definió el negocio el
  2026-12-09 para el bot.
- `bot` queda **activa**. `web` queda **inactiva** hasta que alguien la configure y la active en el
  tab Web. **[U]** Mientras tanto el checkout web responde `SHIPPING_NOT_CONFIGURED`. La fila web
  viene con los mismos valores cargados, solo como punto de partida. **[P]**

**`store_settings`, fila única `id = 1`:**

- `depot_address` TEXT: lo que escribe el admin. El seed es
  `'José Luis Cabezas 124, General Rodríguez, Buenos Aires'`.
- `depot_place_id` TEXT: el `place_id` de Google para esa dirección. Se completa al guardar el
  depósito en el admin, o en la primera cotización si está vacío.
- `shipping_policy` TEXT: texto libre para el bot. **[B]** Pedido 9.6, opcional.

**`user_addresses`** (`place_id` ya existe):

- `geocode_status` `VARCHAR(12)` NOT NULL DEFAULT `'pending'`, con CHECK en
  `('pending','located','not_found')`
- `geocoded_at` TIMESTAMPTZ
- `route_distance_m` INTEGER, `route_origin_place_id` TEXT y `route_computed_at` TIMESTAMPTZ.
  Son la caché de la distancia desde el depósito.
- `latitude` y `longitude` no se tocan y siguen sin usarse. No se guardan coordenadas de Google.

**`orders`** (todas NULL en pedidos viejos, en los del admin y en Andreani):

- `shipping_distance_km` `NUMERIC(6,1)`
- `shipping_price_per_km` `NUMERIC(12,2)`
- `shipping_free_from` `NUMERIC(12,2)`

## Geocodificación y distancia

**Cliente de Google:** `infrastructure/external/google-maps/`. Usa `fetch` nativo, sin librería.
**[P]** Expone dos funciones:

- `geocodeAddress(parts)`. Devuelve `{ status: 'located', placeId }`, `{ status: 'not_found' }` o
  lanza un error de servicio.
  - Consulta: `calle altura, ciudad, provincia, CP, Argentina` con `components=country:AR`,
    `region=ar` y `language=es`.
  - `located` solo si el primer resultado tiene `geometry.location_type` `ROOFTOP` o
    `RANGE_INTERPOLATED`. **[P]**
  - `GEOMETRIC_CENTER`, `APPROXIMATE` y `ZERO_RESULTS` son `not_found`.
- `drivingDistanceMeters(originPlaceId, destinationPlaceId)`. Llama a `POST
https://routes.googleapis.com/directions/v2:computeRoutes` con:
  - `origin` y `destination` como `{placeId}`, `travelMode: DRIVE` y
    `routingPreference: TRAFFIC_UNAWARE`;
  - `X-Goog-FieldMask: routes.distanceMeters`.
  - Devuelve los metros, o `null` si `routes` viene vacío.
- Timeout de 5 s por llamada.
- `REQUEST_DENIED`, `OVER_QUERY_LIMIT`, errores 5xx, timeout o una clave ausente son errores de
  servicio y se ven como `SHIPPING_UNAVAILABLE`. Nunca se convierten en `not_found`.

**Al guardar una dirección** (web, admin o bot: todas pasan por `address.domain`):

- Al crear una dirección, o al cambiar calle, altura, ciudad, provincia o CP:
  - se borran `place_id` y la caché de distancia y `geocode_status` vuelve a `'pending'`;
  - después se llama a `geocodeAddress` en el mismo request.
- Si Google falla, la dirección igual se guarda con `'pending'`. Se reintenta al cotizar.
- `place_id`, `latitude` y `longitude` que mande el cliente se ignoran en todos los validators.
- La dirección se guarda aunque no se ubique, como hoy cuando un CP no tiene cobertura. El aviso
  lo da el front.

**Al cotizar una dirección** (`resolveAddressDistance(address, depotPlaceId)`):

1. Si el depósito no tiene `place_id`, se geocodifica y se guarda. Si no se ubica, el error es
   `SHIPPING_NOT_CONFIGURED`.
2. Si la dirección está en `'not_found'`, el error es `ADDRESS_NOT_FOUND` y no se llama a Google.
   Ese estado solo cambia al editar la dirección.
3. Si está en `'pending'`, se geocodifica y se guarda el resultado.
4. La caché sirve si `route_computed_at > now() - 30 días` y `route_origin_place_id` es el depósito
   actual. Si sirve, se usa `route_distance_m`.
5. Si no sirve, se calcula la ruta y se guarda. Si `routes` viene vacío:
   - se geocodifica una vez más, porque el `place_id` puede haber quedado viejo, y se reintenta;
   - si sigue vacío, la dirección pasa a `'not_found'` y el error es `ADDRESS_NOT_FOUND`.

Cambiar el depósito invalida todas las cachés sin tocar las filas, porque cambia el
`route_origin_place_id` esperado.

**Pedidos [U, ya aceptado]:** el pedido guarda los km cobrados como parte del registro de lo que se
cobró. Es un dato de Google guardado más de 30 días. Ver Riesgos.

## Cotizar y crear pedidos

`quoteShipping({ channel, address, subtotal })` en `modules/shipping/` (nombre definitivo a cargo
del constructor). No lanza errores por motivos de negocio. Devuelve:

```ts
{
  option: {
    carrier_id, carrier_name,
    pricing_mode: 'per_km',
    price_per_km, distance_km, free_shipping_from, price,
    estimated_days_min, estimated_days_max
  } | null,
  error: { code, message } | null
}
```

Los `code` posibles son:

| code                      | Cuándo                                                    | Mensaje para el cliente (voseo)                                      |
| ------------------------- | --------------------------------------------------------- | -------------------------------------------------------------------- |
| `SHIPPING_NOT_CONFIGURED` | El canal está inactivo, o el depósito falta o no se ubica | "Por el momento no hacemos envíos a domicilio."                      |
| `ADDRESS_NOT_FOUND`       | Google no ubica la dirección con precisión                | "No pudimos ubicar tu dirección. Revisá calle, altura y localidad."  |
| `OUT_OF_RANGE`            | `km > max_distance_km`                                    | "Tu dirección está a {km} km del depósito. Enviamos hasta {max} km." |
| `SHIPPING_UNAVAILABLE`    | Google falla o no hay clave                               | "No pudimos calcular el envío. Probá de nuevo en unos minutos."      |

**Web checkout:**

- `GET /api/shipping/quote?address_id=&cart_total=` exige sesión y que la dirección sea del
  usuario.
- Responde `{ options: [option] | [], error }` con el canal `web`.
- Reemplaza a `?postcode=`. No queda otra cotización pública por CP.

**Bot (`/api/bot/quote`):**

- Con `shipping_address_id`, `shipping` es `{ postcode, options, error }` con el canal `bot`. Cada
  opción va en camelCase, más `total = subtotal + price`, como pide el pedido 9.4.
- `error` sigue siendo `{ code, message }` como hoy, no un string. **[P]**
- Con solo `postcode` (sin dirección), `options` viene vacío y el error es `ADDRESS_REQUIRED`:
  "El envío se calcula con la dirección de entrega." **[P]** Con un CP no se puede calcular una
  distancia sin aproximar. Para ese caso, el bot usa `shippingPolicy`.

**`createOrder`, web y bot:**

- Reemplaza `getCarrierShippingCost(postcode…)` por `quoteShipping` con el canal del pedido.
- Si hay `error`, el pedido no se crea y se lanza un `AppError` 400 con ese código.
- Si `shipping_carrier_id` no es el carrier del canal, el error es `INVALID_CARRIER`.
- Guarda `shipping_cost = option.price` y los tres campos nuevos.

**Editar un pedido en el admin** (`shipping_cost_mode`) **[P]:**

- `keep` sigue igual: no toca el costo, el carrier ni los campos de distancia.
- `recalculate` sigue exigiendo que cambie la dirección.
  - Ya no exige un carrier de tarifas: usa `quoteShipping` con el canal del pedido. Si el pedido es
    del admin o no tiene canal, usa `web`.
  - `S` es el subtotal de los ítems editados, como hoy (`calculateAdminOrderSubtotal`).
  - Sobrescribe `shipping_cost`, los tres campos de distancia y `shipping_carrier_id`, con el carrier
    del canal. El precio es el de ese carrier.
  - Si hay `error` (`OUT_OF_RANGE`, `ADDRESS_NOT_FOUND`, etc.), la edición falla con ese código y no
    guarda nada. El admin puede reintentar con `keep`.
  - En un pedido con carrier externo (Andreani), `recalculate` sigue bloqueado como hoy.
  - La nota del historial dice el costo anterior, el nuevo y los km.

**`createAdminOrder`:** no cambia. Sigue sin validar el envío, el admin carga el `shipping_cost` a
mano y los tres campos nuevos quedan NULL. Verificado en `order.domain.ts`.

**Direcciones en listados:**

- `is_deliverable` se calcula solo con datos guardados, sin llamar a Google:
  - es `false` si `geocode_status = 'not_found'`;
  - es `false` si la distancia en caché es válida y supera el máximo del canal;
  - en cualquier otro caso es `true`.
- El canal es `web` en `/api/addresses` y en el admin, y `bot` en `/api/bot`. **[P]**
- Se agrega `distance_km` (nullable) a la respuesta.
- Las funciones de cobertura por CP (`withDeliverability`, `zoneCoversPostcode`) se eliminan.

**`GET /store/info`:** agrega `shippingPolicy`.

## Admin `/admin/envios`

Reemplaza los tabs de zonas y tarifas. Los transportistas quedan igual.

```
Envíos
┌ Depósito ─────────────────────────────────────────────┐
│ Dirección [José Luis Cabezas 124, General Rodríguez ]  │
│ ✓ Ubicado en el mapa                     [Guardar]     │
└────────────────────────────────────────────────────────┘
[ Web ] [ Bot ]
┌ Flete por km (Web) ───────────────────── Activo [on] ┐
│ Transportista [Flete Valplas ▾]                       │
│ Precio por km [$ 2.000]   Distancia máxima [300] km   │
│ Días estimados [1] a [3]                              │
│ Envío gratis                                          │
│   Hasta [10] km  comprando desde [$ 40.000]   [🗑]    │
│   Hasta [20] km  comprando desde [$ 55.000]   [🗑]    │
│   Hasta [30] km  comprando desde [$ 80.000]   [🗑]    │
│   [+ Agregar tramo]   Más lejos: siempre se cobra     │
│                                        [Guardar]      │
│ Probar: Dirección [............] Subtotal [$....]     │
│         → 18,1 km · $36.200 (gratis desde $55.000)    │
└───────────────────────────────────────────────────────┘
Transportistas (como hoy)
```

- Rutas nuevas (owner y admin):
  - `GET /api/shipping/settings`;
  - `PUT /api/shipping/settings/depot`: geocodifica y responde 400 si no se ubica;
  - `PUT /api/shipping/settings/channels/:channel`;
  - `POST /api/shipping/settings/simulate`: recibe `{ channel, address_text, subtotal }`. Usa la
    misma regla y no guarda nada en direcciones de clientes. **[P]** Sirve para comprobar la clave
    de Google y los valores al desplegar.
- Se eliminan las rutas `/zones*` y `/rates*` y sus formularios.
- El detalle de un pedido en el admin muestra "18,1 km × $2.000/km · gratis desde $55.000" si el
  pedido tiene esos datos.
- El formulario de información del negocio agrega "Política de envío" (`shipping_policy`).
- Todos los botones que llaman a la API muestran el estado de carga, con `Loader2`.

## Checkout web

```
Método de envío
(•) Flete Valplas · 18,1 km · llega en 1-3 días      $36.200
    Envío gratis comprando desde $55.000: te faltan $40.600
```

- El paso de envío cotiza con `address_id`, no con el CP.
- Cada `error.code` muestra su mensaje y un botón "Editar dirección" que vuelve al paso de
  dirección. **[P]** Si `store_settings.contact_phone` está cargado, agrega "¿Necesitás ayuda?
  Escribinos al {teléfono}", con un link a WhatsApp. Es el camino para quien no puede comprar con
  envío: el admin le arma el pedido.
- En el paso de dirección y en "Mis direcciones", los avisos por CP pasan a ser por ubicación:
  - `not_found`: "No pudimos ubicar esta dirección";
  - fuera de alcance: "Está a {km} km, fuera de nuestra zona de reparto".

## Pruebas

- **Regla de precio:** una función pura con la tabla de ejemplos tal cual. Además:
  - un tramo con `min_amount` igual al subtotal da envío gratis;
  - sin tramos, siempre se cobra.
- **Cliente de Google:** con `fetch` mockeado. Cubre el mapeo de `location_type` y `status`,
  `routes` vacío, timeout y clave ausente.
- **Dominio** (`resolveAddressDistance`, `quoteShipping`, `createOrder` web y bot, `/api/bot/quote`):
  - el cliente de Google va mockeado con `vi.mock`;
  - cubre la caché válida, vencida y con otro depósito; el reintento con `place_id` viejo;
    `ADDRESS_REQUIRED` y `INVALID_CARRIER`;
  - la misma dirección y el mismo subtotal dan el mismo precio en `/quote` y en `/orders`.
- **Validators:** `place_id`, `latitude` y `longitude` del cliente se ignoran.
- **Aislamiento:** los tests no escriben las filas reales `web` y `bot` de
  `shipping_channel_settings` ni el depósito de `store_settings`. La base es compartida con
  staging. Cómo se aísla (mockear el repositorio de configuración, restaurar al terminar, etc.)
  queda a cargo del constructor.
- **Helpers:** los de pedidos que hoy crean zonas y tarifas `vitest-*` pasan al flujo nuevo.
- **Fuera de la suite:** un script de humo contra Google real, que no corre si no hay clave.

## Puesta en marcha

1. **Google Cloud** (lo hace el usuario):
   - crear el proyecto con facturación;
   - habilitar Geocoding API y Routes API;
   - crear una clave restringida a esas dos APIs;
   - poner un tope diario de cuota en cada una, por ejemplo 1.000 por día, y una alerta de
     presupuesto;
   - cargar la clave en Railway (staging y prod) y en el `.env` local.
2. Correr la migración 062 en dev/staging. En prod, antes del deploy; la corre el usuario.
3. Después del deploy, en `/admin/envios`:
   - guardar el depósito para que se geocodifique y confirmar que figura "Ubicado". Si nadie lo
     guarda, la primera cotización lo geocodifica sola;
   - revisar los valores de cada tab;
   - probar una dirección conocida;
   - cargar los valores de la web y activar el tab Web. Hasta entonces, la web no ofrece envío.
     **[U]**
4. Avisar al equipo del bot:
   - los campos nuevos de la opción de envío;
   - `ADDRESS_REQUIRED` para `/quote` con solo CP;
   - `shippingPolicy` en `/store/info`;
   - las opciones de envío ya no dependen de zonas.
5. `db:copy-prod-to-dev` no copia la configuración de envíos. Dev conserva la suya.
6. **Sin backfill de direcciones [P].** Las direcciones existentes quedan en `'pending'` y se ubican
   en su primera cotización: hasta dos llamadas a Google, típicamente menos de 1 s en total. Un
   backfill ubicaría direcciones que nunca van a comprar y gastaría cuota.

## Riesgos

- **Una dirección mal ubicada cobra mal.** Se mitiga aceptando solo `ROOFTOP` o
  `RANGE_INTERPOLATED`. El costo: algunas direcciones reales sin altura, en barrios cerrados o
  rurales, quedan en "no ubicada" y se derivan a una persona.
- **Google elige la ruta más rápida**, que puede no ser la más corta. Se cobra la que devuelve
  Google.
- **Costo por abuso:** cada alta de dirección hace una consulta. Lo limitan el rate limiter actual y
  los topes de cuota del punto 1.
- **Términos de Google:** los km guardados en el pedido son un dato de Google retenido más de 30
  días. Se acepta como registro de facturación. Si hiciera falta, se puede guardar solo el precio
  y el precio por km.
- **Despliegue:**
  - Desde el deploy hasta que se active el tab Web, la web no vende con envío. Así lo decidió el
    usuario. **[U]**
  - Si falta la clave de Google, el bot responde `SHIPPING_UNAVAILABLE` hasta que se cargue. La
    clave tiene que estar antes del deploy.

## Queda a cargo del constructor

- La estructura de archivos dentro de `modules/shipping/`, los nombres internos y cómo se divide el
  dominio.
- La API Geocoding clásica (`/maps/api/geocode/json`) o la nueva, siempre que devuelva `place_id`
  y la precisión.
- Los reintentos ante 5xx de Google (como máximo uno, para no frenar el checkout).
- El código y el status HTTP exactos del error que lanza `createOrder`, siempre que el cliente
  pueda distinguir `ADDRESS_NOT_FOUND` (no se ubica) del 404 de una dirección inexistente.
- Cómo se aíslan los tests de la configuración real.
- La documentación Swagger de las rutas nuevas y modificadas.
