// apps/api/src/modules/orders/order-backorders.repository.ts
//
// Faltantes confirmados del bot (order_items.backorder_units, migración 067). Los triggers de
// stock manejan solo las unidades en stock de cada línea; las de backorder se suman al pedido
// recién cuando el admin marca "Llegó".

import type { PoolClient } from 'pg';
import { query, transaction } from '../../infrastructure/database/client.js';
import type { OrderStatus } from './order.types.js';

/** Pedidos terminales: ya no reservan ni descuentan stock, no se les repone nada. */
export const BACKORDER_INACTIVE_STATUSES: readonly OrderStatus[] = [
  'cancelled',
  'failed',
  'refunded'
];

export interface PendingBackorderLine {
  product_id: string;
  product_name: string;
  units: number;
}

/** Faltantes sin reponer de un pedido, por producto. */
export async function findPendingByOrder(
  orderId: string,
  client?: PoolClient
): Promise<PendingBackorderLine[]> {
  const sql = `SELECT product_id, MAX(product_name) AS product_name,
                      SUM(backorder_units)::int AS units
               FROM order_items
               WHERE order_id = $1 AND backorder_units > 0 AND backorder_arrived_at IS NULL
               GROUP BY product_id
               ORDER BY MAX(product_name)`;
  const result = client
    ? await client.query<PendingBackorderLine>(sql, [orderId])
    : await query<PendingBackorderLine>(sql, [orderId]);
  return result.rows;
}

export type MarkArrivedResult =
  | {
      kind: 'ok';
      order_number: string;
      status: OrderStatus;
      product_name: string;
      units: number;
      received_units: number;
    }
  | { kind: 'order_not_found' }
  | { kind: 'order_not_active'; status: OrderStatus }
  | { kind: 'not_found' }
  | { kind: 'already_arrived' }
  | { kind: 'insufficient_stock'; product_name: string; available: number; pending: number };

/**
 * "Llegó": suma al pedido las unidades a reponer de un producto, en una transacción.
 * - `receivedUnits` > 0 entra primero al stock (la mercadería que llegó).
 * - Pago pendiente: se reservan (el trigger de pago las descuenta junto con el resto).
 * - Pago confirmado en adelante: se descuentan del stock.
 * Bloquea el pedido y luego el producto, en el mismo orden que los triggers de stock, así no
 * se cruza con un cambio de estado concurrente. Sin stock suficiente no escribe nada.
 */
export async function markArrived(
  orderId: string,
  productId: string,
  receivedUnits: number,
  adminId: string
): Promise<MarkArrivedResult> {
  return transaction(async (client) => {
    const orderResult = await client.query<{ status: OrderStatus; order_number: string }>(
      'SELECT status, order_number FROM orders WHERE id = $1 FOR UPDATE',
      [orderId]
    );
    const order = orderResult.rows[0];
    if (!order) return { kind: 'order_not_found' };
    if (BACKORDER_INACTIVE_STATUSES.includes(order.status)) {
      return { kind: 'order_not_active', status: order.status };
    }

    const linesResult = await client.query<{
      id: string;
      product_name: string;
      backorder_units: number;
      arrived: boolean;
    }>(
      `SELECT id, product_name, backorder_units, backorder_arrived_at IS NOT NULL AS arrived
       FROM order_items
       WHERE order_id = $1 AND product_id = $2 AND backorder_units > 0
       FOR UPDATE`,
      [orderId, productId]
    );
    if (linesResult.rows.length === 0) return { kind: 'not_found' };
    const pendingLines = linesResult.rows.filter((line) => !line.arrived);
    if (pendingLines.length === 0) return { kind: 'already_arrived' };

    const productName = pendingLines[0].product_name;
    const pending = pendingLines.reduce((sum, line) => sum + line.backorder_units, 0);

    const productResult = await client.query<{ stock: number; reserved_stock: number }>(
      'SELECT stock, reserved_stock FROM products WHERE id = $1 FOR UPDATE',
      [productId]
    );
    const product = productResult.rows[0];
    const available = product.stock + receivedUnits - product.reserved_stock;
    if (available < pending) {
      return { kind: 'insufficient_stock', product_name: productName, available, pending };
    }

    if (order.status === 'pending_payment') {
      await client.query(
        `UPDATE products SET stock = stock + $2, reserved_stock = reserved_stock + $3
         WHERE id = $1`,
        [productId, receivedUnits, pending]
      );
    } else {
      await client.query('UPDATE products SET stock = stock + $2 - $3 WHERE id = $1', [
        productId,
        receivedUnits,
        pending
      ]);
    }

    await client.query(
      `UPDATE order_items SET backorder_arrived_at = NOW(), backorder_arrived_by = $2
       WHERE id = ANY($1::uuid[])`,
      [pendingLines.map((line) => line.id), adminId]
    );

    const note =
      `Llegó el faltante: ${pending} u. de ${productName}` +
      (receivedUnits > 0 ? ` (se cargaron ${receivedUnits} u. al stock)` : '');
    await client.query(
      `INSERT INTO order_status_history (order_id, status, notes, changed_by)
       VALUES ($1, $2, $3, $4)`,
      [orderId, order.status, note, adminId]
    );

    return {
      kind: 'ok',
      order_number: order.order_number,
      status: order.status,
      product_name: productName,
      units: pending,
      received_units: receivedUnits
    };
  });
}

export interface PendingBackorderRow {
  order_id: string;
  order_number: string;
  order_status: OrderStatus;
  order_created_at: Date;
  customer_first_name: string | null;
  customer_last_name: string | null;
  customer_phone: string | null;
  product_id: string;
  product_name: string;
  product_sku: string;
  units: number;
  /** Disponible hoy (stock - reservado): si alcanza, ya se puede marcar "Llegó". */
  available_stock: number;
}

const PENDING_WHERE = `oi.backorder_units > 0 AND oi.backorder_arrived_at IS NULL
  AND o.status <> ALL($1::order_status[])`;

/** Faltantes pendientes de pedidos activos, una fila por (pedido, producto), el más viejo primero. */
export async function findPending(params: {
  limit: number;
  offset: number;
}): Promise<{ rows: PendingBackorderRow[]; total: number }> {
  const inactive = [...BACKORDER_INACTIVE_STATUSES];
  const [rowsResult, countResult] = await Promise.all([
    query<PendingBackorderRow>(
      `SELECT o.id AS order_id, o.order_number, o.status AS order_status,
              o.created_at AS order_created_at,
              u.first_name AS customer_first_name, u.last_name AS customer_last_name,
              u.phone AS customer_phone,
              oi.product_id, MAX(oi.product_name) AS product_name,
              MAX(oi.product_sku) AS product_sku,
              SUM(oi.backorder_units)::int AS units,
              (p.stock - p.reserved_stock)::int AS available_stock
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
       JOIN products p ON p.id = oi.product_id
       LEFT JOIN users u ON u.id = o.user_id
       WHERE ${PENDING_WHERE}
       GROUP BY o.id, u.id, oi.product_id, p.id
       ORDER BY o.created_at, MAX(oi.product_name)
       LIMIT $2 OFFSET $3`,
      [inactive, params.limit, params.offset]
    ),
    query<{ total: number }>(
      `SELECT COUNT(*)::int AS total FROM (
         SELECT 1 FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
         WHERE ${PENDING_WHERE}
         GROUP BY oi.order_id, oi.product_id
       ) pending`,
      [inactive]
    )
  ]);
  return { rows: rowsResult.rows, total: countResult.rows[0]?.total ?? 0 };
}
