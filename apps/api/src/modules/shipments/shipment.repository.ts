import type { PoolClient } from 'pg';
import { pool, query } from '../../infrastructure/database/client.js';
import { AppError } from '../../shared/middleware/error.middleware.js';
import type { ShipmentEventInput } from './event-mapping.js';
import {
  BLOCKING_SHIPMENT_STATUSES,
  TERMINAL_SHIPMENT_STATUSES,
  type BranchSnapshot,
  type CarrierCode,
  type PackageLine,
  type ServiceType,
  type Shipment,
  type ShipmentChannel,
  type ShipmentEventRow,
  type ShipmentPackage
} from './shipment.types.js';

type Queryable = Pick<typeof pool, 'query'>;

export type EventSource = 'pull' | 'push' | 'mock';

const run = (client?: PoolClient): Queryable => client ?? pool;

/** Columnas actualizables vía `updateShipment`; las JSONB se serializan explícitamente. */
const UPDATABLE_COLUMNS: ReadonlySet<string> = new Set([
  'contract',
  'channel',
  'status',
  'tracking_number',
  'group_number',
  'carrier_state',
  'destination_branch',
  'localidad',
  'packages',
  'request_payload',
  'raw_response',
  'quoted_price',
  'label_url',
  'last_event',
  'last_event_at',
  'estimated_delivery_at',
  'delivered_at',
  'cancelled_at',
  'error_message',
  'next_poll_at',
  'poll_failures'
]);
const JSONB_COLUMNS: ReadonlySet<string> = new Set([
  'destination_branch',
  'packages',
  'request_payload',
  'raw_response'
]);

const CARRIER_STATE_MAX_LENGTH = 100;

export interface InsertRequestingInput {
  orderId: string;
  carrierCode: CarrierCode;
  serviceType: ServiceType;
  contract: string | null;
  channel: ShipmentChannel | null;
  packages: ShipmentPackage[];
  destinationBranch: BranchSnapshot | null;
  localidad: string | null;
  quotedPrice: number | null;
  createdBy: string | null;
}

export async function insertRequesting(
  input: InsertRequestingInput,
  client: PoolClient
): Promise<Shipment> {
  try {
    const result = await client.query<Shipment>(
      `INSERT INTO shipments (order_id, carrier_code, service_type, contract, channel, status,
                              packages, destination_branch, localidad, quoted_price, created_by)
       VALUES ($1, $2, $3, $4, $5, 'requesting', $6, $7, $8, $9, $10)
       RETURNING *`,
      [
        input.orderId,
        input.carrierCode,
        input.serviceType,
        input.contract,
        input.channel,
        JSON.stringify(input.packages),
        input.destinationBranch ? JSON.stringify(input.destinationBranch) : null,
        input.localidad,
        input.quotedPrice,
        input.createdBy
      ]
    );
    return result.rows[0];
  } catch (err) {
    const e = err as { code?: string; constraint?: string };
    if (e.code === '23505' && e.constraint === 'idx_shipments_one_active_per_order') {
      throw new AppError('SHIPMENT_ALREADY_EXISTS', 'El pedido ya tiene un envío activo', 409);
    }
    throw err;
  }
}

/** Registro de un intento fallido (contract/channel quedan NULL: el esquema lo permite). */
export async function insertError(input: {
  orderId: string;
  carrierCode: CarrierCode;
  serviceType: ServiceType;
  message: string;
  createdBy: string | null;
}): Promise<Shipment> {
  const result = await query<Shipment>(
    `INSERT INTO shipments (order_id, carrier_code, service_type, status, error_message, created_by)
     VALUES ($1, $2, $3, 'error', $4, $5)
     RETURNING *`,
    [input.orderId, input.carrierCode, input.serviceType, input.message, input.createdBy]
  );
  return result.rows[0];
}

