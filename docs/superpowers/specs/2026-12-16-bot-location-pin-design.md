# Punto de ubicación por WhatsApp cuando Google no ubica la dirección (bot)

Fecha: 2026-12-16 · Rama: `feature/distance-shipping` · Amplía
[2026-12-15-distance-shipping-design.md](2026-12-15-distance-shipping-design.md).
Diseño corto, aprobado por el usuario el 2026-12-16.

## Por qué

Con el envío por distancia, una dirección que Google no ubica con precisión queda en
`not_found` y el cliente no puede comprar con envío. Además, se rechazan las coincidencias
parciales de Google para que no se cotice barato un envío lejano. Para no perder esas ventas, el
bot le pide al cliente que comparta su ubicación de WhatsApp, y el envío se cotiza y se entrega en
ese punto.

## Decisiones

- **[U] Solo en el bot.** WhatsApp tiene "compartir ubicación" nativo; el bot manda latitud y
  longitud al API. La web no permite marcar un punto.
- **[U] Solo cuando Google no ubica.** El punto se acepta si la dirección está en `not_found` o ya
  tiene un punto (para corregirlo). Una dirección `located` o `pending` lo rechaza.
- **[U] El punto es el lugar de entrega.** Lo que se cotiza es lo que se entrega: el pedido guarda
  el punto y el detalle del pedido en el admin muestra "Ver en Google Maps" para el chofer. Así un
  punto al lado del depósito con una dirección lejana no paga menos: se entrega en el punto.
- **[U] Editar la ubicación borra el punto.** Si cambian calle, altura, ciudad, provincia o CP, se
  borran el punto y la caché, y la dirección vuelve a geocodificarse con Google (como hoy).
- El punto es dato del cliente, no contenido de Google: se guarda sin el límite de 30 días. La
  distancia calculada por Routes sigue con la caché de 30 días.

## Aproximaciones consideradas

1. **Endpoint para fijar el punto en una dirección existente (elegida).** Sigue el flujo pedido:
   primero Google, y el punto solo si falla.
2. Mandar latitud y longitud al crear la dirección. Saltea a Google aunque pueda ubicarla y
   reabre el riesgo de puntos arbitrarios. Descartada.
3. Que el cliente pegue un link de Google Maps en el chat. Los links cortos exigen resolver
   redirecciones y son más frágiles que la ubicación nativa de WhatsApp. Descartada.

## Diseño

**Datos (migración 064):**

- `user_addresses.geocode_status` admite `'pinned'` (reemplazar el CHECK de la 062 por uno nuevo
  con `'pending','located','not_found','pinned'`).
- CHECK nuevo en `user_addresses`: `geocode_status <> 'pinned'` o `latitude` y `longitude` no
  nulos. Se usan las columnas `latitude DECIMAL(10,8)` y `longitude DECIMAL(11,8)` que ya existen.
- `orders` suma `shipping_latitude DECIMAL(10,8)` y `shipping_longitude DECIMAL(11,8)`, nulos
  salvo en pedidos con dirección `pinned`.

**API del bot:** `PUT /api/bot/customers/:id/addresses/:addressId/location`, body
`{ latitude: number, longitude: number }`.

- La dirección tiene que ser del cliente y estar activa; si no, el mismo error que usan hoy las
  rutas de direcciones del bot.
- Latitud entre -55.2 y -21.7 y longitud entre -73.6 y -53.5 (Argentina continental e
  insular); si no, 400 `INVALID_LOCATION`: "La ubicación tiene que estar en Argentina."
- Si la dirección no está en `not_found` ni en `pinned`: 400 `LOCATION_NOT_NEEDED`: "Esta
  dirección ya está ubicada."
- Guarda latitud y longitud, `geocode_status = 'pinned'`, `place_id = NULL`,
  `geocoded_at = now()`, y borra la caché de ruta. Devuelve la dirección con `toBotAddress`.
- `toBotAddress` suma `geocode_status`, para que el bot sepa cuándo pedir la ubicación.

**Cotización:** `resolveAddressDistance` trata `'pinned'` como ubicada, con destino en
coordenadas: Routes con `location.latLng` en vez de `placeId`. La caché vale igual (30 días, mismo
depósito). La escritura de la caché es condicional a que el punto no haya cambiado (mismas
latitud y longitud y estado `pinned`), como hoy con `place_id`. Si Routes no encuentra ruta hasta
el punto, el error es `ADDRESS_NOT_FOUND` y la dirección no cambia de estado (el cliente puede
mandar otro punto).

**Pedidos:** `createOrder` y el recálculo del admin copian latitud y longitud de la dirección al
pedido cuando está `pinned`. El snapshot sale de la misma fila con la que se cotizó.

**Web (mínimo):**

- El tipo `Address.geocodeStatus` suma `'pinned'`; no muestra aviso de ubicación.
- El detalle del pedido en el admin muestra "Ver en Google Maps"
  (`https://www.google.com/maps?q=<lat>,<lng>`) si el pedido tiene punto.
- En el admin de direcciones del usuario, una dirección `pinned` dice "Ubicada con punto de
  WhatsApp".

**Documentación:** `docs/BOT_API.md`: cuándo pedir la ubicación (`geocodeStatus: 'not_found'`,
o `ADDRESS_NOT_FOUND` en `/quote` o `ADDRESS_NOT_LOCATED` en `/orders`), el endpoint nuevo y sus
errores, y que el pedido se entrega en el punto.

## Fuera de alcance

- Marcar el punto desde la web o desde el admin.
- Aceptar un punto para direcciones que Google sí ubicó.
- Validar que el punto esté cerca de la localidad escrita (Google no la pudo ubicar).

## Pruebas

- Endpoint: fija el punto en una dirección `not_found` y la deja `pinned`; rechaza `located`
  (`LOCATION_NOT_NEEDED`), puntos fuera de Argentina (`INVALID_LOCATION`) y direcciones de otro
  cliente.
- Cotización `pinned`: usa coordenadas en Routes (el fake registra el destino), usa y escribe la
  caché, y no escribe la caché si el punto cambió durante la cotización.
- Pedido: guarda latitud y longitud del punto; una dirección `located` deja ambos en NULL.
- Editar la calle de una dirección `pinned` borra el punto y la vuelve a `pending`/geocodificación.
