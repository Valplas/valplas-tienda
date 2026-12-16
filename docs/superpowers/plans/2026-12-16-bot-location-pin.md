# Bot Location Pin Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When Google cannot locate a customer's address, the WhatsApp bot sends the location the customer shared; shipping is quoted to that point and the order is delivered there.

**Architecture:** A new address state `pinned` stores the customer's point in the existing `user_addresses.latitude/longitude`. `resolveAddressDistance` routes from the depot to that point with Google Routes `location.latLng` and keeps using the 30-day route cache. Orders snapshot the point (`orders.shipping_latitude/longitude`) and the admin order detail links to Google Maps for the driver.

**Tech Stack:** Express 5 + TypeScript ESM (`.js` imports), `pg` on Supabase, Zod, Vitest against the shared dev DB; Next.js 16 + shadcn for the admin.

**Spec:** `docs/superpowers/specs/2026-12-16-bot-location-pin-design.md` (extends `docs/superpowers/specs/2026-12-15-distance-shipping-design.md`).

## Global Constraints

- Branch `feature/distance-shipping`, worktree `.worktrees/distance-shipping`. Never push. Commits are conventional and end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`; run `git diff --staged` before each (no `.env`, no keys).
- Migrations are immutable: the change goes in a new `apps/api/src/infrastructure/database/migrations/064_address_location_pin.sql` with commented rollback SQL. Apply it to dev with `bun db:migrate` (only 064 is pending there). Never touch prod.
- New status value is exactly `'pinned'`. Valid point: latitude in [-55.2, -21.7] and longitude in [-73.6, -53.5], inclusive.
- Error copy (exact): `INVALID_LOCATION` 400 "La ubicación tiene que estar en Argentina."; `LOCATION_NOT_NEEDED` 400 "Esta dirección ya está ubicada."; address missing, of another customer or inactive → existing `INVALID_SHIPPING_ADDRESS` 400 "Dirección de envío inválida".
- Maps link: `https://www.google.com/maps?q=<lat>,<lng>`; link text "Ver en Google Maps"; admin address badge "Ubicada con punto de WhatsApp".
- Routes request to a point (Google docs): `destination: { location: { latLng: { latitude, longitude } } }`, everything else as the existing place_id request. The Google key is never logged or put in an error.
- Tests: Google and channel settings go through the global fakes (`src/tests/setup.ts`); real rows only for `vitest-`/test users created by the test or inside a rolled-back `transaction()`. Never two vitest processes at once. Run only your own test files (`cd apps/api && bunx vitest run <files> --reporter=dot`); root `bun --filter '*' typecheck` and `bun lint` (0 errors) before each commit.
- No N+1; Spanish voseo in any customer-facing copy.

## Review Focus

1. A customer corrects a pin on an already pinned address that had a cached route → the cached distance is dropped and the next quote routes to the new point (Task 3 test).
2. Editing only floor, apartment, notes or alias of a pinned address keeps the pin; editing street, number, city, province or postcode clears it (Task 1 tests).
3. Coordinates with more than 8 decimals are stored rounded by `DECIMAL(10,8)`/`(11,8)`; the route-cache write must still match the stored values (Task 2 test).
4. The bot sends coordinates as strings (`"-34.6"`) → 400 `VALIDATION_ERROR`, never a 500 (Task 3 test).
5. The admin edits an order from a pinned address to a Google-located one → the order's point is cleared so the driver is not sent to the old pin (Task 4 test).

---

### Task 1: Schema 064 and pinned state in the address repository

**Files:**

- Create: `apps/api/src/infrastructure/database/migrations/064_address_location_pin.sql`
- Modify: `apps/api/src/modules/addresses/address.types.ts` (GeocodeStatus), `apps/api/src/modules/addresses/address.repository.ts` (`RESET_GEOCODING`, `saveGeocodeResult`), `apps/api/src/modules/orders/order.types.ts` (Order)
- Test: `apps/api/src/tests/shipping/address-pin-schema.test.ts` (new), `apps/api/src/tests/addresses/address-geocoding.test.ts`

