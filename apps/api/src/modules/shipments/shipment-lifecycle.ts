// Ciclo de vida de un envío ya creado: resultado del alta, polling por estado, cancelación en
// curso y refresh manual, para cualquier transportista (vía su adapter). Ninguna transacción se
// mantiene abierta durante una llamada HTTP.

import type { PoolClient } from 'pg';
import { transaction } from '../../infrastructure/database/client.js';
import { AppError } from '../../shared/middleware/error.middleware.js';
import {
  advanceOrderTo,
  findOrderById,
  revertOrderToProcessing
} from '../orders/order.repository.js';
import { assertCarrierOperable, getCarrierName } from './carriers/availability.js';
import { getCarrierAdapter } from './carriers/registry.js';
import type { CarrierAdapter, CreateOutcome } from './carriers/types.js';
import { deriveShipmentStatus } from './event-mapping.js';
import * as shipmentRepository from './shipment.repository.js';
import { ingestEvents, nextPollDelayMinutes } from './shipment-ingest.js';
import type { Shipment, ShipmentStatus } from './shipment.types.js';

/** Un alta que sigue sin confirmarse tras este tiempo o estas fallas se da por perdida. */
const REQUESTING_GIVE_UP_MS = 24 * 60 * 60 * 1000;
const REQUESTING_GIVE_UP_FAILURES = 12;
const CREATABLE_ORDER_STATUSES = ['payment_confirmed', 'processing', 'ready_to_ship'];

export function requestingGiveUpMessage(carrierName: string): string {
  return `${carrierName} no confirmó el alta tras varios intentos; verificá en el portal de ${carrierName} antes de reintentar`;
}

/** Alta no idempotente sin respuesta: reintentar podría duplicar el envío en el correo. */
export function unconfirmedCreateMessage(carrierName: string): string {
  return `${carrierName} no confirmó el alta; verificá en el portal de ${carrierName} si el envío se generó antes de reintentar`;
}

const minutesFromNow = (m: number): Date => new Date(Date.now() + m * 60_000);

/** Error del cliente del transportista al consultar: AppError 502 para el admin. */
export function carrierUnavailableError(carrierName: string, code: string, e: unknown): AppError {
  return new AppError(
    'CARRIER_UNAVAILABLE',
    `No se pudo comunicar con ${carrierName}, probá de nuevo en unos minutos`,
    502,
    { carrier: code, message: e instanceof Error ? e.message : String(e) }
  );
}

/** Ejecuta una llamada al transportista traduciendo sus errores (los demás se relanzan). */
export async function guardedCarrierCall<T>(
  adapter: CarrierAdapter,
  carrierName: string,
  fn: () => Promise<T>
): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof AppError || !adapter.isCarrierError(e)) throw e;
    throw carrierUnavailableError(carrierName, adapter.code, e);
  }
}

/** Aplica el resultado del alta (o de consultarla) al envío (requesting|pending) y mueve el pedido. */
async function applyOutcome(
  client: PoolClient,
  s: Shipment,
  outcome: CreateOutcome
): Promise<Shipment> {
  const name = await getCarrierName(s.carrier_code, client);
  const tracking = outcome.trackingNumber ?? s.tracking_number;
  const patch: Partial<Shipment> = {
    status: outcome.status,
    tracking_number: tracking,
    group_number: outcome.groupNumber ?? s.group_number,
    label_url: outcome.labelUrl ?? s.label_url,
    carrier_state: outcome.carrierState ?? null,
    raw_response: outcome.raw,
    estimated_delivery_at: outcome.estimatedDeliveryAt,
    error_message: null,
    poll_failures: 0
  };

  if (outcome.status === 'rejected') {
    patch.next_poll_at = null;
    patch.error_message = `${name} rechazó el pre-envío (estado: ${outcome.carrierState ?? 's/d'})`;
    const updated = await shipmentRepository.updateShipment(s.id, patch, client);
    await revertOrderToProcessing(client, s.order_id, `Pre-envío ${name} rechazado`, tracking);
    return updated;
  }

  const delay = nextPollDelayMinutes(outcome.status);
  patch.next_poll_at = delay === null ? null : minutesFromNow(delay);
  const updated = await shipmentRepository.updateShipment(s.id, patch, client);
  await advanceOrderTo(
    client,
    s.order_id,
    'ready_to_ship',
    `Envío ${name} generado (${tracking ?? 's/n'})`,
    { trackingNumber: tracking ?? undefined }
  );
  return updated;
}

