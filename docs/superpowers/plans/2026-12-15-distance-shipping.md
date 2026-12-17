# Envío por distancia (web y bot) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** El envío se cobra por km de ruta real desde un depósito, con tramos de envío gratis, configurado por canal (web y bot), reemplazando zonas y tarifas por CP.

**Architecture:** Migración 062 crea `shipping_channel_settings` (una fila por canal), suma depósito y `shipping_policy` a `store_settings`, caché de geocodificación/distancia a `user_addresses` y tres columnas de distancia a `orders`. Un cliente de Google (Geocoding + Routes, `fetch` nativo) ubica direcciones al guardarlas y calcula la ruta al cotizar, con caché de 30 días por dirección. Una función pura aplica la regla de precio; `quoteShipping` la usa en el checkout web, `/api/bot/quote`, `createOrder` y la edición de pedidos del admin. En los tests, Google y el repositorio de configuración se reemplazan globalmente por fakes en memoria (`setup.ts`).

**Tech Stack:** Express 5 + TS, `pg` contra Supabase, Zod 4, Vitest (contra la dev DB, compartida con staging), Next.js 16 + shadcn/ui (Tabs, Switch, Select), Google Geocoding API + Routes API.

**Spec:** `docs/superpowers/specs/2026-12-15-distance-shipping-design.md` (leerlo antes de cada task; manda sobre este plan).

## Global Constraints

- Rama `feature/distance-shipping` (ya existe, desde `develop`, con el commit del diseño). Nunca commitear en `develop`/`main`: verificar la rama antes de cada commit. Un PR contra `develop` al final.
- Migración nueva **`062_distance_shipping.sql`**, con rollback SQL comentado. Nunca editar una existente. Se aplica en dev con `cd apps/api && bun db:migrate`. **Nunca** contra prod.
- Regla de precio, exacta: `tenths = ceil(meters / 100)`; `distance_km = tenths / 10`; `OUT_OF_RANGE` si `distance_km > max_distance_km`; tramo = primer tramo por `max_km` ascendente con `distance_km <= max_km`; `free_shipping_from = tramo?.min_amount ?? null`; `price = (free_shipping_from != null && subtotal >= free_shipping_from) ? 0 : Math.round(tenths * price_per_km / 10)`.
- Canal de envío = `priceChannelForSalesChannel(sales_channel)` de `modules/price-lists/price-channel.ts`: `whatsapp` → `bot`; `web`, `admin`, `legacy` → `web`. Tipo `ShippingChannel = PriceChannel`.
- Códigos y mensajes de cotización (voseo, exactos):
  - `SHIPPING_NOT_CONFIGURED`: "Por el momento no hacemos envíos a domicilio."
  - `ADDRESS_NOT_FOUND`: "No pudimos ubicar tu dirección. Revisá calle, altura y localidad."
  - `OUT_OF_RANGE`: "Tu dirección está a {km} km del depósito. Enviamos hasta {max} km." (`{km}` y `{max}` con `formatKm`: coma decimal es-AR, hasta un decimal: `18,1`, `300`).
  - `SHIPPING_UNAVAILABLE`: "No pudimos calcular el envío. Probá de nuevo en unos minutos."
  - `ADDRESS_REQUIRED` (solo bot, `/quote` sin dirección): "El envío se calcula con la dirección de entrega."
- `createOrder` y la edición del admin lanzan `AppError(code, message, 400)` con esos códigos, salvo `ADDRESS_NOT_FOUND`, que se lanza como **`ADDRESS_NOT_LOCATED`** (el código `ADDRESS_NOT_FOUND` ya es el 404 de "dirección inexistente").
- Google:
  - Geocoding: `GET https://maps.googleapis.com/maps/api/geocode/json` con `address`, `components=country:AR`, `region=ar`, `language=es`, `key`. `located` solo si `results[0].geometry.location_type` es `ROOFTOP` o `RANGE_INTERPOLATED`; `GEOMETRIC_CENTER`, `APPROXIMATE` y `ZERO_RESULTS` son `not_found`.
  - Routes: `POST https://routes.googleapis.com/directions/v2:computeRoutes`, body `{ origin: {placeId}, destination: {placeId}, travelMode: 'DRIVE', routingPreference: 'TRAFFIC_UNAWARE', computeAlternativeRoutes: false }`, headers `X-Goog-Api-Key`, `X-Goog-FieldMask: routes.distanceMeters`.
  - Timeout 5 s por llamada (`AbortSignal.timeout(5000)`), sin reintentos.
  - Clave ausente, `REQUEST_DENIED`, `OVER_QUERY_LIMIT`, `OVER_DAILY_LIMIT`, `UNKNOWN_ERROR`, HTTP no-2xx o timeout → `GoogleMapsUnavailableError`. Nunca `not_found`.
  - Provincia `CABA` se envía como `Ciudad Autónoma de Buenos Aires`.