**Interfaces:**

- Produces: `GeocodeStatus = 'pending' | 'located' | 'not_found' | 'pinned'`; `Order.shipping_latitude: number | null`, `Order.shipping_longitude: number | null`. After this task, a location-field edit also sets `latitude = NULL, longitude = NULL`, and `saveGeocodeResult` never overwrites a `pinned` row (it returns the current row instead).

- [ ] **Step 1: Write the failing tests**

`address-pin-schema.test.ts`, each case inside `transaction()` ending in a thrown sentinel (copy the pattern from `distance-schema.test.ts`):

- `rejects pinned without a point` → UPDATE a test address to `geocode_status='pinned'` with null lat/lng fails with SQLSTATE `23514` and `constraint === 'user_addresses_pinned_requires_point'`.
- `accepts pinned with a point` → `geocode_status='pinned', latitude=-34.6037, longitude=-58.3816` succeeds.
- `rejects unknown status` → `geocode_status='bogus'` fails with `constraint === 'user_addresses_geocode_status_check'`.
- `orders has shipping point columns` → `information_schema.columns` lists `shipping_latitude` numeric(10,8) and `shipping_longitude` numeric(11,8), both nullable.

`address-geocoding.test.ts`:

- `editing the street of a pinned address clears the point and re-geocodes` → set a test address to pinned with a point, `updateAddress` with a new `street`; the row has `latitude === null`, `longitude === null`, `geocode_status === 'located'` (fake default) and `googleMapsFake.calls.geocode === 1`.
- `editing floor or notes of a pinned address keeps the point` → status stays `'pinned'`, lat/lng unchanged, `calls.geocode === 0`.
- `a geocode result does not overwrite a pinned address` → `saveGeocodeResult(id, snapshotOfSameRow, { status: 'located', place_id: 'x' })` on a pinned row returns the row with `geocode_status === 'pinned'` and the same point.

- [ ] **Step 2: Run them and confirm they fail** (`bunx vitest run src/tests/shipping/address-pin-schema.test.ts src/tests/addresses/address-geocoding.test.ts --reporter=dot`).

- [ ] **Step 3: Write migration 064**

Read the current CHECK name first: `SELECT conname FROM pg_constraint WHERE conrelid = 'user_addresses'::regclass AND contype = 'c'` (062 created it inline, so Postgres named it; expected `user_addresses_geocode_status_check`). The migration drops that CHECK and recreates it under the name `user_addresses_geocode_status_check` with `('pending','located','not_found','pinned')`, adds `user_addresses_pinned_requires_point CHECK (geocode_status <> 'pinned' OR (latitude IS NOT NULL AND longitude IS NOT NULL))`, and adds `orders.shipping_latitude DECIMAL(10,8)` / `orders.shipping_longitude DECIMAL(11,8)` (nullable, `IF NOT EXISTS`). Commented rollback at the end. Apply with `bun db:migrate`.

- [ ] **Step 4: Update types and repository**

`GeocodeStatus` gains `'pinned'`. `RESET_GEOCODING` gains `'latitude = NULL'` and `'longitude = NULL'`. `saveGeocodeResult`'s WHERE gains `AND geocode_status <> 'pinned'`. `Order` gains the two nullable numbers.

- [ ] **Step 5: Run the tests, typecheck, lint; they pass.**

- [ ] **Step 6: Commit** — `feat(addresses): add pinned location state for unlocated addresses`

---

### Task 2: Route to a pinned point

**Files:**

- Modify: `apps/api/src/infrastructure/external/google-maps/{types,client,index}.ts`, `apps/api/src/tests/fakes/google-maps.fake.ts`, `apps/api/src/modules/addresses/address.repository.ts`, `apps/api/src/modules/shipping/address-distance.ts`
- Test: `apps/api/src/tests/shipping/google-maps-client.test.ts`, `apps/api/src/tests/shipping/address-pin-distance.test.ts` (new)

**Interfaces:**

