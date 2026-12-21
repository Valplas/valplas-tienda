// Filtro único de transportistas activos. Jerarquía: entorno > admin.
//   activo = tiene adapter (integrado) && entorno encendido (<PREFIX>_MODE) && switch del admin
//   (shipping_carriers.is_active). Con el entorno apagado el admin no puede encenderlo.
// Ningún consumidor mira el entorno o is_active por su cuenta: todos pasan por acá.

import type { PoolClient } from 'pg';
import { pool } from '../../../infrastructure/database/client.js';
import { logger } from '../../../infrastructure/logger/index.js';
import { AppError } from '../../../shared/middleware/error.middleware.js';
import { TERMINAL_SHIPMENT_STATUSES, type CarrierCode } from '../shipment.types.js';
import { findCarrierAdapter, getCarrierAdapter, listCarrierAdapters } from './registry.js';
import type { CarrierAdapter, CarrierCapabilities } from './types.js';

export type CarrierInactiveReason = 'not_integrated' | 'env_disabled' | 'admin_disabled';

export interface CarrierAvailability {
  code: CarrierCode;
  name: string;
  integrated: boolean;
  envKey: string | null;
  envMode: string | null;
  envEnabled: boolean;
  adminEnabled: boolean;
  active: boolean;
  reason: CarrierInactiveReason | null;
  capabilities: CarrierCapabilities | null;
}

interface CarrierRow {
  code: string;
  name: string;
  is_active: boolean;
}

type Queryable = Pick<PoolClient, 'query'>;

function toAvailability(code: string, row: CarrierRow | null): CarrierAvailability {
  const adapter = findCarrierAdapter(code);
  const envEnabled = adapter ? adapter.envEnabled() : false;
  const adminEnabled = row?.is_active ?? false;
  const reason: CarrierInactiveReason | null = !adapter
    ? 'not_integrated'
    : !envEnabled
      ? 'env_disabled'
      : !adminEnabled
        ? 'admin_disabled'
        : null;
  return {
    code,
    name: row?.name ?? code,
    integrated: adapter !== null,
    envKey: adapter?.envKey ?? null,
    envMode: adapter ? adapter.envMode() : null,
    envEnabled,
    adminEnabled,
    active: reason === null,
    reason,
    capabilities: adapter?.capabilities ?? null
  };
}

async function loadRows(db: Queryable, codes?: string[]): Promise<CarrierRow[]> {
  const result = await db.query<CarrierRow>(
    `SELECT code, name, is_active
     FROM shipping_carriers
     WHERE deleted_at IS NULL${codes ? ' AND code = ANY($1)' : ''}
     ORDER BY name`,
    codes ? [codes] : []
  );
  return result.rows;
}

export async function resolveCarrierAvailability(
  code: string,
  db: Queryable = pool
): Promise<CarrierAvailability> {
  const [row] = await loadRows(db, [code]);
  return toAvailability(code, row ?? null);
}

/**
 * Transportistas dados de alta (no borrados) cruzados con el registry. `active: true` solo los
 * activos, `false` solo los inactivos, sin el parámetro todos. `integrated: true` solo los que
 * tienen adapter.
 */
export async function listCarriers(
  opts: { active?: boolean; integrated?: boolean } = {}
): Promise<CarrierAvailability[]> {
  const rows = await loadRows(pool);
  return rows
    .map((row) => toAvailability(row.code, row))
    .filter((c) => opts.active === undefined || c.active === opts.active)
    .filter((c) => opts.integrated === undefined || c.integrated === opts.integrated);
}

/** Nombre visible (shipping_carriers.name) o el código si la fila no existe. */
export async function getCarrierName(code: string, db: Queryable = pool): Promise<string> {
  const [row] = await loadRows(db, [code]);
  return row?.name ?? code;
}