export async function updateShipment(
  id: string,
  patch: Partial<Shipment>,
  client?: PoolClient
): Promise<Shipment> {
  const entries = Object.entries(patch).filter(
    ([key, value]) => UPDATABLE_COLUMNS.has(key) && value !== undefined
  );
  const sets = entries.map(([key], i) => `${key} = $${i + 2}`);
  const values = entries.map(([key, value]) => {
    if (JSONB_COLUMNS.has(key) && value !== null) return JSON.stringify(value);
    // carrier_state es VARCHAR(100); los status_label de los eventos pueden ser más largos.
    if (key === 'carrier_state' && typeof value === 'string') {
      return value.slice(0, CARRIER_STATE_MAX_LENGTH);
    }
    return value;
  });
  const result = await run(client).query<Shipment>(
    `UPDATE shipments SET ${[...sets, 'updated_at = NOW()'].join(', ')}
     WHERE id = $1
     RETURNING *`,
    [id, ...values]
  );
  if (!result.rows[0]) {
    throw new AppError('SHIPMENT_NOT_FOUND', 'Envío no encontrado', 404);
  }
  return result.rows[0];
}

export async function findById(
  id: string,
  client?: PoolClient,
  forUpdate = false
): Promise<Shipment | null> {
  const result = await run(client).query<Shipment>(
    `SELECT * FROM shipments WHERE id = $1${forUpdate ? ' FOR UPDATE' : ''}`,
    [id]
  );
  return result.rows[0] ?? null;
}

export async function findBlockingByOrderId(
  orderId: string,
  client?: PoolClient
): Promise<Shipment | null> {
  const result = await run(client).query<Shipment>(
    `SELECT * FROM shipments
     WHERE order_id = $1 AND status = ANY($2)
     ORDER BY created_at DESC
     LIMIT 1`,
    [orderId, BLOCKING_SHIPMENT_STATUSES]
  );
  return result.rows[0] ?? null;
}

export async function countByOrderId(orderId: string): Promise<number> {
  const result = await query<{ n: number }>(
    'SELECT COUNT(*)::int AS n FROM shipments WHERE order_id = $1',
    [orderId]
  );
  return result.rows[0].n;
}

export async function findPackageLinesForOrder(orderId: string): Promise<PackageLine[]> {
  const result = await query<PackageLine>(
    `SELECT oi.product_id AS "productId",
            oi.product_name AS "productName",
            oi.real_quantity AS "realQuantity",
            p.weight AS "weightKg",
            p.width AS "widthCm",
            p.length AS "lengthCm",
            p.height AS "heightCm"
     FROM order_items oi
     JOIN products p ON p.id = oi.product_id
     WHERE oi.order_id = $1
     ORDER BY oi.created_at, oi.id`,
    [orderId]
  );
  return result.rows;
}

/** Tipos de cada columna del VALUES de insertEventsTx (los parámetros llegan sin tipo). */
const EVENT_COLUMN_TYPES = [
  'uuid',
  'timestamptz',
  'text',
  'text',
  'text',
  'text',
  'text',
  'text',
  'text',
  'text',
  'jsonb'
] as const;

/**
 * Inserta todos los eventos en una sola sentencia. Devuelve solo los nuevos: los duplicados
 * (índice de expresión idx_shipment_events_dedupe) se descartan con ON CONFLICT DO NOTHING.
 */
export async function insertEventsTx(
  client: PoolClient,
  shipmentId: string,
  events: ShipmentEventInput[],
  source: EventSource
): Promise<ShipmentEventRow[]> {
  if (events.length === 0) return [];
  const COLS = EVENT_COLUMN_TYPES.length;
  const placeholders = events.map((_, i) => {
    const b = i * COLS;
    return `(${EVENT_COLUMN_TYPES.map((t, j) => `$${b + j + 1}::${t}`).join(', ')})`;
  });
  const values = events.flatMap((e) => [
    shipmentId,
    e.occurredAt,
    e.cycle,
    e.event,
    e.reason,
    e.subReason,
    e.statusLabel,
    e.branchName,
    e.branchId,
    e.comment,
    e.raw === undefined || e.raw === null ? null : JSON.stringify(e.raw)
  ]);
  const result = await client.query<ShipmentEventRow>(
    `INSERT INTO shipment_events (shipment_id, occurred_at, cycle, event, reason, sub_reason,
                                  status_label, branch_name, branch_id, comment, raw, source)
     SELECT v.shipment_id, v.occurred_at, v.cycle, v.event, v.reason, v.sub_reason,
            v.status_label, v.branch_name, v.branch_id, v.comment, v.raw, $${events.length * COLS + 1}::text
     FROM (VALUES ${placeholders.join(', ')})
       AS v(shipment_id, occurred_at, cycle, event, reason, sub_reason, status_label,
            branch_name, branch_id, comment, raw)
     ON CONFLICT DO NOTHING
     RETURNING *`,
    [...values, source]
  );
  return result.rows;
}