- Consumes: Task 1's `'pinned'` status and point columns.
- Produces:
  - `interface GeoPoint { latitude: number; longitude: number }` in `google-maps/types.ts` (re-exported by `index.ts` and the fake).
  - `drivingDistanceMetersToPoint(originPlaceId: string, point: GeoPoint): Promise<number | null>` in the client, the index and the fake. The fake counts it in `calls.route` and sets `lastRoute = { origin, destination: \`${latitude},${longitude}\` }`; it honors `setDistance`like`drivingDistanceMeters`.
  - `saveRoutePointDistance(id: string, meters: number, originPlaceId: string, point: GeoPoint): Promise<boolean>` in `address.repository.ts`: writes the route cache only `WHERE id = $1 AND geocode_status = 'pinned' AND latitude = $4 AND longitude = $5 AND deleted_at IS NULL`.
  - `pinnedPoint(address: Pick<UserAddress, 'geocode_status' | 'latitude' | 'longitude'>): GeoPoint | null` exported from `address-distance.ts` (null unless pinned with both coordinates).

- [ ] **Step 1: Write the failing tests**

`google-maps-client.test.ts` (fetch spy, as the existing Routes tests):

- `drivingDistanceMetersToPoint sends the point as location.latLng` → body `destination` deep-equals `{ location: { latLng: { latitude: -34.6037, longitude: -58.3816 } } }`, `origin` is `{ placeId: 'depot' }`, and the key never appears in the body.
- `drivingDistanceMetersToPoint returns null without routes` → `{ routes: [] }` → `null`.

`address-pin-distance.test.ts` (real test address set to pinned; depot place_id via the settings fake):

- `routes from the depot to the pin` → `resolveAddressDistance` returns `{ ok: true, meters: 1000 }`, `googleMapsFake.calls.geocode === 0`, `lastRoute.destination === '-34.6037,-58.3816'`, and the row now has `route_distance_m === 1000` and `route_origin_place_id === depotPlaceId`.
- `uses the cached route for a pinned address` → second call makes no route call.
- `pin with more decimals still caches` → pin `-34.603722219, -58.381592119`, re-read the row, resolve → `route_distance_m` saved.
- `no route to the pin is ADDRESS_NOT_FOUND and keeps the pin` → `setDistance(null)` → `{ ok: false, code: 'ADDRESS_NOT_FOUND' }`, row still `'pinned'` with its point.
- `a pin changed during the quote is not cached` → resolve with a stale in-memory copy whose point differs from the row → `saveRoutePointDistance` returns false and `route_distance_m` stays null.
- `Google down on a pinned address propagates` → `setDistance('unavailable')` rejects with `GoogleMapsUnavailableError`.

- [ ] **Step 2: Run them and confirm they fail.**

- [ ] **Step 3: Implement**

Client: extract the shared Routes POST (headers, field mask, `travelMode`, `routingPreference`, `computeAlternativeRoutes`, response parsing) so `drivingDistanceMeters` and `drivingDistanceMetersToPoint` differ only in `destination`. `resolveAddressDistance`: when `pinnedPoint(address)` is non-null, never geocode — valid cache → cached meters; otherwise `drivingDistanceMetersToPoint`, `null` → `ADDRESS_NOT_FOUND` with no status change, else `saveRoutePointDistance` and return the meters. In `locate()`, a returned row with status `'pinned'` throws `AddressChangedError`.

- [ ] **Step 4: Run the tests plus `src/tests/shipping/shipping-quote.test.ts` and `src/tests/shipping/google-maps-fake.test.ts`; typecheck, lint.**

- [ ] **Step 5: Commit** — `feat(shipping): quote pinned addresses by route to the shared point`

---

### Task 3: Bot endpoint to set the pin, and bot docs

**Files:**

- Modify: `apps/api/src/modules/addresses/address.repository.ts`, `apps/api/src/modules/addresses/address.domain.ts`, `apps/api/src/modules/bot/{bot.validators,bot.domain,bot.controller,bot.routes,bot.mappers}.ts`, `docs/BOT_API.md`
- Test: `apps/api/src/tests/bot/bot.location.test.ts` (new)

**Interfaces:**