function inactiveError(a: CarrierAvailability): AppError {
  if (a.reason === 'not_integrated') {
    return new AppError(
      'CARRIER_NOT_INTEGRATED',
      `El transportista "${a.code}" no tiene integración de envíos`,
      404
    );
  }
  const message =
    a.reason === 'env_disabled'
      ? `La integración con ${a.name} está apagada por configuración del servidor`
      : `${a.name} está deshabilitado. Encendelo desde Envíos > Integraciones de envío`;
  return new AppError('CARRIER_DISABLED', message, 409, { carrier: a.code, reason: a.reason });
}

/** Para crear envíos nuevos: entorno y admin encendidos. */
export async function assertCarrierActive(
  code: string
): Promise<{ adapter: CarrierAdapter; name: string }> {
  const a = await resolveCarrierAvailability(code);
  if (!a.active) throw inactiveError(a);
  return { adapter: getCarrierAdapter(code), name: a.name };
}

/**
 * Para operar envíos ya creados (polling, rótulo, refresh, cancelación): alcanza con el entorno.
 * Apagar el switch del admin no deja pedidos trabados.
 */
export async function assertCarrierOperable(
  code: string,
  db: Queryable = pool
): Promise<{ adapter: CarrierAdapter; name: string }> {
  const adapter = findCarrierAdapter(code);
  const name = await getCarrierName(code, db);
  if (!adapter) {
    throw inactiveError(toAvailability(code, { code, name, is_active: false }));
  }
  if (!adapter.envEnabled()) {
    throw inactiveError(toAvailability(code, { code, name, is_active: true }));
  }
  return { adapter, name };
}

/** Códigos con adapter y entorno encendido (el job solo consulta estos). */
export function envEnabledCarrierCodes(): CarrierCode[] {
  return listCarrierAdapters()
    .filter((a) => a.envEnabled())
    .map((a) => a.code);
}

export interface CarrierIntegrationView extends CarrierAvailability {
  activeShipments: number;
}

/** Integraciones para el admin: solo carriers con adapter, con sus envíos en curso (no terminales). */
export async function listIntegrations(
  opts: { active?: boolean } = {}
): Promise<CarrierIntegrationView[]> {
  const carriers = await listCarriers({ active: opts.active, integrated: true });
  if (carriers.length === 0) return [];
  const counts = await pool.query<{ carrier_code: string; n: number }>(
    `SELECT carrier_code, COUNT(*)::int AS n
     FROM shipments
     WHERE carrier_code = ANY($1) AND status <> ALL($2::text[])
     GROUP BY carrier_code`,
    [carriers.map((c) => c.code), TERMINAL_SHIPMENT_STATUSES]
  );
  const byCode = new Map(counts.rows.map((r) => [r.carrier_code, r.n]));
  return carriers.map((c) => ({ ...c, activeShipments: byCode.get(c.code) ?? 0 }));
}

/** Switch del admin. Con el entorno apagado no se puede encender (409 CARRIER_ENV_DISABLED). */
export async function setCarrierAdminEnabled(
  code: string,
  enabled: boolean,
  actorId: string | null
): Promise<CarrierAvailability> {
  const adapter = getCarrierAdapter(code);
  if (enabled && !adapter.envEnabled()) {
    throw new AppError(
      'CARRIER_ENV_DISABLED',
      `Apagado por variable de entorno (${adapter.envKey}): no se puede encender desde el admin`,
      409,
      { carrier: code, envKey: adapter.envKey }
    );
  }
  const result = await pool.query<CarrierRow & { previous: boolean }>(
    `UPDATE shipping_carriers c
     SET is_active = $2, updated_at = NOW()
     FROM (SELECT id, is_active AS previous FROM shipping_carriers
           WHERE code = $1 AND deleted_at IS NULL FOR UPDATE) prev
     WHERE c.id = prev.id
     RETURNING c.code, c.name, c.is_active, prev.previous`,
    [code, enabled]
  );
  const row = result.rows[0];
  if (!row) {
    throw new AppError('CARRIER_NOT_FOUND', `No existe el transportista "${code}"`, 404);
  }
  if (row.previous !== row.is_active) {
    logger.info('Integración de envío cambiada desde el admin', {
      carrier: code,
      enabled,
      actorId
    });
  }
  return toAvailability(code, row);
}