- Caché de distancia válida si `route_computed_at > now() - 30 días` y `route_origin_place_id` = `place_id` del depósito actual. No se guardan coordenadas. `place_id`, `latitude` y `longitude` que mande el cliente se descartan (los schemas Zod no los aceptan).
- Tests: **nunca** llaman a Google real ni escriben las filas reales `web`/`bot` de `shipping_channel_settings` ni las columnas de depósito de `store_settings` (la DB es compartida con staging). Los fakes globales de `setup.ts` cubren todo; los tests del SQL real corren dentro de `transaction()` y terminan con `ROLLBACK`.
- Sin N+1 y sin llamadas a Google en listados: los listados de direcciones usan solo datos guardados.
- Respuestas en camelCase automático (middleware); bodies y query params de requests en snake_case.
- UI en español con voseo, mobile-first, `formatPrice` para montos. Botones async: `loading` local, `Loader2`, `disabled`, reset en `finally`.
- Antes de escribir código web, leer la guía relevante en `apps/web/node_modules/next/dist/docs/` (AGENTS.md). Context7 antes de usar una API de librería nueva.
- Commits convencionales terminados en `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. `git diff --staged` antes de cada commit: nunca la clave de Google ni `.env`.
- Tests del API: `cd apps/api && bunx vitest run <ruta>`. Typecheck: `bun --filter '*' typecheck` (raíz). Lint: `bun lint` (raíz).

## Review Focus

1. **La dirección cambia entre la cotización y el pedido:** `updateAddress` borra `place_id` y la caché; `createOrder` cobra con la ubicación nueva, no con la caché vieja. Test en Task 6.
2. **Google cae al guardar una dirección:** se guarda igual en `pending` y la primera cotización la ubica. Test en Task 4.
3. **Cambia el depósito:** las cachés con otro `route_origin_place_id` se recalculan aunque tengan menos de 30 días. Test en Task 5.
4. **Tramos mal cargados:** desordenados, repetidos, con `max_km` mayor que la distancia máxima, o canal activo sin carrier/precio. El validator los rechaza con 400. Tests en Task 8.
5. **Cliente que cotiza una dirección ajena o manda un `cart_total` inflado:** la cotización web responde 404 para direcciones ajenas, y `createOrder` cobra con su propio subtotal aunque la cotización haya dado envío gratis. Tests en Task 7 y Task 6.

---

### Task 1: Migración 062

**Files:**

- Create: `apps/api/src/infrastructure/database/migrations/062_distance_shipping.sql`
- Test: `apps/api/src/tests/shipping/distance-schema.test.ts`

**Interfaces:**

- Produces: tabla `shipping_channel_settings` (columnas del spec, sección "Datos"); `store_settings.depot_address`, `depot_place_id`, `shipping_policy`; `user_addresses.geocode_status`, `geocoded_at`, `route_distance_m`, `route_origin_place_id`, `route_computed_at`; `orders.shipping_distance_km`, `shipping_price_per_km`, `shipping_free_from`; carrier `code = 'flete_valplas'`.

- [ ] **Step 1: Write the failing test** `distance-schema.test.ts`, solo lecturas o escrituras dentro de `transaction()` con `ROLLBACK`:
  - `it('seeds bot active and web inactive with the business values')`: fila `bot` con `is_active = true`; fila `web` con `is_active = false`; ambas con `price_per_km = 2000`, `max_distance_km = 300`, `free_shipping_bands = [{max_km:10,min_amount:40000},{max_km:20,min_amount:55000},{max_km:30,min_amount:80000}]`, `estimated_days_min = 1`, `estimated_days_max = 3`, y `carrier_id` = el id del carrier `flete_valplas` (`name = 'Flete Valplas'`, `is_external = false`).
  - `it('seeds the depot address')`: `store_settings.depot_address = 'José Luis Cabezas 124, General Rodríguez, Buenos Aires'`.
  - `it('rejects an unknown channel')`: INSERT con `channel = 'tienda'` falla (dentro de transacción + rollback).
  - `it('rejects an active row without price')`: UPDATE de la fila `bot` a `price_per_km = NULL` falla por el CHECK (dentro de transacción + rollback).
  - `it('defaults new addresses to pending')`: columna `user_addresses.geocode_status` con default `'pending'` (consultar `information_schema.columns`).
- [ ] **Step 2:** `cd apps/api && bunx vitest run src/tests/shipping/distance-schema.test.ts` → FAIL (la tabla no existe).
- [ ] **Step 3:** Escribir la migración. Seed idempotente: el carrier con `INSERT ... SELECT ... WHERE NOT EXISTS (code = 'flete_valplas' AND deleted_at IS NULL)`; las filas de canal con `ON CONFLICT (channel) DO NOTHING`. CHECKs: `channel IN ('web','bot')`; `price_per_km > 0`; `max_distance_km > 0`; `jsonb_typeof(free_shipping_bands) = 'array'`; `NOT is_active OR (carrier_id IS NOT NULL AND price_per_km IS NOT NULL AND max_distance_km IS NOT NULL)`; `geocode_status IN ('pending','located','not_found')`. Trigger `updated_at` igual que las tablas existentes (ver `013_create_shipping_carriers_rates.sql`). Rollback comentado al final.
- [ ] **Step 4:** `cd apps/api && bun db:migrate` (dev) y repetir el test → PASS.
- [ ] **Step 5: Commit** `feat(shipping): add migration 062 for distance-based shipping`.

### Task 2: Regla de precio pura

**Files:**

- Create: `apps/api/src/modules/shipping/distance-pricing.ts`
- Test: `apps/api/src/tests/shipping/distance-pricing.test.ts`

**Interfaces:**

- Produces:

  ```ts
  export interface FreeShippingBand {
    max_km: number;
    min_amount: number;
  }
  export interface DistancePricingSettings {
    price_per_km: number;
    max_distance_km: number;
    free_shipping_bands: FreeShippingBand[];
  }
  export type DistancePriceResult =
    | { ok: true; distance_km: number; free_shipping_from: number | null; price: number }
    | { ok: false; code: 'OUT_OF_RANGE'; distance_km: number };
  export function chargedKm(meters: number): number;
  export function priceByDistance(
    settings: DistancePricingSettings,
    meters: number,
    subtotal: number
  ): DistancePriceResult;
  export function formatKm(km: number): string; // es-AR, hasta un decimal: 18.1 → "18,1"; 300 → "300"
  ```

- [ ] **Step 1: Write the failing test**: `it.each` con la tabla del spec (precio $2.000/km; tramos 10/40.000, 20/55.000, 30/80.000; máximo 300):
      | meters | subtotal | esperado |
      |---|---|---|
      | 18040 | 14400 | `{ok:true, distance_km:18.1, free_shipping_from:55000, price:36200}` |
      | 18040 | 60000 | `{ok:true, distance_km:18.1, free_shipping_from:55000, price:0}` |
      | 10000 | 40000 | `{ok:true, distance_km:10, free_shipping_from:40000, price:0}` |
      | 10001 | 40000 | `{ok:true, distance_km:10.1, free_shipping_from:55000, price:20200}` |
      | 45000 | 500000 | `{ok:true, distance_km:45, free_shipping_from:null, price:90000}` |
      | 300050 | 1000 | `{ok:false, code:'OUT_OF_RANGE', distance_km:300.1}` |
      | 300000 | 1000 | `{ok:true, distance_km:300, free_shipping_from:null, price:600000}` |

  Además: `it('charges always when there are no bands')` (bands `[]`, 5000 m, subtotal 1.000.000 → `price: 10000`); `it('picks the first matching band even if bands arrive unsorted')` (bands `[{30,80000},{10,40000}]`, 5000 m → `free_shipping_from: 40000`); `it('formats km with comma')` (`formatKm(18.1) === '18,1'`, `formatKm(300) === '300'`).

- [ ] **Step 2:** `bunx vitest run src/tests/shipping/distance-pricing.test.ts` → FAIL (módulo no existe).
- [ ] **Step 3:** Implementar según la regla de Global Constraints. Ordena una copia de los tramos por `max_km` antes de buscar.
- [ ] **Step 4:** Mismo comando → PASS.
- [ ] **Step 5: Commit** `feat(shipping): add per-km pricing rule with free-shipping bands`.

### Task 3: Cliente de Google Maps y fake global

**Files:**

- Create: `apps/api/src/infrastructure/external/google-maps/{types.ts,errors.ts,client.ts,index.ts}`
- Create: `apps/api/src/tests/fakes/google-maps.fake.ts`
- Modify: `apps/api/src/env.ts` (sumar `GOOGLE_MAPS_API_KEY: getEnv('GOOGLE_MAPS_API_KEY', '')`), `apps/api/src/tests/setup.ts`
- Test: `apps/api/src/tests/shipping/google-maps-client.test.ts`

**Interfaces:**

- Produces (`index.ts` re-exporta todo):
  ```ts
  export interface GeocodeAddressParts {
    street: string; street_number: string; city: string; province: string; postcode: string;
  }
  export type GeocodeResult = { status: 'located'; placeId: string } | { status: 'not_found' };
  export class GoogleMapsUnavailableError extends Error {
    constructor(readonly reason: 'missing_key' | 'denied' | 'quota' | 'timeout' | 'http' | 'unknown', message?: string);
  }
  export function geocodeAddress(parts: GeocodeAddressParts): Promise<GeocodeResult>;
  export function geocodeText(text: string): Promise<GeocodeResult>; // depósito y simulador
  export function drivingDistanceMeters(originPlaceId: string, destinationPlaceId: string): Promise<number | null>;
  ```
- Produces (fake, mismo shape + control):

  ```ts
  export const googleMapsFake: {
    reset(): void; // vuelve a los defaults y limpia contadores
    setGeocode(result: GeocodeResult | 'unavailable'): void; // default: located, placeId `fake:${street} ${street_number}` o `fake:${text}`
    setDistance(meters: number | null | 'unavailable'): void; // default: 1000
    calls: { geocode: number; route: number };
  };
  ```

- [ ] **Step 1: Write the failing test** `google-maps-client.test.ts`, importando `.../google-maps/client.js` directo (no `index.js`, que está mockeado globalmente), con `vi.stubGlobal('fetch', ...)` y `env` mockeado con clave `'test-key'`:
  - `geocodeAddress` arma la consulta `"Av San Martín 500, General Rodríguez, Buenos Aires, 1748, Argentina"` con `components=country:AR`, `region=ar`, `language=es` (assert sobre la URL recibida por `fetch`).
  - `CABA` viaja como `Ciudad Autónoma de Buenos Aires`.
  - `ROOFTOP` y `RANGE_INTERPOLATED` → `{status:'located', placeId}`; `GEOMETRIC_CENTER`, `APPROXIMATE`, `ZERO_RESULTS` → `{status:'not_found'}`.
  - `REQUEST_DENIED` → `GoogleMapsUnavailableError` reason `'denied'`; `OVER_QUERY_LIMIT` → `'quota'`; HTTP 500 → `'http'`; `AbortError`/timeout → `'timeout'`; clave vacía → `'missing_key'` sin llamar a `fetch`.
  - `drivingDistanceMeters`: body y headers exactos de Global Constraints; `{routes:[{distanceMeters:18040}]}` → `18040`; `{}` o `{routes:[]}` → `null`; HTTP 403 → `GoogleMapsUnavailableError`.
- [ ] **Step 2:** `bunx vitest run src/tests/shipping/google-maps-client.test.ts` → FAIL.
- [ ] **Step 3:** Implementar el cliente (`fetch` nativo, `AbortSignal.timeout(5000)`, sin librería). Loguear con `logger` de `infrastructure/logger` los errores de servicio, nunca la clave. Escribir el fake y registrarlo en `setup.ts`: `vi.mock('../infrastructure/external/google-maps/index.js', () => import('./fakes/google-maps.fake.js'))` a nivel de módulo, y `googleMapsFake.reset()` dentro del `afterEach` existente.
- [ ] **Step 4:** Mismo comando → PASS. `bun --filter '*' typecheck` → exit 0.
- [ ] **Step 5: Commit** `feat(shipping): add Google Geocoding and Routes client with test fake`.

### Task 4: Configuración por canal, depósito y geocodificación de direcciones

**Files:**

- Create: `apps/api/src/modules/shipping/shipping-settings.types.ts`, `apps/api/src/modules/shipping/shipping-settings.repository.ts`, `apps/api/src/tests/fakes/shipping-settings.fake.ts`, `apps/api/src/modules/shipping/address-delivery.ts`
- Modify: `apps/api/src/modules/addresses/{address.types.ts,address.repository.ts,address.domain.ts,address.validators.ts}`, `apps/api/src/modules/users/user.domain.ts:76`, `apps/api/src/modules/bot/bot.domain.ts` (`getCustomerAddresses`, `addCustomerAddress`), `apps/api/src/modules/bot/bot.mappers.ts` (`toBotAddress` suma `distance_km`), `apps/api/src/tests/setup.ts`
- Test: `apps/api/src/tests/shipping/shipping-settings.repository.test.ts`, `apps/api/src/tests/addresses/address-geocoding.test.ts`

**Interfaces:**

- Consumes: `geocodeAddress`, `GoogleMapsUnavailableError` (Task 3); `FreeShippingBand` (Task 2).
- Produces:
  ```ts
  // shipping-settings.types.ts
  export type ShippingChannel = PriceChannel;
  export interface ChannelShippingSettings {
    channel: ShippingChannel;
    is_active: boolean;
    carrier_id: string | null;
    carrier_name: string | null;
    price_per_km: number | null;
    max_distance_km: number | null;
    free_shipping_bands: FreeShippingBand[];
    estimated_days_min: number | null;
    estimated_days_max: number | null;
    updated_at: Date;
  }
  export type ChannelShippingSettingsInput = Omit<
    ChannelShippingSettings,
    'channel' | 'carrier_name' | 'updated_at'
  >;
  export interface ShippingDepot {
    address: string | null;
    place_id: string | null;
  }
  // shipping-settings.repository.ts — `db` opcional (PoolClient) para tests con ROLLBACK; sin db usa `query`
  export function findChannelSettings(
    channel: ShippingChannel,
    db?: PoolClient
  ): Promise<ChannelShippingSettings>;
  export function findAllChannelSettings(db?: PoolClient): Promise<ChannelShippingSettings[]>;
  export function updateChannelSettings(
    channel: ShippingChannel,
    input: ChannelShippingSettingsInput,
    updatedBy: string,
    db?: PoolClient
  ): Promise<ChannelShippingSettings>;
  export function findDepot(db?: PoolClient): Promise<ShippingDepot>;
  export function updateDepot(
    address: string,
    placeId: string,
    updatedBy: string,
    db?: PoolClient
  ): Promise<ShippingDepot>;
  export function saveDepotPlaceId(placeId: string, db?: PoolClient): Promise<void>;
  // fake (mismo shape + control)
  export const shippingSettingsFake: {
    reset(): void; // web y bot inactivos sin carrier; depósito { address: 'vitest depot', place_id: 'fake-depot' }
    setChannel(channel: ShippingChannel, patch: Partial<ChannelShippingSettings>): void;
    setDepot(depot: ShippingDepot): void;
  };
  // address.types.ts
  export type GeocodeStatus = 'pending' | 'located' | 'not_found';
  // UserAddress suma: geocode_status, geocoded_at, route_distance_m, route_origin_place_id, route_computed_at
  // UserAddressWithDelivery = UserAddress & { is_deliverable: boolean; distance_km: number | null }
  // address.repository.ts
  export function saveGeocodeResult(
    id: string,
    result: { status: GeocodeStatus; place_id: string | null }
  ): Promise<UserAddress>;
  export function saveRouteDistance(
    id: string,
    meters: number,
    originPlaceId: string
  ): Promise<void>;
  // address.domain.ts
  export function geocodeAndStore(address: UserAddress): Promise<UserAddress>; // no lanza por Google caído
  // address-delivery.ts
  export function annotateDelivery<T extends UserAddress>(
    addresses: T[],
    channel: ShippingChannel
  ): Promise<Array<T & { is_deliverable: boolean; distance_km: number | null }>>;
  ```
- Las funciones públicas de `address.domain` que devuelven direcciones aceptan `channel: ShippingChannel = 'web'` como último parámetro; el bot pasa `'bot'`.

- [ ] **Step 1: Write the failing tests.**
  - `shipping-settings.repository.test.ts` usa `await vi.importActual<typeof import('../../modules/shipping/shipping-settings.repository.js')>(...)` y corre todo dentro de `transaction(async (client) => { ...; throw ROLLBACK })` (capturar el sentinel): `findChannelSettings('bot')` devuelve el seed de Task 1 con `carrier_name: 'Flete Valplas'`; `updateChannelSettings('web', {...price_per_km: 2500}, adminId, client)` y luego `findChannelSettings('web', client)` ve 2500; `updateDepot('Calle 1 100, Moreno', 'pid-x', adminId, client)` y `findDepot(client)` lo devuelve. Después del rollback, la fila `web` sigue con 2000.
  - `address-geocoding.test.ts` (usa los fakes globales):
    - `createAddress` deja `geocode_status: 'located'` y `place_id: 'fake:<street> <number>'`; ignora `place_id`, `latitude`, `longitude` mandados por el cliente (vía `createAddressSchema.parse`, que los descarta).
    - Con `googleMapsFake.setGeocode('unavailable')`, `createAddress` guarda la dirección con `geocode_status: 'pending'` y no lanza.
    - Con `setGeocode({status:'not_found'})` queda `'not_found'` e `is_deliverable: false`.
    - `updateAddress` que cambia `street_number` borra la caché (`route_distance_m: null`, `route_origin_place_id: null`) y vuelve a geocodificar; `updateAddress` que cambia solo `alias` no llama a Google (`googleMapsFake.calls.geocode` sin cambios).
    - `annotateDelivery` con caché válida de 400.000 m y máximo 300 km en `web` → `is_deliverable: false`, `distance_km: 400`; con caché vencida (`route_computed_at` de hace 31 días) → `is_deliverable: true`, `distance_km: null`; dos direcciones = una sola lectura de configuración (espiar el fake).
- [ ] **Step 2:** `bunx vitest run src/tests/shipping/shipping-settings.repository.test.ts src/tests/addresses/address-geocoding.test.ts` → FAIL.
- [ ] **Step 3:** Implementar. `geocodeAndStore`: llama `geocodeAddress`; `GoogleMapsUnavailableError` → `logger.warn` y devuelve la dirección `pending` sin cambios; otro error se propaga. `createAddress`/`updateAddress` llaman `geocodeAndStore` después de guardar cuando se crea o cambia alguno de `street`, `street_number`, `city`, `province`, `postcode`; en ese mismo UPDATE el repositorio pone `place_id = NULL, geocode_status = 'pending', geocoded_at = NULL, route_distance_m = NULL, route_origin_place_id = NULL, route_computed_at = NULL`. Sacar `latitude`, `longitude`, `place_id` de los schemas y de `CreateAddressInput`/`UpdateAddressInput`/INSERT. `annotateDelivery` lee la configuración del canal una sola vez por llamada; si el canal no tiene `max_distance_km`, no compara distancia (solo `not_found` da `false`). Reemplaza a `withDeliverability` en address, user y bot domain (borrar `withDeliverability` recién en Task 7). Registrar en `setup.ts`: `vi.mock('../modules/shipping/shipping-settings.repository.js', () => import('./fakes/shipping-settings.fake.js'))` y `shippingSettingsFake.reset()` en `afterEach`.
- [ ] **Step 4:** Mismo comando → PASS. Correr también `bunx vitest run src/tests/addresses src/tests/bot src/tests/users` → PASS. Typecheck → exit 0.
- [ ] **Step 5: Commit** `feat(addresses): geocode on save and annotate delivery by channel distance`.

### Task 5: Distancia de una dirección y `quoteShipping`

**Files:**

- Create: `apps/api/src/modules/shipping/address-distance.ts`, `apps/api/src/modules/shipping/shipping-quote.ts`
- Test: `apps/api/src/tests/shipping/shipping-quote.test.ts`

**Interfaces:**

- Consumes: Tasks 2, 3, 4.
- Produces:

  ```ts
  // address-distance.ts
  export const ROUTE_CACHE_TTL_DAYS = 30;
  export function resolveDepotPlaceId(): Promise<string | null>; // geocodeText + saveDepotPlaceId si falta; null si no se ubica
  export type AddressDistanceResult =
    | { ok: true; meters: number }
    | { ok: false; code: 'ADDRESS_NOT_FOUND' };
  export function resolveAddressDistance(
    address: UserAddress,
    depotPlaceId: string
  ): Promise<AddressDistanceResult>; // GoogleMapsUnavailableError se propaga
  // shipping-quote.ts
  export interface DistanceShippingOption {
    carrier_id: string;
    carrier_name: string;
    pricing_mode: 'per_km';
    price_per_km: number;
    distance_km: number;
    free_shipping_from: number | null;
    price: number;
    estimated_days_min: number | null;
    estimated_days_max: number | null;
  }
  export type ShippingQuoteErrorCode =
    | 'SHIPPING_NOT_CONFIGURED'
    | 'ADDRESS_NOT_FOUND'
    | 'OUT_OF_RANGE'
    | 'SHIPPING_UNAVAILABLE';
  export interface ShippingQuoteResult {
    option: DistanceShippingOption | null;
    error: { code: ShippingQuoteErrorCode; message: string } | null;
  }
  export function quoteShipping(input: {
    channel: ShippingChannel;
    address: UserAddress;
    subtotal: number;
  }): Promise<ShippingQuoteResult>;
  export function quoteErrorToAppError(error: NonNullable<ShippingQuoteResult['error']>): AppError; // 400; ADDRESS_NOT_FOUND → ADDRESS_NOT_LOCATED
  ```

- [ ] **Step 1: Write the failing test** `shipping-quote.test.ts` (fakes globales; `shippingSettingsFake.setChannel('bot', {is_active:true, carrier_id: <vitest carrier>, carrier_name:'Flete Valplas', price_per_km:2000, max_distance_km:300, free_shipping_bands:[10/40000, 20/55000, 30/80000], estimated_days_min:1, estimated_days_max:3})`; direcciones reales de test con `createTestUser` + `createTestAddress`):
  - `googleMapsFake.setDistance(18040)`, subtotal 14400 → `option` = `{pricing_mode:'per_km', price_per_km:2000, distance_km:18.1, free_shipping_from:55000, price:36200, ...}`, `error: null`.
  - Misma dirección, subtotal 60000 → `price: 0`.
  - Segunda cotización de la misma dirección → `googleMapsFake.calls.route` no aumenta (caché).
  - Caché con `route_computed_at` de hace 31 días → recalcula (`calls.route` +1).
  - Caché válida pero `route_origin_place_id` distinto del depósito (`setDepot({..., place_id:'fake-depot-2'})`) → recalcula.
  - Canal inactivo → `error.code: 'SHIPPING_NOT_CONFIGURED'`, `option: null`, sin llamadas a Google.
  - Depósito sin `place_id` y `setGeocode({status:'not_found'})` → `SHIPPING_NOT_CONFIGURED`.
  - Dirección `not_found` → `ADDRESS_NOT_FOUND` sin llamar a Google.
  - `setDistance(null)` (sin ruta) → regeocodifica una vez (`calls.geocode` +1), vuelve a pedir la ruta; si sigue `null`, la dirección queda `not_found` y el error es `ADDRESS_NOT_FOUND`.
  - `setDistance(300050)` → `OUT_OF_RANGE` con mensaje `"Tu dirección está a 300,1 km del depósito. Enviamos hasta 300 km."`.
  - `setDistance('unavailable')` → `SHIPPING_UNAVAILABLE`, no lanza.
  - `quoteErrorToAppError({code:'ADDRESS_NOT_FOUND', ...})` → `AppError` con `code: 'ADDRESS_NOT_LOCATED'`, `statusCode: 400`.
- [ ] **Step 2:** `bunx vitest run src/tests/shipping/shipping-quote.test.ts` → FAIL.
- [ ] **Step 3:** Implementar según el spec ("Al cotizar una dirección"). `quoteShipping` captura `GoogleMapsUnavailableError` y devuelve `SHIPPING_UNAVAILABLE`; nunca lanza por motivos de negocio. Mensajes exactos de Global Constraints.
- [ ] **Step 4:** Mismo comando → PASS.
- [ ] **Step 5: Commit** `feat(shipping): quote shipping by route distance with 30-day cache`.

### Task 6: Pedidos (web, bot y edición del admin) y helpers de test

**Files:**

- Modify: `apps/api/src/modules/orders/order.domain.ts` (`createOrder` ~188-232, edición ~690-790), `apps/api/src/modules/orders/order.repository.ts` (`createOrder` ~478, `updateAdminOrder` ~914-1035), `apps/api/src/modules/orders/order.types.ts`, `apps/api/src/tests/helpers.ts` (`createTestShipping`), `apps/api/src/tests/setup.ts`
- Test: `apps/api/src/tests/orders/order.distance-shipping.test.ts`; actualizar `apps/api/src/tests/orders/order.admin-update.test.ts` y los demás que usen `createTestShipping`/`zoneId`

**Interfaces:**

- Consumes: `quoteShipping`, `quoteErrorToAppError` (Task 5).
- Produces:
  - `Order` suma `shipping_distance_km: number | null; shipping_price_per_km: number | null; shipping_free_from: number | null`.
  - `orderRepository.createOrder(..., snapshot, options)` recibe `distance: { distance_km; price_per_km; free_shipping_from } | null` dentro de `snapshot` (nombre de campo `shipping_distance`).
  - `UpdateAdminOrderData` suma `shipping_carrier_id?: string` y `shipping_distance?: {...} | null` (solo con `recalculate`).
  - `createTestShipping(price = 1500): Promise<{ carrierId: string; price: number }>`: crea el carrier `vitest-*` y con `shippingSettingsFake.setChannel` activa `web` y `bot` con ese carrier, `price_per_km: price`, `max_distance_km: 300`, `free_shipping_bands: []`; el fake de Google da 1000 m → costo = `price`. Deja de crear zonas y tarifas.

- [ ] **Step 1: Write the failing test** `order.distance-shipping.test.ts`:
  - Web: `createTestShipping(2000)`, `setDistance(18040)`, pedido con subtotal < 55.000 y tramos del spec cargados en `web` → `shipping_cost: 36200`, `shipping_distance_km: 18.1`, `shipping_price_per_km: 2000`, `shipping_free_from: 55000`, `total = subtotal + 36200`.
  - Bot (`channel: 'whatsapp'`): usa la configuración `bot`, no la `web` (precios por km distintos en cada fake → assert sobre el costo).
  - `shipping_carrier_id` distinto del carrier del canal → `INVALID_CARRIER`.
  - Canal inactivo → `AppError` `SHIPPING_NOT_CONFIGURED`, 400, sin pedido creado.
  - Dirección `not_found` → `ADDRESS_NOT_LOCATED`, 400.
  - Review Focus 1: cotizar (`quoteShipping`) con 18.040 m, editar `street_number` de la dirección, `setDistance(25000)`, crear el pedido → `shipping_distance_km: 25`.
  - Review Focus 5: `quoteShipping` con `subtotal: 999999` da `price: 0`, pero `createOrder` con ítems de subtotal real < tramo cobra el envío.
  - Edición del admin con `shipping_cost_mode: 'recalculate'` y dirección nueva: sobrescribe `shipping_cost`, los tres campos y `shipping_carrier_id` (carrier del canal); con error de cotización falla con ese código y no cambia nada; `keep` no toca nada; pedido con carrier externo sigue con `SHIPPING_ADDRESS_LOCKED`.
- [ ] **Step 2:** `bunx vitest run src/tests/orders/order.distance-shipping.test.ts` → FAIL.
- [ ] **Step 3:** Implementar. `createOrder`: después de `priceOrderItems`, `const channel = priceChannelForSalesChannel(options.channel ?? 'web')`; `quoteShipping({ channel, address, subtotal })`; error → `throw quoteErrorToAppError(error)`; `data.shipping_carrier_id !== option.carrier_id` → `INVALID_CARRIER`. Edición: reemplazar `getCarrierShippingCost` por `quoteShipping` con el canal del pedido y `calculateAdminOrderSubtotal(enrichedItems)`; la nota del historial suma los km. Reescribir `createTestShipping` y quitar los `zoneId` que usen los tests; en `setup.ts` sacar el `DELETE FROM shipping_zones` si ya ningún test crea zonas.
- [ ] **Step 4:** `bunx vitest run src/tests/orders src/tests/bot src/tests/integration src/tests/shipments` → PASS (reintentar una vez un archivo que falle por `timeout exceeded when trying to connect`, falla conocida del pool de Supabase). Typecheck → exit 0.
- [ ] **Step 5: Commit** `feat(orders): charge shipping by distance and store km on the order`.

### Task 7: Cotización web por dirección y baja de zonas y tarifas

**Files:**

- Modify: `apps/api/src/modules/shipping/{shipping.routes.ts,shipping.controller.ts,shipping.domain.ts,shipping.repository.ts,shipping.validators.ts,shipping.types.ts}`, `/CLAUDE.md` (sección "Envíos" de Reglas de Negocio Críticas)
- Delete: `apps/api/src/modules/shipping/shipping-cost.ts`, `apps/api/src/modules/shipping/shipping-coverage.ts`
- Test: reescribir `apps/api/src/tests/shipping/shipping.quote.test.ts`

**Interfaces:**

- Produces: `GET /api/shipping/quote?address_id=<uuid>&cart_total=<n>[&channel=web|bot]` con `authMiddleware`. Responde `{ options: DistanceShippingOption[] (0 o 1), error }`. Cliente: la dirección tiene que ser suya y activa (si no, 404 `ADDRESS_NOT_FOUND`); `channel` se ignora y es `web`. `admin`/`owner`: cualquier dirección, `channel` opcional (default `web`).

- [ ] **Step 1: Write the failing test** (supertest, como el archivo actual): sin sesión → 401; dirección propia con `createTestShipping` → 200 con una opción y `distanceKm`; dirección de otro usuario → 404; admin con `channel=bot` usa la configuración del bot; canal inactivo → 200 con `options: []` y `error.code: 'SHIPPING_NOT_CONFIGURED'`; `GET /api/shipping/zones` y `/api/shipping/rates` → 404.
- [ ] **Step 2:** `bunx vitest run src/tests/shipping/shipping.quote.test.ts` → FAIL.
- [ ] **Step 3:** Implementar la ruta nueva; borrar rutas, controllers, funciones de dominio y repositorio, validators y tipos de zonas y tarifas, más `shipping-cost.ts` y `shipping-coverage.ts`. Los carriers quedan. Swagger de la ruta nueva. En `CLAUDE.md`, reemplazar las reglas 1-4 de "Envíos" por: precio por km desde el depósito, por canal (web/bot), con tramos de envío gratis; distancia por ruta real (Google); configuración en `/admin/envios`.
- [ ] **Step 4:** Mismo comando → PASS. `grep -rn "shipping_zones\|shipping_rates\|getCarrierShippingCost\|withDeliverability" apps/api/src --include=*.ts` sin resultados fuera de migraciones y scripts de copia. Typecheck y `bun lint` → 0 errores.
- [ ] **Step 5: Commit** `feat(shipping): quote web shipping by address and drop zones and rates`.

### Task 8: API de configuración del admin

**Files:**

- Create: `apps/api/src/modules/shipping/shipping-settings.domain.ts`, `apps/api/src/modules/shipping/shipping-settings.validators.ts`
- Modify: `apps/api/src/modules/shipping/{shipping.routes.ts,shipping.controller.ts}`
- Test: `apps/api/src/tests/shipping/shipping-settings.routes.test.ts`

**Interfaces:**

- Produces (todas con `authMiddleware` + `requireRole(['admin','owner'])`):
  - `GET /api/shipping/settings` → `{ depot: { address, place_id, located: boolean }, channels: { web: ChannelShippingSettings, bot: ChannelShippingSettings } }`.
  - `PUT /api/shipping/settings/depot` body `{ address: string (5..200) }` → geocodifica con `geocodeText`; `not_found` → 400 `DEPOT_NOT_LOCATED` "No pudimos ubicar la dirección del depósito."; Google caído → 503 `SHIPPING_UNAVAILABLE`; ok → guarda y devuelve el depósito.
  - `PUT /api/shipping/settings/channels/:channel` (`web`|`bot`, otro → 400) body `{ is_active, carrier_id (uuid|null), price_per_km (>0, ≤10.000.000|null), max_distance_km (>0, ≤2000, un decimal|null), free_shipping_bands: [{max_km >0, min_amount >0}] (≤20, max_km estrictamente creciente, cada max_km ≤ max_distance_km), estimated_days_min/max (int 1..60|null, min ≤ max) }`. Activo exige carrier, precio y máximo. Carrier inexistente, inactivo o externo → 400 `INVALID_CARRIER`.
  - `POST /api/shipping/settings/simulate` body `{ channel, address_text (5..300), subtotal (≥0) }` → `ShippingQuoteResult`; ignora `is_active` pero exige precio, máximo y carrier (si no, `SHIPPING_NOT_CONFIGURED`); no escribe en `user_addresses`.

- [ ] **Step 1: Write the failing test** (fakes globales; ningún PUT llega a la DB real): GET devuelve los dos canales y `located: true` con el depósito del fake; PUT canal válido → 200 y el fake guarda los valores; Review Focus 4: tramos desordenados, repetidos, con `max_km: 400` y máximo 300, o activo sin `price_per_km` → 400 `VALIDATION_ERROR`; carrier externo → 400 `INVALID_CARRIER`; PUT depósito `not_found` → 400 `DEPOT_NOT_LOCATED`; simulate con `setDistance(18040)` y subtotal 14400 en `bot` → `option.price: 36200`, `googleMapsFake.calls.geocode` +1 y ninguna dirección creada; cliente sin rol → 403.
- [ ] **Step 2:** `bunx vitest run src/tests/shipping/shipping-settings.routes.test.ts` → FAIL.
- [ ] **Step 3:** Implementar dominio, validators (Zod, `superRefine` para orden y límites de tramos) y rutas con Swagger. Mismo patrón de errores que el resto del módulo (`AppError`).
- [ ] **Step 4:** Mismo comando → PASS. Typecheck → exit 0.
- [ ] **Step 5: Commit** `feat(shipping): admin API for depot, per-channel settings and simulator`.

### Task 9: Bot: cotización por distancia y `shippingPolicy`

**Files:**

- Modify: `apps/api/src/modules/bot/{bot.domain.ts,bot.mappers.ts,bot.routes.ts}`, `apps/api/src/modules/settings/{settings.repository.ts,settings.service.ts,store-info.validator.ts,settings.routes.ts}`
- Test: actualizar `apps/api/src/tests/bot/bot.quote*.test.ts` (o el archivo que hoy cubre `/quote`), `apps/api/src/tests/settings/store-info.test.ts`

**Interfaces:**

- Consumes: `quoteShipping` (Task 5).
- Produces:
  - `toBotShippingOption(option: DistanceShippingOption, subtotal: number)` → `{ carrier_id, carrier_name, pricing_mode, price_per_km, distance_km, free_shipping_from, price, estimated_days (string "1-3" o null), total }`.
  - `/api/bot/quote`: con `shipping_address_id` → `shipping: { postcode, options: [0..1], error: {code,message} | null }` con canal `bot`; solo con `postcode` → `options: []`, `error: { code: 'ADDRESS_REQUIRED', message: 'El envío se calcula con la dirección de entrega.' }`.
  - `StoreInfo` suma `shipping_policy: string | null` (validator: string ≤ 2000 o null).

- [ ] **Step 1: Write the failing test:** el ejemplo del pedido 9 (`setDistance(18040)`, $2.000/km, subtotal 14.400 → una opción con `distanceKm: 18.1`, `freeShippingFrom: 55000`, `price: 36200`, `total: 50600`, `pricingMode: 'per_km'`); subtotal 60.000 → `price: 0`; `/quote` con solo `postcode` → `ADDRESS_REQUIRED`; `/api/bot/customers/:id/addresses` POST devuelve `isDeliverable` y `distanceKm`; `GET /api/bot/store/info` y el admin de store info devuelven y guardan `shippingPolicy` (el test de store info ya existente define cómo restaura la fila; seguir ese patrón).
- [ ] **Step 2:** `bunx vitest run src/tests/bot src/tests/settings/store-info.test.ts` → FAIL.
- [ ] **Step 3:** Implementar; `bot.domain.quote` usa `quoteShipping({ channel: 'bot', address, subtotal })` y deja de importar `getShippingQuote`. Swagger de `/quote` y `/store/info`.
- [ ] **Step 4:** Mismo comando → PASS. Typecheck → exit 0.
- [ ] **Step 5: Commit** `feat(bot): quote per-km shipping and expose shipping policy`.

### Task 10: Admin web: `/admin/envios`, detalle de pedido y política de envío

**Files:**

- Modify: `apps/web/src/app/admin/envios/page.tsx`, `apps/web/src/lib/services/shipping.service.ts`, `apps/web/src/lib/validations/shipping.ts`, `apps/web/src/app/admin/pedidos/[id]/page.tsx`, `apps/web/src/components/admin/settings/store-info-form.tsx`, `apps/web/src/types/index.ts` (o donde viva `Order`/`StoreInfo`)
- Create: `apps/web/src/components/admin/shipping/{depot-card.tsx,channel-shipping-form.tsx,shipping-simulator.tsx}`
- Delete: `apps/web/src/components/admin/shipping-zone-form.tsx`, `apps/web/src/components/admin/rate-form.tsx`

**Interfaces:**

- Consumes: rutas de Task 8; `Order.shippingDistanceKm`, `shippingPricePerKm`, `shippingFreeFrom`; `StoreInfo.shippingPolicy`.
- Produces (service): `getShippingSettings()`, `updateDepot(address)`, `updateChannelShipping(channel, input)`, `simulateShipping({channel, addressText, subtotal})`, `quoteShippingForAddress({addressId, cartTotal, channel?})` → `{ options, error }`. Se borran `getShippingZones` y `quoteShipping` por CP.

- [ ] **Step 1:** Leer en `apps/web/node_modules/next/dist/docs/` la guía de client components y forms que aplique. Ver el patrón de tabs de `app/admin/productos/asignar-precios/page.tsx`.
- [ ] **Step 2:** Implementar la pantalla del sketch del spec (sección "Admin `/admin/envios`"): card Depósito (estado "Ubicado en el mapa" / "Sin ubicar"), Tabs `Web` / `Bot WhatsApp` con `ChannelShippingForm` (Switch activo, Select de carriers activos no externos, precio por km, distancia máxima, días, filas de tramos agregar/quitar, texto "Más lejos: siempre se cobra"), `ShippingSimulator` por tab, y la sección Transportistas existente. React Hook Form + Zod con las mismas reglas de tramos que Task 8. Errores 400 del API se muestran en el campo o con `toast`.
- [ ] **Step 3:** Detalle de pedido: si `shippingDistanceKm` no es null, debajo del costo de envío mostrar `"18,1 km × $2.000/km · gratis desde $55.000"` (omitir "gratis desde" si es null). Store info form: textarea "Política de envío" (`shipping_policy`, ≤2000).
- [ ] **Step 4:** `bun --filter '*' typecheck` y `bun lint` → 0 errores. Verificar en el navegador (skill `run`) contra el API local: guardar un tab, ver el error de tramos desordenados, simular una dirección (con la clave real si está cargada; si no, se ve `SHIPPING_UNAVAILABLE`).
- [ ] **Step 5: Commit** `feat(web-admin): per-channel distance shipping settings`.

### Task 11: Checkout, direcciones y edición de pedidos en la web

**Files:**

- Modify: `apps/web/src/components/checkout/{shipping-step.tsx,address-step.tsx,checkout-page.tsx}`, `apps/web/src/app/(account)/cuenta/direcciones/page.tsx`, `apps/web/src/app/admin/pedidos/[id]/editar/page.tsx`, `apps/web/src/app/admin/pedidos/nuevo/page.tsx`, `apps/web/src/components/admin/{admin-address-form.tsx,user-addresses-section.tsx}`, `apps/web/src/lib/services/addresses.service.ts`, `apps/web/src/lib/validations/checkout.ts`, `apps/web/src/types/index.ts`

**Interfaces:**

- Consumes: `quoteShippingForAddress` (Task 10); `Address.isDeliverable`, `Address.distanceKm`, `Address.geocodeStatus`; store info pública con `contactPhone` (ver cómo la web ya la obtiene; si no hay endpoint público con el teléfono, usar el de settings públicos existente o sumarlo ahí).

- [ ] **Step 1:** `ShippingStep` recibe `addressId` en vez de `postcode`; muestra la opción como en el sketch del spec (`"Flete Valplas · 18,1 km · llega en 1-3 días"`, precio, y `"Envío gratis comprando desde $55.000: te faltan $40.600"` cuando aplica). Con `error`, muestra el mensaje del API, el botón "Editar dirección" (vuelve al paso de dirección) y, si hay teléfono de contacto, "¿Necesitás ayuda? Escribinos al {teléfono}" con link `https://wa.me/<E.164 sin +>`.
- [ ] **Step 2:** Avisos por ubicación en address step, "Mis direcciones", admin de direcciones y pedido nuevo del admin: `geocodeStatus === 'not_found'` → "No pudimos ubicar esta dirección"; `isDeliverable === false` con `distanceKm` → "Está a {km} km, fuera de nuestra zona de reparto". Quitar los textos por código postal y `latitude`/`longitude`/`placeId` de formularios, tipos de input y `checkout.ts`.
- [ ] **Step 3:** Edición de pedido del admin: cotiza con `quoteShippingForAddress({ addressId: selectedAddress.id, cartTotal: subtotal, channel })` cuando cambia la dirección (canal del pedido: `whatsapp` → `bot`, resto → `web`), en vez de por CP; mantiene el flujo `keep`/`recalculate`; el error del API se muestra como `unavailable`.
- [ ] **Step 4:** Typecheck y lint → 0 errores. Verificar en el navegador: checkout con dirección ubicada (fake o clave real), con canal web inactivo (mensaje "Por el momento no hacemos envíos a domicilio."), y edición de pedido con cambio de dirección.
- [ ] **Step 5: Commit** `feat(web): checkout and addresses use distance-based shipping`.

### Task 12: Verificación final

**Files:** ninguno nuevo (solo correcciones si algo falla).

- [ ] **Step 1:** `cd apps/api && bunx vitest run` (suite completa, ~18 min). Esperado: todo verde salvo la falla de baseline conocida "el precio efectivo sale del tier cuando existe" (depende de datos) y fallas de conexión al pool que pasan al reintentar el archivo solo. Cualquier otra falla se corrige.
- [ ] **Step 2:** `bun --filter '*' typecheck`, `bun lint`, `bun --filter '*' build` → exit 0.
- [ ] **Step 3:** Smoke contra Google real, solo si `GOOGLE_MAPS_API_KEY` es una clave válida: `cd apps/api && bunx tsx src/infrastructure/external/google-maps/smoke.ts "José Luis Cabezas 124, General Rodríguez, Buenos Aires" "<dirección de prueba genérica>"` (crear `smoke.ts` como el de Andreani: imprime estado de geocodificación y metros; no corre en la suite). Si no hay clave, anotarlo como pendiente en el PR.
- [ ] **Step 4: Commit** de correcciones, si hubo: `fix(shipping): <qué>`.
