// Eventos de envío normalizados y derivación de estado, comunes a todos los transportistas.
// La tabla evento -> estado de cada transportista vive en su adapter (`carriers/<code>/events.ts`).

import type { ServiceType, ShipmentStatus } from './shipment.types.js';

/** Evento normalizado (pull, push o mock) listo para guardar en `shipment_events`. */
export interface ShipmentEventInput {
  occurredAt: Date;
  cycle: string | null;
  event: string;
  reason: string | null;
  subReason: string | null;
  statusLabel: string | null;
  branchName: string | null;
  branchId: string | null;
  comment: string | null;
  raw: unknown;
}

/** Lo que una regla de mapeo puede mirar de un evento. */
export type MappableEvent = Pick<ShipmentEventInput, 'event' | 'cycle' | 'reason'> & {
  statusLabel?: string | null;
};

/** Estado de envío que implica un evento, o `null` si el evento solo va al timeline. */
export type EventMapper = (e: MappableEvent, serviceType: ServiceType) => ShipmentStatus | null;

/** Estados de los que un evento posterior no puede sacar al envío. */
const STICKY_STATUSES: ReadonlySet<ShipmentStatus> = new Set([
  'delivered',
  'returned',
  'cancelled'
]);

/** Recorre el historial en orden cronológico aplicando el mapper del transportista. */
export function deriveShipmentStatus(
  events: (MappableEvent & Pick<ShipmentEventInput, 'occurredAt'>)[],
  serviceType: ServiceType,
  fallback: ShipmentStatus,
  mapEvent: EventMapper
): ShipmentStatus {
  const sorted = [...events].sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
  let status = fallback;
  for (const e of sorted) {
    if (STICKY_STATUSES.has(status)) break;
    const mapped = mapEvent(e, serviceType);
    if (mapped) status = mapped;
  }
  return status;
}

const ORDER_TARGETS: Partial<Record<ShipmentStatus, 'ready_to_ship' | 'shipped' | 'delivered'>> = {
  created: 'ready_to_ship',
  in_transit: 'shipped',
  out_for_delivery: 'shipped',
  ready_for_pickup: 'shipped',
  delivery_failed: 'shipped',
  returning: 'shipped',
  incident: 'shipped',
  delivered: 'delivered'
};

export function orderTargetFor(
  status: ShipmentStatus
): 'ready_to_ship' | 'shipped' | 'delivered' | null {
  return ORDER_TARGETS[status] ?? null;
}

const OFFSET_RE = /(Z|[+-]\d{2}:?\d{2})$/i;

/**
 * Fecha ISO de un transportista argentino: sin offset se asume hora Argentina (-03:00).
 * Determinístico: la ingesta deduplica por `occurred_at`.
 */
export function parseArgentineIsoDate(s: string, carrierName = 'el transportista'): Date {
  const input = (s ?? '').trim();
  // Normaliza la fracción de segundos a 3 dígitos (algunos mandan 7).
  const normalized = input.replace(
    /\.(\d+)/,
    (_m, frac: string) => `.${frac.slice(0, 3).padEnd(3, '0')}`
  );
  const withOffset = OFFSET_RE.test(normalized) ? normalized : `${normalized}-03:00`;
  const date = new Date(withOffset);
  if (!/^\d{4}-\d{2}-\d{2}T/.test(input) || Number.isNaN(date.getTime())) {
    throw new Error(`Fecha de ${carrierName} inválida: "${s}"`);
  }
  return date;
}
