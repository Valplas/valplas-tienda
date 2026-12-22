// Eventos de Andreani: conversión de trazas (pull) y novedades (push) a eventos normalizados, y
// tabla evento -> estado de envío ("Maestro de Eventos y Estados v2").

import type { AndreaniTraceEvent } from '../../../../infrastructure/external/andreani/types.js';
import {
  parseArgentineIsoDate,
  type MappableEvent,
  type ShipmentEventInput
} from '../../event-mapping.js';
import type { ServiceType, ShipmentStatus } from '../../shipment.types.js';

export interface AndreaniPushPayload {
  IdCliente?: string;
  NumeroDeEnvio: string;
  Contrato?: string;
  Estado: string;
  FechaEstado: string;
  Motivo?: string;
  SubMotivo?: string;
  Ciclo?: string;
}

/** Andreani manda fechas sin offset (hora Argentina) o con offset explícito. */
export function parseAndreaniDate(s: string): Date {
  return parseArgentineIsoDate(s, 'Andreani');
}

const orNull = (v: string | undefined | null): string | null => (v ? v : null);

export function traceToEventInput(t: AndreaniTraceEvent): ShipmentEventInput {
  return {
    occurredAt: parseAndreaniDate(t.Fecha),
    cycle: orNull(t.Ciclo),
    event: t.Evento,
    reason: orNull(t.Motivo),
    subReason: orNull(t.Submotivo),
    statusLabel: orNull(t.Estado),
    branchName: orNull(t.Sucursal),
    branchId: orNull(t.SucursalId),
    comment: orNull(t.Comentario),
    raw: t
  };
}

export function pushToEventInput(p: AndreaniPushPayload): ShipmentEventInput {
  return {
    occurredAt: parseAndreaniDate(p.FechaEstado),
    cycle: orNull(p.Ciclo),
    event: p.Estado,
    reason: orNull(p.Motivo),
    subReason: orNull(p.SubMotivo),
    statusLabel: null,
    branchName: null,
    branchId: null,
    comment: null,
    raw: p
  };
}

// Ciclos principales (distribution, directo, resend, reenvio): todo lo que no es de devolución.
const RETURN_CYCLES: ReadonlySet<string> = new Set(['drop', 'devolucion', 'rescate']);

type Rule = (e: { cycle: string; reason: string }, serviceType: ServiceType) => ShipmentStatus;

const isReturnCycle = (cycle: string): boolean => RETURN_CYCLES.has(cycle);

const toInTransit: Rule = () => 'in_transit';

/** Reglas por nombre exacto de evento. */
const EVENT_RULES: Record<string, Rule> = {
  OrdenDeEnvioCreada: () => 'created',
  OrdenDeEnvioRechazada: () => 'rejected',
  Admision: toInTransit,
  AltaAutomatica: toInTransit,
  AltaManual: toInTransit,
  EnvioConsolidado: toInTransit,
  EnvioDespachado: toInTransit,
  RecepcionEnSucursalDestino: (_e, service) =>
    service === 'branch_pickup' ? 'ready_for_pickup' : 'in_transit',
  ComienzoCustodiaEnSucursal: () => 'ready_for_pickup',
  Distribucion: () => 'out_for_delivery',
  Visita: ({ cycle, reason }) => {
    if (reason.startsWith('entregado')) return isReturnCycle(cycle) ? 'returned' : 'delivered';
    return 'delivery_failed';
  },
  EnvioEntregado: ({ cycle }) => (isReturnCycle(cycle) ? 'returned' : 'delivered'),
  EnvioRendido: () => 'returned',
  EnvioNoEntregado: () => 'returning',
  SolicitudDeRescate: () => 'returning',
  Rescate: () => 'returning',
  Siniestro: () => 'incident',
  RoturaTotal: () => 'incident',
  EnvioAnulado: () => 'cancelled'
};

/** Reglas por prefijo (eventos con sufijo variable). */
const EVENT_PREFIX_RULES: [prefix: string, rule: Rule][] = [['ExpedicionHojaDeRuta', toInTransit]];

/** En ciclo de devolución, "en movimiento o esperando" significa que la devolución sigue en curso. */
const RETURN_CYCLE_OVERRIDDEN: ReadonlySet<ShipmentStatus> = new Set([
  'in_transit',
  'out_for_delivery',
  'ready_for_pickup',
  'delivery_failed',
  'delivered'
]);

/**
 * Estado de envío que implica un evento de Andreani, o `null` si solo va al timeline.
 * Un evento de ciclo de devolución sin regla propia implica `returning`.
 */
export function mapAndreaniEvent(
  e: Pick<MappableEvent, 'event' | 'cycle' | 'reason'>,
  serviceType: ServiceType
): ShipmentStatus | null {
  const ctx = {
    cycle: (e.cycle ?? '').trim().toLowerCase(),
    reason: (e.reason ?? '').trim().toLowerCase()
  };
  const rule =
    EVENT_RULES[e.event] ?? EVENT_PREFIX_RULES.find(([prefix]) => e.event.startsWith(prefix))?.[1];
  const returnCycle = isReturnCycle(ctx.cycle);
  if (rule) {
    const status = rule(ctx, serviceType);
    return returnCycle && RETURN_CYCLE_OVERRIDDEN.has(status) ? 'returning' : status;
  }
  return returnCycle ? 'returning' : null;
}
