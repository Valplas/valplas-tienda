// apps/api/src/modules/orders/order-backorders.ts
//
// Faltantes confirmados del bot: unidades vendidas sin stock que se reponen después. El pedido
// reserva y descuenta solo lo que había; "Llegó" (panel) suma las unidades repuestas y, hasta
// entonces, el pedido no se puede preparar, enviar ni editar.

import type { PoolClient } from 'pg';
import { AppError } from '../../shared/middleware/error.middleware.js';
import { logger } from '../../infrastructure/logger/index.js';
import * as backorderRepository from './order-backorders.repository.js';
import type { PendingBackorderRow } from './order-backorders.repository.js';

const BACKORDER_PENDING_MESSAGE =
  'El pedido tiene faltantes sin reponer. Marcá "Llegó" cuando entre la mercadería.';

/**
 * 409 BACKORDER_PENDING si el pedido tiene faltantes sin reponer. Un chequeo previo alcanza: los
 * faltantes solo se crean con el pedido y después únicamente pasan a repuestos.
 */
export async function assertNoPendingBackorders(
  orderId: string,
  message: string = BACKORDER_PENDING_MESSAGE,
  client?: PoolClient
): Promise<void> {
  const pending = await backorderRepository.findPendingByOrder(orderId, client);
  if (pending.length > 0) {
    throw new AppError('BACKORDER_PENDING', message, 409, { pending });
  }
}

/** Faltantes sin reponer de un pedido (para el motivo del bloqueo en la vista previa de envío). */
export async function findPendingBackorders(orderId: string) {
  return backorderRepository.findPendingByOrder(orderId);
}

export interface MarkArrivedInput {
  /** Unidades que entraron y se suman al stock antes de reponer (0 si ya se cargaron). */
  received_units?: number;
}

export async function markBackorderArrived(
  orderId: string,
  productId: string,
  input: MarkArrivedInput,
  adminId: string
) {
  const receivedUnits = input.received_units ?? 0;
  const result = await backorderRepository.markArrived(orderId, productId, receivedUnits, adminId);

  switch (result.kind) {
    case 'order_not_found':
      throw new AppError('ORDER_NOT_FOUND', 'Orden no encontrada', 404);
    case 'order_not_active':
      throw new AppError(
        'ORDER_NOT_ACTIVE',
        'El pedido está cancelado o cerrado: no hay faltantes para reponer',
        409,
        { status: result.status }
      );
    case 'not_found':
      throw new AppError(
        'BACKORDER_NOT_FOUND',
        'El pedido no tiene faltantes de ese producto',
        404
      );
    case 'already_arrived':
      throw new AppError(
        'BACKORDER_ALREADY_ARRIVED',
        'El faltante de ese producto ya se marcó como llegado',
        409
      );
    case 'insufficient_stock':
      throw new AppError(
        'INSUFFICIENT_STOCK',
        `No alcanza el stock de ${result.product_name} para reponer ${result.pending} u. ` +
          `(disponible: ${result.available}). Cargá primero el stock que llegó.`,
        409,
        { product_id: productId, available: result.available, requested: result.pending }
      );
    case 'ok':
      logger.info(
        `[backorders] ${result.order_number}: llegó el faltante de ${result.units} u. de ` +
          `${result.product_name} (stock cargado: ${result.received_units} u.)`,
        { orderId, productId, adminId }
      );
      return {
        order_id: orderId,
        order_number: result.order_number,
        product_id: productId,
        product_name: result.product_name,
        units: result.units,
        received_units: result.received_units
      };
  }
}

export async function listPendingBackorders(params: {
  page: number;
  limit: number;
}): Promise<{ items: PendingBackorderRow[]; total: number }> {
  const { rows, total } = await backorderRepository.findPending({
    limit: params.limit,
    offset: (params.page - 1) * params.limit
  });
  return { items: rows, total };
}
