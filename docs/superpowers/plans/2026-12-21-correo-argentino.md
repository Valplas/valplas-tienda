# Correo Argentino (Paq.ar API) como segundo transportista — PR 2 (en pausa)

> Estado (2026-12-22): **en pausa**. El PR 1, la abstracción de transportista (#232), ya está
> mergeado a `develop`. Este PR se retoma cuando se terminen las zonas y los faltantes del bot.
> Crear la branch `feature/correo-argentino` desde `develop`.

## Contexto

- Correo Argentino se suma como otra opción de envío tercerizado, igual que Andreani, que tampoco
  está público.
- Documentación: PDF "Plataforma de Integración API 2.0 / Paq.ar".
- Todos los endpoints llevan los headers `Authorization: Apikey <key>` y `agreement: <n>`.
- Base de test: `https://apitest.correoargentino.com.ar/paqar/v1`.
- Base de prod: `https://api.correoargentino.com.ar/paqar/v1`.

| Endpoint                                    | Para qué                                                                                                |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `GET /auth`                                 | Valida las credenciales (responde 204)                                                                  |
| `POST /orders`                              | Alta de un solo bulto, peso en gramos y medidas en cm; devuelve `trackingNumber`. **No es idempotente** |
| `PATCH /orders/{tn}/cancel`                 | Cancelación síncrona, solo antes de la imposición                                                       |
| `POST /labels?labelFormat=10x15`            | Devuelve un array con el PDF en base64                                                                  |
| `GET /tracking`                             | Historial de eventos                                                                                    |
| `GET /agencies?stateId&pickup_availability` | Sucursales                                                                                              |

La API no tiene cotizador, ni endpoint de localidades, ni listado de órdenes.

Decisiones del usuario:

- **Alcance de esta etapa:** solo backoffice, con credenciales de **test**.
- **Cotizador y checkout:** van en otro PR, cuando Correo mande la matriz de precios al firmar el
  acuerdo.
- **Modalidades:** domicilio y sucursal.
- **Bultos:** un bulto consolidado.
- **Ocultamiento:** sin cambios respecto de PR 1, que ya lo resolvió.
- **Encendido:**
  - Activo = el entorno está en algo distinto de `disabled` **y** el switch del admin está
    encendido (`shipping_carriers.is_active`).
  - La migración 065 dejó la fila `correo_argentino` con `is_active=false`.

Lo que ya existe gracias al PR 1:

- `CarrierAdapter` en `apps/api/src/modules/shipments/carriers/types.ts`.
- El registry en `carriers/registry.ts`.
- La disponibilidad en `carriers/availability.ts`.
- El diálogo genérico del admin, que se arma con `capabilities` y `preview.fields`.
- El test de contrato `tests/shipments/carrier-contract.test.ts`.
- Guía para sumar un transportista: `docs/SHIPPING_CARRIERS.md`.

## Cliente `apps/api/src/infrastructure/external/correo-argentino/`

Sigue el patrón de `external/andreani/`.

| Archivo          | Contenido                                                                                                                                                                                                                                                                                                                          |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `config.ts`      | `CORREO_AR_MODE` = `disabled\|mock\|test\|prod`, con default `disabled`. `validateCorreoArgentinoConfig(cfg, isProd)` rechaza un modo desconocido, `mock` en prod, credenciales o remitente faltantes en test/prod, un código de provincia inválido y un `serviceType` que no tenga 2 letras. Avisa si se usa `test` en producción |
| `errors.ts`      | `CorreoArgentinoError {code: TIMEOUT\|AUTH\|VALIDATION\|NOT_FOUND\|UPSTREAM\|NETWORK, status, message}` y `isRetryable`                                                                                                                                                                                                            |
| `types.ts`       | `PaqarOrderRequest`, `PaqarOrderResponse`, `PaqarLabelResult`, `PaqarTracking`, `PaqarAgency`                                                                                                                                                                                                                                      |
| `http-client.ts` | `fetch` nativo con timeout de 15 s y mapeo de status a código. `getTracking` usa `node:https`, porque `fetch` no permite body en un GET (`TODO(smoke)`: confirmar si va como body o como query)                                                                                                                                    |
| `mock-client.ts` | Determinístico: TN ficticio, PDF mínimo y trazas que avanzan con el tiempo (`PRE` → … → `ENTREGADO`). La cancelación solo funciona antes de la admisión. Prohibido en prod                                                                                                                                                         |
| `agencies.ts`    | Cache de 12 h por provincia de `/agencies?stateId=X&pickup_availability=true` → `BranchSnapshot`. Orden: mismo CP, después ciudad, después nombre                                                                                                                                                                                  |
| `provinces.ts`   | Función pura que pasa del nombre libre a la letra (tabla del PDF = ISO 3166-2:AR). Ignora tildes y mayúsculas y acepta alias (CABA, Capital Federal, Bs As…). Si resuelve B y el CP está entre 1000 y 1499, devuelve C                                                                                                             |
| `index.ts`       | `getCorreoArgentinoClient()` e `isCorreoArgentinoEnabled()`: el único punto que se reemplaza por el mock                                                                                                                                                                                                                           |
| `smoke.ts`       | `bun run correo:smoke`: auth → sucursales (B) → alta de test a domicilio → rótulo (`./correo-smoke-label.pdf`, en .gitignore) → tracking → cancelar. `--no-create` hace solo auth y sucursales. En prod exige `--prod --yes-create-real-order`. Nunca imprime la API key                                                           |

## Adapter `apps/api/src/modules/shipments/carriers/correo-argentino/`

Archivos: `adapter.ts`, `request-mapper.ts` y `events.ts`.

**Capacidades**

| Capacidad                              | Valor                                          |
| -------------------------------------- | ---------------------------------------------- |
| `serviceTypes`                         | `['home_delivery','branch_pickup']`            |
| `maxPackages`                          | `1`                                            |
| `idempotentCreate`                     | `false`                                        |
| `asyncCancel`                          | `false`                                        |
| `labels`, `tracking`, `pickupBranches` | `true`                                         |
| `autoCreate`                           | `false`                                        |
| `quote`                                | `false` (pasa a `true` en el PR del cotizador) |

- `envKey` es `'CORREO_AR_MODE'`.
- Se agrega en `ADAPTERS` (`carriers/registry.ts`) y suma un `SAMPLE_PAYLOAD` al test de
  contrato.

**Bulto consolidado**

- Peso en gramos: `ceil(totalKg*1000)`.
- Si supera `CORREO_AR_MAX_WEIGHT_G` (25000), falla con 422 `CORREO_AR_TOO_HEAVY`.
- Medidas por defecto: `ceil(cbrt(volumen))`, cada una de hasta 3 dígitos.
- El admin puede editar peso y medidas en el diálogo.

**Payload**

- `sellerId: ''`. No se manda `trackingNumber`: lo genera Correo.
- `senderData` sale de las variables `CORREO_AR_SENDER_*`.
- `shippingData`:
  - nombre y email;
  - `cellphoneNumber` = `toArgentineNationalPhone` (de `shipments/phone.ts`) y
    `areaCodeCellphone: ''`;
  - la dirección;
  - `state` = letra de la provincia;
  - `zipCode` = CP de 4 dígitos.
- `parcels[0].declaredValue` = subtotal entero.
- `deliveryType` = `homeDelivery` o `agency` (con `agencyId`).
- `saleDate` = `created_at` como `YYYY-MM-DDTHH:mm:ss-03:00` (dayjs tz
  `America/Argentina/Buenos_Aires`).
- `serviceType` = `CORREO_AR_SERVICE_TYPE`, con default `CP`.
- `shipmentClientId` = `order_number`.

**Preview**

- La provincia va como `CarrierField` select, precargada con la que se resolvió. Si no se
  resolvió, queda `required` y con `error`.
- El bulto consolidado.
- Warnings por falta de peso o medidas.
- El error de peso.

**Alta, cancelación y rótulo**

- **Alta:** un 200 deja el envío en `created`, con `tracking_number`, y pasa el pedido a
  `ready_to_ship`.
- **Alta no idempotente:** el lifecycle genérico ya marca una falla transitoria como `error` +
  `CARRIER_CREATE_UNCONFIRMED`, sin volver a hacer el POST.
- **Cancelación:** el PATCH responde 200 → `cancelled`; un 400 → 422 con el mensaje de Correo
  (el envío ya fue impuesto).
- **Rótulo:** `POST /labels` con `[{sellerId:'', trackingNumber}]` y el formato
  `CORREO_AR_LABEL_FORMAT` (`10x15`). Si `result` empieza con `ERROR`, responde 502.

**Tracking**

- `quantity === 0` significa que todavía no hay eventos.
- Cada evento se pasa a `ShipmentEventInput` así:
  - `event` = `statusId`
  - `status_label` = `status`
  - `branch_name` = `facility`
  - `branch_id` = `facilityCode ?? facilityId`
- La fecha puede venir en ISO o como `DD-MM-YYYY HH:mm`. Si no trae zona horaria, se toma -03:00.

**Eventos** (tabla por `statusId` o palabra clave; `TODO(smoke)`: completar con los estados
reales):

| Evento                         | Estado del envío         | Pedido        |
| ------------------------------ | ------------------------ | ------------- |
| `PRE`, preimposición           | `created`                | —             |
| imposición, admisión, tránsito | `in_transit`             | → `shipped`   |
| en distribución                | `out_for_delivery`       | —             |
| en sucursal (si es retiro)     | `ready_for_pickup`       | —             |
| visita, no entregado           | `delivery_failed`        | —             |
| entregado                      | `delivered`              | → `delivered` |
| devolución                     | `returning` / `returned` | —             |
| `CAN`                          | `cancelled`              | —             |
| `CAU`, caducó                  | `expired`                | —             |
| otro                           | sin cambio               | solo timeline |

`expireAfterDays` = `null`: el vencimiento llega con el evento CAU.

## Env

Se definen en `env.ts` y `.env.example`. En `.env.example` van **solo placeholders**.

| Grupo                          | Variables                                                                                                                                                                                                                                                             |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Modo y credenciales            | `CORREO_AR_MODE`, `CORREO_AR_BASE_URL` (opcional; por defecto se deduce del modo), `CORREO_AR_API_KEY`, `CORREO_AR_AGREEMENT`, `CORREO_AR_SERVICE_TYPE`                                                                                                               |
| Remitente                      | `CORREO_AR_SENDER_NAME`, `CORREO_AR_SENDER_EMAIL`, `CORREO_AR_SENDER_PHONE`, `CORREO_AR_SENDER_STREET`, `CORREO_AR_SENDER_NUMBER`, `CORREO_AR_SENDER_FLOOR`, `CORREO_AR_SENDER_DEPARTMENT`, `CORREO_AR_SENDER_CITY`, `CORREO_AR_SENDER_STATE`, `CORREO_AR_SENDER_ZIP` |
| Bulto, rótulo, tracking y mock | `CORREO_AR_MAX_WEIGHT_G`, `CORREO_AR_LABEL_FORMAT`, `CORREO_AR_TRACKING_URL_TEMPLATE`, `CORREO_AR_MOCK_STEP_SECONDS`                                                                                                                                                  |

- `CORREO_AR_SENDER_STATE` lleva la letra de la provincia: `B` para Provincia de Buenos Aires, `C`
  para CABA.
- El usuario carga las credenciales de test en `apps/api/.env` (gitignored), con
  `CORREO_AR_MODE=test`.
- En prod queda `CORREO_AR_MODE=disabled` hasta que se firme el acuerdo.

## Docs y memoria

- Nuevo `docs/CORREO_ARGENTINO_INTEGRATION.md`: modos, env, flujo del admin, eventos, smoke,
  checklist y go-live. Fase 2: matriz → cotizador → checkout.
- Actualizar `docs/SHIPPING_CARRIERS.md` y `docs/API_ENDPOINTS.md`.
- Memoria: `correo-argentino-integration.md`.

## Checklist del smoke

Se corre con las credenciales de test.

- [ ] Forma de los parámetros de `GET /tracking`: body JSON o query.
- [ ] Formato de `stateId` en `/agencies`: `B` o `AR-B`.
- [ ] Formato de `zipCode`: 4 dígitos o CPA.
- [ ] Si acepta `areaCodeCellphone` vacío.
- [ ] `serviceType` válido para el acuerdo.
- [ ] Formato del TN que genera.
- [ ] Lista real de `statusId` para completar la tabla de eventos.
- [ ] Que el rótulo en base64 sea un PDF válido.

## Verificación

1. Tests: cliente HTTP con `fetchImpl` inyectado, mapper, provincias, eventos, adapter y
   contrato. Un solo proceso vitest.
2. `bun run typecheck`, `bun run lint` y `bun run build`.
3. Con `CORREO_AR_MODE=mock`:
   - flujo completo desde el admin, a domicilio y a sucursal;
   - un pedido de más de 25 kg queda bloqueado;
   - el caso de provincia sin resolver.
4. Con `CORREO_AR_MODE=test`:
   - correr `bun run correo:smoke`;
   - encender Correo en `/admin/envios` y probar un alta de test, rótulo, tracking y cancelación;
   - completar el checklist.
