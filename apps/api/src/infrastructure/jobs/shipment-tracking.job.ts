// Job de tracking de envíos tercerizados (todos los transportistas con el entorno encendido).
// Reclama los envíos con polling vencido, los consulta uno por uno vía su adapter, vence los
// pre-envíos viejos y hace de respaldo del auto-create.

import cron, { type ScheduledTask } from 'node-cron';
import { env } from '../../env.js';
import { envEnabledCarrierCodes } from '../../modules/shipments/carriers/availability.js';
import { findCarrierAdapter } from '../../modules/shipments/carriers/registry.js';
import { pollShipment } from '../../modules/shipments/shipment-lifecycle.js';
import {
  activeAutoCreateCarrierCodes,
  tryAutoCreateForOrder
} from '../../modules/shipments/shipment-auto.js';
import * as shipmentRepository from '../../modules/shipments/shipment.repository.js';
import { logger } from '../logger/index.js';

const DEFAULT_LIMIT = 50;
const DEFAULT_LEASE_SECONDS = 600;
const BACKSTOP_LIMIT = 20;
const BACKOFF_BASE_MINUTES = 15;
const BACKOFF_MAX_MINUTES = 720;
const DEFAULT_POLL_CRON = '*/15 * * * *';

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Espera tras la falla número n+1 (n = fallas previas): min(15·2^n, 720) minutos. */
export function backoffMinutes(previousFailures: number): number {
  return Math.min(BACKOFF_BASE_MINUTES * 2 ** Math.min(previousFailures, 10), BACKOFF_MAX_MINUTES);
}

/** SHIPMENTS_POLL_CRON, o ANDREANI_POLL_CRON por compatibilidad, o cada 15 minutos. */
export function shipmentsPollCron(): string {
  return env.SHIPMENTS_POLL_CRON || env.ANDREANI_POLL_CRON || DEFAULT_POLL_CRON;
}

export async function pollShipments(
  opts: { limit?: number; leaseSeconds?: number } = {}
): Promise<{ processed: number; failed: number; expired: number }> {
  const result = { processed: 0, failed: 0, expired: 0 };
  // Solo transportistas con el entorno encendido. El switch del admin no frena el polling: los
  // envíos ya creados siguen hasta cerrarse.
  const codes = envEnabledCarrierCodes();
  if (codes.length === 0) return result;

  const claimed = await shipmentRepository.claimDueForPolling(
    opts.limit ?? DEFAULT_LIMIT,
    opts.leaseSeconds ?? DEFAULT_LEASE_SECONDS,
    codes
  );

  // Secuencial: una llamada al transportista por vez, sin transacciones abiertas.
  for (const shipment of claimed) {
    try {
      const after = await pollShipment(shipment);
      result.processed++;
      // Si el propio polling sumó una falla (reintento transitorio del alta), no se pisa el contador.
      const current = after?.poll_failures ?? shipment.poll_failures;
      if (shipment.poll_failures > 0 && current <= shipment.poll_failures) {
        await shipmentRepository.updateShipment(shipment.id, { poll_failures: 0 });
      }
    } catch (error) {
      result.failed++;
      const minutes = backoffMinutes(shipment.poll_failures);
      logger.warn(
        `[shipment-tracking] Falla consultando envío ${shipment.id} (${shipment.carrier_code}, falla ${shipment.poll_failures + 1}), reintento en ${minutes} min: ${errMsg(error)}`
      );
      try {
        await shipmentRepository.updateShipment(shipment.id, {
          poll_failures: shipment.poll_failures + 1,
          next_poll_at: new Date(Date.now() + minutes * 60_000)
        });
      } catch (updateErr) {
        logger.error(
          `[shipment-tracking] No se pudo registrar el backoff del envío ${shipment.id}: ${errMsg(updateErr)}`
        );
      }
    }
  }

  for (const code of codes) {
    const days = findCarrierAdapter(code)?.expireAfterDays ?? null;
    if (days === null) continue;
    result.expired += (await shipmentRepository.expireStaleShipments(code, days)).length;
  }

  const autoCodes = await activeAutoCreateCarrierCodes();
  if (autoCodes.length > 0) {
    const orderIds = await shipmentRepository.findOrdersPendingAutoCreate(
      BACKSTOP_LIMIT,
      autoCodes
    );
    for (const orderId of orderIds) {
      try {
        await tryAutoCreateForOrder(orderId);
      } catch (error) {
        logger.error(`[shipment-tracking] Auto-create falló para ${orderId}: ${errMsg(error)}`);
      }
    }
  }

  return result;
}

let running = false;

/**
 * Programa el polling. null si ningún transportista tiene el entorno encendido o el cron es
 * inválido (encender uno requiere reiniciar el servidor: el entorno solo cambia al deployar).
 */
export function scheduleShipmentTracking(): ScheduledTask | null {
  if (envEnabledCarrierCodes().length === 0) return null;
  const pollCron = shipmentsPollCron();
  if (!cron.validate(pollCron)) {
    logger.error(
      `[shipment-tracking] Cron de tracking inválido ("${pollCron}"): job no programado`
    );
    return null;
  }

  return cron.schedule(pollCron, async () => {
    if (running) return;
    running = true;
    try {
      const r = await pollShipments();
      if (r.processed + r.failed + r.expired > 0) {
        logger.info(
          `[shipment-tracking] procesados ${r.processed}, fallidos ${r.failed}, vencidos ${r.expired}`
        );
      }
    } catch (error) {
      logger.error(`[shipment-tracking] Error durante la corrida: ${errMsg(error)}`);
    } finally {
      running = false;
    }
  });
}