- Consumes: `GeoPoint` (Task 2), `'pinned'` (Task 1).
- Produces:
  - `saveAddressPin(id: string, userId: string, point: GeoPoint): Promise<UserAddress | null>` in `address.repository.ts`: one conditional UPDATE `SET latitude, longitude, geocode_status = 'pinned', place_id = NULL, geocoded_at = NOW(), route_distance_m = NULL, route_origin_place_id = NULL, route_computed_at = NULL` `WHERE id = $1 AND user_id = $2 AND is_active AND deleted_at IS NULL AND geocode_status IN ('not_found', 'pinned') RETURNING *`.
  - `pinAddress(userId: string, addressId: string, point: GeoPoint, channel: ShippingChannel): Promise<UserAddressWithDelivery>` in `address.domain.ts`: bounds check → `INVALID_LOCATION`; address missing, other user or inactive → `INVALID_SHIPPING_ADDRESS`; status not `not_found`/`pinned` → `LOCATION_NOT_NEEDED`; `saveAddressPin` returning null (raced) → `LOCATION_NOT_NEEDED`; result annotated with `annotateDelivery`.
  - `PUT /api/bot/customers/:id/addresses/:addressId/location`, body `{ latitude: number, longitude: number }` (`z.number().finite()` each, strings rejected by validation). `bot.domain.setCustomerAddressLocation(customerId, addressId, point)` = `requireCustomer` + `pinAddress(..., 'bot')` + `toBotAddress`. Response 200 `{ address }`.
  - `toBotAddress` gains `geocode_status`.

- [ ] **Step 1: Write the failing tests** in `bot.location.test.ts` (same app/fetch harness and API key setup as `bot.customers.test.ts`):
- `pins a not_found address` → 200, `address.geocodeStatus === 'pinned'`, `isDeliverable === true`; DB row has the point and null `place_id`.
- `re-pinning drops the cached route` → pinned row with `route_distance_m = 5000`, PUT a new point → row `route_distance_m === null` and the new point stored.
- `rejects a located address` → 400 `LOCATION_NOT_NEEDED`, row unchanged.
- `rejects a point outside Argentina` → `{ latitude: 40.4, longitude: -3.7 }` → 400 `INVALID_LOCATION`; boundary `{ latitude: -55.2, longitude: -73.6 }` is accepted.
- `rejects string coordinates` → `{ latitude: '-34.6', longitude: '-58.4' }` → 400 `VALIDATION_ERROR`.
- `rejects another customer's address` → 400 `INVALID_SHIPPING_ADDRESS`; unknown customer → 404 `CUSTOMER_NOT_FOUND`.
- `quote uses the pin after it is set` → POST `/api/bot/quote` with that `shipping_address_id` returns a shipping option and `googleMapsFake.lastRoute.destination` is the pin.
- `address list exposes geocodeStatus` → GET `/customers/:id/addresses` items include `geocodeStatus`.

- [ ] **Step 2: Run and confirm they fail.**

- [ ] **Step 3: Implement** the repository function, `pinAddress`, validators (`addressLocationParamsSchema` with `id` and `addressId` uuids; `setAddressLocationSchema`), domain, controller, route with Swagger (request body, 200, 400 codes `INVALID_LOCATION` / `LOCATION_NOT_NEEDED` / `INVALID_SHIPPING_ADDRESS` / `VALIDATION_ERROR`, 404 `CUSTOMER_NOT_FOUND`, and the `geocodeStatus` field in the address schemas).

- [ ] **Step 4: Update `docs/BOT_API.md`** — new section "14. Ubicación por WhatsApp cuando no podemos ubicar la dirección" (Spanish): when to ask (`geocodeStatus: 'not_found'` on an address, `ADDRESS_NOT_FOUND` in `/quote` `shipping.error`, `ADDRESS_NOT_LOCATED` from `/orders`), the request and its errors, that the order is delivered at the shared point, that editing street/number/city/province/postcode drops the point, and the new `geocodeStatus` values (`pending`, `located`, `not_found`, `pinned`). Add the endpoint to the doc's endpoint list.