/** tx2 del alta (también la usa el job al reenviar un 'requesting'). Idempotente. */
export async function applyCreateResult(
  shipmentId: string,
  outcome: CreateOutcome
): Promise<Shipment> {
  return transaction(async (client) => {
    const s = await shipmentRepository.findById(shipmentId, client, true);
    if (!s) throw new AppError('SHIPMENT_NOT_FOUND', 'Envío no encontrado', 404);
    if (s.status !== 'requesting' && s.status !== 'pending') return s;
    return applyOutcome(client, s, outcome);
  });
}

/** Pasa un 'requesting' a 'error' (idempotente: si ya no está en requesting no hace nada). */
async function markRequestingError(shipmentId: string, message: string): Promise<Shipment> {
  return transaction(async (client) => {
    const fresh = await shipmentRepository.findById(shipmentId, client, true);
    if (!fresh) throw new AppError('SHIPMENT_NOT_FOUND', 'Envío no encontrado', 404);
    if (fresh.status !== 'requesting') return fresh;
    return shipmentRepository.updateShipment(
      shipmentId,
      { status: 'error', error_message: message, next_poll_at: null },
      client
    );
  });
}

/**
 * Falla del POST del alta:
 * - definitiva -> fila 'error' + AppError del adapter (422);
 * - transitoria en un alta idempotente -> queda 'requesting' y el job la reenvía;
 * - transitoria en un alta NO idempotente -> 'error' sin reintento (reenviar podría duplicarla).
 * Un error que no es del cliente del transportista se relanza (la fila queda con su lease).
 */
export async function handleCreateFailure(
  shipment: Shipment,
  e: unknown
): Promise<{ shipment: Shipment; error: AppError | null }> {
  const adapter = getCarrierAdapter(shipment.carrier_code);
  if (!adapter.isCarrierError(e)) throw e;
  const name = await getCarrierName(shipment.carrier_code);

  if (adapter.isRetryable(e)) {
    if (!adapter.capabilities.idempotentCreate) {
      const failed = await markRequestingError(shipment.id, unconfirmedCreateMessage(name));
      return {
        shipment: failed,
        error: new AppError('CARRIER_CREATE_UNCONFIRMED', unconfirmedCreateMessage(name), 502, {
          carrier: adapter.code
        })
      };
    }
    // Una creación real habría respondido al reenviar: si tras 24 h / 12 intentos sigue sin
    // confirmarse, el envío no existe en el correo y se libera el pedido (estado 'error').
    const age = Date.now() - new Date(shipment.created_at).getTime();
    if (
      shipment.status === 'requesting' &&
      (age > REQUESTING_GIVE_UP_MS || shipment.poll_failures + 1 >= REQUESTING_GIVE_UP_FAILURES)
    ) {
      const failed = await markRequestingError(shipment.id, requestingGiveUpMessage(name));
      return { shipment: failed, error: null };
    }
    const updated = await shipmentRepository.updateShipment(shipment.id, {
      next_poll_at: minutesFromNow(5),
      poll_failures: shipment.poll_failures + 1
    });
    return { shipment: updated, error: null };
  }

  const rejection = adapter.describeCreateRejection(e);
  const updated = await shipmentRepository.updateShipment(shipment.id, {
    status: 'error',
    error_message: rejection.detail,
    next_poll_at: null
  });
  return { shipment: updated, error: rejection.error };
}

async function pollRequesting(
  s: Shipment,
  adapter: CarrierAdapter,
  name: string
): Promise<Shipment> {
  if (!s.request_payload) return s;
  // Alta no idempotente: el proceso murió sin respuesta. Reenviar podría duplicar el envío.
  if (!adapter.capabilities.idempotentCreate) {
    return markRequestingError(s.id, unconfirmedCreateMessage(name));
  }
  // Si el pedido ya no está activo (cancelado, reembolsado...) no se reenvía el alta.
  const order = await findOrderById(s.order_id);
  if (!order || !CREATABLE_ORDER_STATUSES.includes(order.status)) {
    return markRequestingError(
      s.id,
      `El pedido ya no admite envío (estado: ${order?.status ?? 'inexistente'}); no se reenvió el alta a ${name}`
    );
  }
  try {
    return await applyCreateResult(s.id, await adapter.createOrder(s.request_payload));
  } catch (e) {
    return (await handleCreateFailure(s, e)).shipment;
  }
}

/**
 * El transportista no ofrece la consulta que este estado necesita: se deja de pollear (si no, el
 * claim lo volvería a tomar en cada lease para siempre).
 */
