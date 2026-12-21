# Transportistas integrados (envíos tercerizados)

El módulo `apps/api/src/modules/shipments/` genera, sigue y cancela envíos con transportistas externos
(hoy Andreani; Correo Argentino en camino). El dominio, el ciclo de vida, el job de tracking, las rutas y la UI
del backoffice **no conocen a ningún transportista en particular**: hablan con la interfaz `CarrierAdapter`.
Sumar uno nuevo es agregar un adapter, no tocar el módulo.

> El checkout web (flete propio por km) no usa esta capa. Los transportistas con `is_external = true`
> nunca se ofrecen en el checkout ni salen en el endpoint público `GET /api/shipping/carriers`.

## 1. Piezas

| Archivo                                        | Qué hace                                                                                   |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `carriers/types.ts`                            | `CarrierAdapter`, `CarrierCapabilities`, `CarrierField` y los tipos de contexto/resultado  |
| `carriers/registry.ts`                         | Lista `ADAPTERS`. `getCarrierAdapter(code)` → adapter o 404 `CARRIER_NOT_INTEGRATED`       |
| `carriers/availability.ts`                     | Filtro único de activos (entorno + switch del admin), integraciones y switch del admin     |
| `carriers/<carrier>/adapter.ts`                | Implementación del transportista (preview, alta, eventos, cancelación, rótulo, sucursales) |
| `infrastructure/external/<carrier>/`           | Cliente HTTP, mock, config y validación del transportista                                  |
| `infrastructure/jobs/shipment-tracking.job.ts` | Polling compartido (`SHIPMENTS_POLL_CRON`), vencimientos y backstop del auto-create        |

El nombre visible sale de `shipping_carriers.name` (lo puede renombrar el admin); el adapter solo aporta el código.
`shipments.carrier_code` no tiene default y tiene FK a `shipping_carriers(code)` (migración 065): cada alta escribe
el código explícito.

## 2. Activo = entorno > switch del admin

```
active = integrated && envEnabled && adminEnabled
```

| Campo          | De dónde sale                                               |
| -------------- | ----------------------------------------------------------- |
| `integrated`   | Hay adapter en `ADAPTERS`                                   |
| `envEnabled`   | `adapter.envEnabled()`: su `<PREFIX>_MODE` no es `disabled` |
| `adminEnabled` | `shipping_carriers.is_active` (switch de `/admin/envios`)   |

`reason` (prioridad): `not_integrated` > `env_disabled` > `admin_disabled`.

| Acción                                            | Exige                                              | Error                                                 |
| ------------------------------------------------- | -------------------------------------------------- | ----------------------------------------------------- |
| Preview, alta, búsqueda de sucursales             | `active` (`assertCarrierActive`)                   | 409 `CARRIER_DISABLED` / 404 `CARRIER_NOT_INTEGRATED` |
| Refresh, rótulo, cancelar                         | Solo entorno (`assertCarrierOperable`)             | 409 `CARRIER_DISABLED` (`env_disabled`)               |
| Descartar (solo local, no llama al transportista) | Nada                                               | —                                                     |
| Polling del job                                   | Entorno (`envEnabledCarrierCodes()`)               | —                                                     |
| Auto-create al confirmarse el pago                | `capabilities.autoCreate` + flag propio + `active` | —                                                     |
| Encender desde el admin                           | Entorno encendido                                  | 409 `CARRIER_ENV_DISABLED`                            |

Apagar desde el admin **no** corta los envíos ya creados: siguen su tracking hasta terminar.

## 3. Capacidades

La UI se arma con `capabilities`, nunca preguntando por el código:

| Capacidad          | Efecto                                                                                                                                            |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `serviceTypes`     | Modalidades del diálogo (`home_delivery`, `branch_pickup`); otra → 422 `SHIPMENT_SERVICE_UNSUPPORTED`                                             |
| `maxPackages`      | Tope de bultos (`null` = sin tope); excederlo → 422 `SHIPMENT_TOO_MANY_PACKAGES`                                                                  |
| `idempotentCreate` | `false`: una falla transitoria en el alta pasa a `error` (502 `CARRIER_CREATE_UNCONFIRMED`) y **no se reintenta**; hay que verificar en el portal |
| `asyncCancel`      | `true`: `cancel()` devuelve `cancelling` y el job consulta `getCancellation`. `false`: `cancelled` en el acto y el pedido vuelve a `processing`   |
| `labels`           | Botón "Descargar etiqueta" (`getLabel`); sin él → 409 `SHIPMENT_LABEL_UNSUPPORTED`                                                                |
| `tracking`         | El job consulta `getEvents`                                                                                                                       |
| `pickupBranches`   | Buscador de sucursales (`findPickupBranches`); sin él → 409 `SHIPMENT_BRANCHES_UNSUPPORTED`                                                       |
| `autoCreate`       | Puede crearse solo al confirmarse el pago                                                                                                         |
| `quote`            | Reservado para el cotizador del checkout                                                                                                          |

Los datos propios del transportista (contrato y localidad de Andreani, provincia de Correo...) viajan como
`preview.fields: CarrierField[]` (`info` = solo lectura, `text`, `select`). El diálogo los renderiza en forma genérica
y vuelven en el alta como `carrier_fields: Record<string, string>`; los valida el adapter.

## 4. Cómo sumar un transportista

1. **Cliente** en `apps/api/src/infrastructure/external/<carrier>/`: `config.ts` (modo `disabled|mock|test|prod` y
   validación), `errors.ts`, `http-client.ts`, `mock-client.ts` (prohibido en producción), `index.ts` con
   `get<Carrier>Client()` como único punto de mock, y un `smoke.ts`.
2. **Adapter** en `modules/shipments/carriers/<carrier>/adapter.ts` implementando `CarrierAdapter`, con su
   `request-mapper.ts` y `events.ts` (tabla evento → estado del envío / efecto en el pedido, vía `MappableEvent`).
3. **Registry**: agregarlo a `ADAPTERS` en `carriers/registry.ts`. `validateAllCarrierConfigs()` lo valida al arrancar.
4. **Fila** en `shipping_carriers` por migración nueva (`is_external = true`, `is_active = false` para que arranque apagado).
5. **Env** `<PREFIX>_MODE` y demás en `env.ts` + `.env.example` (solo placeholders; nunca credenciales).
6. **Tests**: agregar su `SAMPLE_PAYLOAD` y mock en `tests/shipments/carrier-contract.test.ts` (corre el contrato
   para cada adapter registrado) y los tests propios del cliente, mapper y eventos.
7. **Encender**: modo en el entorno y switch en `/admin/envios` → "Integraciones de envío".

El flete propio (`flete_valplas`) es un `carrier_code` válido en `shipments`, pero hoy no tiene adapter: reparte con su
propio flujo de pedidos.
