import { logger } from '../../infrastructure/logger/index.js';
import { findOrderById } from '../orders/order.repository.js';
import { listCarriers, resolveCarrierAvailability } from './carriers/availability.js';
import { findCarrierAdapter, listCarrierAdapters } from './carriers/registry.js';
import { createForOrder } from './shipment.domain.js';
import * as shipmentRepository from './shipment.repository.js';

/** Transportistas con auto-create encendido por entorno (ej. ANDREANI_AUTO_CREATE_SHIPMENT). */
export function autoCreateCarrierCodes(): string[] {
  return listCarrierAdapters()
    .filter((a) => a.capabilities.autoCreate && a.envEnabled() && a.autoCreateEnabled())
    .map((a) => a.code);
}

/**
 * Igual que `autoCreateCarrierCodes` pero además activos (switch del admin encendido). Lo usa el
 * respaldo del job: sin este filtro, los pedidos de un transportista apagado por el admin se
 * reclamarían en cada tick (se saltean sin dejar fila) y podrían tapar a los de otro.
 */
export async function activeAutoCreateCarrierCodes(): Promise<string[]> {
  const codes = autoCreateCarrierCodes();
  if (codes.length === 0) return [];
  const active = new Set((await listCarriers({ active: true })).map((c) => c.code));
  return codes.filter((c) => active.has(c));
}

/**
 * Crea el envío de un pedido recién pagado si su transportista tiene auto-create encendido y
 * está activo (entorno + admin). Nunca lanza por fallas de negocio: un intento fallido deja una
 * fila 'error' (created_by null), que además evita que el respaldo del job lo reintente en bucle.
 */
export async function tryAutoCreateForOrder(
  orderId: string
): Promise<'created' | 'skipped' | 'failed'> {
  const order = await findOrderById(orderId);
  if (!order || order.status !== 'processing' || !order.shipping_carrier_id) return 'skipped';

  const code = await shipmentRepository.findCarrierCode(order.shipping_carrier_id);
  const adapter = code ? findCarrierAdapter(code) : null;
  if (
    !code ||
    !adapter ||
    !adapter.capabilities.autoCreate ||
    !adapter.envEnabled() ||
    !adapter.autoCreateEnabled()
  ) {
    return 'skipped';
  }
  if (!(await resolveCarrierAvailability(code)).active) return 'skipped';

  if ((await shipmentRepository.countByOrderId(orderId)) > 0) return 'skipped';

  try {
    await createForOrder(
      orderId,
      { carrier: code, serviceType: order.shipping_method, branchId: order.pickup_branch?.id },
      null
    );
    return 'created';
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn(
      `[shipment-auto] No se pudo crear el envío ${code} del pedido ${orderId}: ${message}`
    );
    try {
      // createForOrder puede haber dejado ya una fila (error del correo, requesting en curso,
      // o la del create concurrente ganador): solo se registra el error si no hay ninguna.
      if ((await shipmentRepository.countByOrderId(orderId)) === 0) {
        await shipmentRepository.insertError({
          orderId,
          carrierCode: code,
          serviceType: order.shipping_method,
          message,
          createdBy: null
        });
      }
    } catch (insertErr) {
      logger.error(
        `[shipment-auto] No se pudo registrar el error del pedido ${orderId}: ${insertErr instanceof Error ? insertErr.message : String(insertErr)}`
      );
    }
    return 'failed';
  }
}