function stopPolling(s: Shipment): Promise<Shipment> {
  return shipmentRepository.updateShipment(s.id, { next_poll_at: null });
}

async function pollPending(s: Shipment, adapter: CarrierAdapter): Promise<Shipment> {
  if (!adapter.getOrderStatus) return stopPolling(s);
  if (!s.tracking_number) return s;
  const outcome = await adapter.getOrderStatus(s);
  return transaction(async (client) => {
    const fresh = await shipmentRepository.findById(s.id, client, true);
    if (!fresh || fresh.status !== 'pending') return fresh ?? s;
    return applyOutcome(client, fresh, outcome);
  });
}

async function pollTraces(s: Shipment, adapter: CarrierAdapter): Promise<Shipment> {
  if (!adapter.getEvents) return stopPolling(s);
  if (!s.tracking_number) return s;
  const events = await adapter.getEvents(s);
  await ingestEvents(s.id, events, 'pull');
  return (await shipmentRepository.findById(s.id)) ?? s;
}

async function pollCancelling(
  s: Shipment,
  adapter: CarrierAdapter,
  name: string
): Promise<Shipment> {
  if (!adapter.getCancellation) return stopPolling(s);
  if (!s.tracking_number) return s;
  const answer = await adapter.getCancellation(s);

  return transaction(async (client) => {
    const fresh = await shipmentRepository.findById(s.id, client, true);
    if (!fresh || fresh.status !== 'cancelling') return fresh ?? s;

    if (answer.state === 'accepted') {
      return markCancelled(client, fresh, name, answer.carrierState);
    }

    if (answer.state === 'rejected') {
      const events = await shipmentRepository.findEvents(s.id, client);
      const status: ShipmentStatus = deriveShipmentStatus(
        events.map((e) => ({
          event: e.event,
          cycle: e.cycle,
          reason: e.reason,
          statusLabel: e.status_label,
          occurredAt: e.occurred_at
        })),
        fresh.service_type,
        'created',
        adapter.mapEvent
      );
      const delay = nextPollDelayMinutes(status);
      return shipmentRepository.updateShipment(
        s.id,
        {
          status,
          carrier_state: answer.carrierState,
          error_message: `Cancelación rechazada: ${answer.reason ?? 'sin motivo informado'}`,
          next_poll_at: delay === null ? null : minutesFromNow(delay)
        },
        client
      );
    }

    return shipmentRepository.updateShipment(
      s.id,
      { carrier_state: answer.carrierState, next_poll_at: minutesFromNow(15) },
      client
    );
  });
}

/** Envío cancelado en el correo: cierra el envío y el pedido vuelve a 'processing'. */
export async function markCancelled(
  client: PoolClient,
  s: Shipment,
  carrierName: string,
  carrierState: string | null
): Promise<Shipment> {
  const updated = await shipmentRepository.updateShipment(
    s.id,
    {
      status: 'cancelled',
      cancelled_at: new Date(),
      carrier_state: carrierState ?? undefined,
      next_poll_at: null,
      error_message: null
    },
    client
  );
  await revertOrderToProcessing(
    client,
    s.order_id,
    `Envío ${carrierName} cancelado`,
    s.tracking_number
  );
  return updated;
}

/** Misma lógica por estado para el job de polling y el refresh manual. */
export async function pollShipment(s: Shipment): Promise<Shipment> {
  const adapter = getCarrierAdapter(s.carrier_code);
  switch (s.status) {
    case 'requesting':
      return pollRequesting(s, adapter, await getCarrierName(s.carrier_code));
    case 'pending':
      return pollPending(s, adapter);
    case 'cancelling':
      return pollCancelling(s, adapter, await getCarrierName(s.carrier_code));
    case 'created':
    case 'in_transit':
    case 'out_for_delivery':
    case 'ready_for_pickup':
    case 'delivery_failed':
    case 'returning':
    case 'incident':
      return pollTraces(s, adapter);
    default:
      return s;
  }
}

/** Refresh manual del admin: alcanza con el entorno encendido (el switch del admin no lo frena). */
export async function refreshShipment(shipmentId: string): Promise<Shipment> {
  const s = await shipmentRepository.findById(shipmentId);
  if (!s) throw new AppError('SHIPMENT_NOT_FOUND', 'Envío no encontrado', 404);
  const { adapter, name } = await assertCarrierOperable(s.carrier_code);
  return guardedCarrierCall(adapter, name, () => pollShipment(s));
}