- [ ] **Step 5: Run the new file plus `bot.customers.test.ts` and `bot.quote.test.ts`; typecheck, lint.**

- [ ] **Step 6: Commit** — `feat(bot): set a WhatsApp location pin on unlocated addresses`

---

### Task 4: Orders keep the delivery point

**Files:**

- Modify: `apps/api/src/modules/orders/order.repository.ts` (`OrderShippingSnapshot`, `createOrder`, `createAdminOrder`, `updateAdminOrder`), `apps/api/src/modules/orders/order.domain.ts` (`createOrder`, `createAdminOrder`, admin edit)
- Test: `apps/api/src/tests/orders/order.distance-shipping.test.ts`, `apps/api/src/tests/orders/order.admin-update.test.ts`

**Interfaces:**

- Consumes: `pinnedPoint` (Task 2), `Order.shipping_latitude/longitude` (Task 1).
- Produces: `OrderShippingSnapshot.shipping_point: GeoPoint | null` persisted to `orders.shipping_latitude/longitude`. `createAdminOrder` stores `pinnedPoint(address)` when it has an address. The admin edit: with a new address, the order's point becomes `pinnedPoint(address)` (null for a Google-located one) in both `keep` and `recalculate` modes; without a new address it keeps the order's point. (Ruling: the spec names only "el recálculo del admin"; covering every address change keeps "lo que se cotiza es lo que se entrega" true for the driver.)

- [ ] **Step 1: Write the failing tests**
- `order.distance-shipping.test.ts`: `a pinned address stores its point on the order` → `createOrder` (web and whatsapp channel) with a pinned address → `findOrderWithDetails` has `shipping_latitude === -34.6037` and `shipping_longitude === -58.3816`; `a located address leaves the point null`.
- `order.admin-update.test.ts`: `changing to a pinned address copies the point` (keep mode); `changing from a pinned to a located address clears the point`; `editing items only keeps the point`.

- [ ] **Step 2: Run and confirm they fail.**

- [ ] **Step 3: Implement** — snapshot from the same address row that was quoted; the two columns in each INSERT/UPDATE.

- [ ] **Step 4: Run both files plus `order.admin-create.test.ts` and `src/tests/shipping/quote-order-parity.test.ts`; typecheck, lint.**

- [ ] **Step 5: Commit** — `feat(orders): keep the pinned delivery point on orders`

---

### Task 5: Admin web shows the pin

**Files:**

- Modify: `apps/web/src/types/index.ts`, `apps/web/src/lib/services/{addresses,users,orders}.service.ts`, `apps/web/src/lib/formatters.ts`, `apps/web/src/app/admin/pedidos/[id]/page.tsx`, `apps/web/src/components/admin/user-addresses-section.tsx`

**Interfaces:**

- Consumes: API fields `geocodeStatus` (now possibly `'pinned'`), `shippingLatitude`, `shippingLongitude` on order detail.
- Produces: `export type GeocodeStatus = 'pending' | 'located' | 'not_found' | 'pinned'` in `types/index.ts`, used by every address type and by `getAddressLocationWarning` (which returns null for `pinned`); `googleMapsPointUrl(latitude: number, longitude: number): string` in `formatters.ts`; `shippingLatitude?: number | null` and `shippingLongitude?: number | null` on the web order type.

- [ ] **Step 1: Implement**
- Order detail, under the shipping address lines: when both coordinates are present, a small line "Ubicación enviada por WhatsApp" with a link "Ver en Google Maps" (`MapPin` icon, `target="_blank"`, `rel="noopener noreferrer"`, `href={googleMapsPointUrl(...)}`).
- `user-addresses-section.tsx`: `addr.geocodeStatus === 'pinned'` → badge "Ubicada con punto de WhatsApp" (an existing Badge variant, next to "Sin envíos").

- [ ] **Step 2: Verify** — `bun --filter '*' typecheck`, `bun lint` (0 errors), `bun --filter @valplas/web build` all exit 0.

- [ ] **Step 3: Commit** — `feat(web-admin): show WhatsApp delivery pins`