export async function findEvents(
  shipmentId: string,
  client?: PoolClient
): Promise<ShipmentEventRow[]> {
  const result = await run(client).query<ShipmentEventRow>(
    `SELECT * FROM shipment_events
     WHERE shipment_id = $1
     ORDER BY occurred_at, created_at, id`,
    [shipmentId]
  );
  return result.rows;
}

/**
 * Reclama envíos con polling vencido de los transportistas indicados y los "alquila"
 * `leaseSeconds` (next_poll_at al futuro). FOR UPDATE SKIP LOCKED permite varias instancias.
 */
export async function claimDueForPolling(
  limit: number,
  leaseSeconds: number,
  carrierCodes: readonly CarrierCode[]
): Promise<Shipment[]> {
  if (carrierCodes.length === 0) return [];
  const result = await query<Shipment>(
    `UPDATE shipments s
     SET next_poll_at = NOW() + make_interval(secs => $2)
     WHERE s.id IN (
       SELECT id FROM shipments
       WHERE next_poll_at IS NOT NULL AND next_poll_at <= NOW()
         AND carrier_code = ANY($3)
         AND status <> ALL($4::text[])
       ORDER BY next_poll_at
       LIMIT $1
       FOR UPDATE SKIP LOCKED
     )
     RETURNING s.*`,
    [limit, leaseSeconds, carrierCodes, TERMINAL_SHIPMENT_STATUSES]
  );
  return result.rows;
}

/** El número de envío es único por transportista, no entre transportistas. */
export async function findByTrackingNumber(
  carrierCode: CarrierCode,
  n: string
): Promise<Shipment | null> {
  const result = await query<Shipment>(
    `SELECT * FROM shipments WHERE carrier_code = $1 AND tracking_number = $2
     ORDER BY created_at DESC LIMIT 1`,
    [carrierCode, n]
  );
  return result.rows[0] ?? null;
}

/** Código del carrier (shipping_carriers.code) o null si no existe. */
export async function findCarrierCode(carrierId: string): Promise<string | null> {
  const result = await query<{ code: string | null }>(
    'SELECT code FROM shipping_carriers WHERE id = $1',
    [carrierId]
  );
  return result.rows[0]?.code ?? null;
}

/**
 * Pedidos de los transportistas indicados ya pagados (processing, paid_at > 2 min atrás) sin
 * ninguna fila de envío: respaldo del auto-create por si el disparo del webhook se perdió.
 */
export async function findOrdersPendingAutoCreate(
  limit: number,
  carrierCodes: readonly CarrierCode[]
): Promise<string[]> {
  if (carrierCodes.length === 0) return [];
  const result = await query<{ id: string }>(
    `SELECT o.id
     FROM orders o
     JOIN shipping_carriers c ON c.id = o.shipping_carrier_id
     WHERE c.code = ANY($2)
       AND o.status = 'processing'
       AND o.paid_at < NOW() - interval '2 minutes'
       AND NOT EXISTS (SELECT 1 FROM shipments s WHERE s.order_id = o.id)
     ORDER BY o.paid_at
     LIMIT $1`,
    [limit, carrierCodes]
  );
  return result.rows.map((r) => r.id);
}

/** Pre-envíos (pending/created) del transportista de más de `days` días sin avanzar -> 'expired'. */
export async function expireStaleShipments(
  carrierCode: CarrierCode,
  days: number
): Promise<string[]> {
  const result = await query<{ id: string }>(
    `UPDATE shipments SET status = 'expired', updated_at = NOW()
     WHERE carrier_code = $1 AND status IN ('pending', 'created')
       AND created_at < NOW() - make_interval(days => $2)
     RETURNING id`,
    [carrierCode, days]
  );
  return result.rows.map((r) => r.id);
}
