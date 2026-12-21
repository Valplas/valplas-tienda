// apps/api/src/tests/shipments/carrier-contract.test.ts
//
// Contrato que cumple cada adapter registrado. Sumar un transportista al registry lo incorpora
// solo a este test: capacidades coherentes con los métodos, fila externa en shipping_carriers,
// mapeo de eventos acotado a estados válidos y alta/rótulo/eventos contra su cliente mock.

import { describe, it, expect, vi } from 'vitest';

const andreaniMock = vi.hoisted(() => ({ client: null as unknown, clock: 0 }));

vi.mock('../../infrastructure/external/andreani/index.js', () => ({
  getAndreaniClient: () => andreaniMock.client,
  isAndreaniEnabled: () => true,
  resetAndreaniClientForTests: vi.fn()
}));

import { query } from '../../infrastructure/database/client.js';
import { createMockAndreaniClient } from '../../infrastructure/external/andreani/mock-client.js';
import { listCarrierAdapters } from '../../modules/shipments/carriers/registry.js';
import type { CarrierAdapter } from '../../modules/shipments/carriers/types.js';
import type { Shipment, ShipmentStatus } from '../../modules/shipments/shipment.types.js';

andreaniMock.client = createMockAndreaniClient({ stepSeconds: 10, now: () => andreaniMock.clock });

const VALID_STATUSES: readonly ShipmentStatus[] = [
  'requesting',
  'pending',
  'created',
  'rejected',
  'in_transit',
  'out_for_delivery',
  'ready_for_pickup',
  'delivery_failed',
  'delivered',
  'returning',
  'returned',
  'incident',
  'cancelling',
  'cancelled',
  'error',
  'expired'
];

/** Payload mínimo de alta para el cliente mock de cada transportista. */
const SAMPLE_PAYLOAD: Record<string, (id: string) => unknown> = {
  andreani: (id) => ({
    contrato: 'C-HOME',
    idPedido: id,
    origen: { postal: { codigoPostal: '1000', calle: 'A', numero: '1', localidad: 'CABA' } },
    destino: { postal: { codigoPostal: '1043', calle: 'B', numero: '2', localidad: 'CABA' } },
    remitente: { nombreCompleto: 'Valplas' },
    destinatario: [{ nombreCompleto: 'Cliente' }],
    bultos: [{ kilos: 1, volumenCm: 1000, valorDeclaradoConImpuestos: 100 }]
  })
};

const adapters = listCarrierAdapters().map((a) => [a.code, a] as [string, CarrierAdapter]);

describe.each(adapters)('carrier adapter contract: %s', (code, adapter) => {
  it('has an external row in shipping_carriers', async () => {
    const r = await query<{ is_external: boolean }>(
      'SELECT is_external FROM shipping_carriers WHERE code = $1 AND deleted_at IS NULL',
      [code]
    );
    expect(r.rows[0]?.is_external).toBe(true);
  });

  it('declares an env switch and valid capabilities', () => {
    expect(adapter.envKey).toMatch(/^[A-Z][A-Z0-9_]*_MODE$/);
    expect(typeof adapter.envEnabled()).toBe('boolean');
    expect(adapter.capabilities.serviceTypes.length).toBeGreaterThan(0);
    for (const t of adapter.capabilities.serviceTypes) {
      expect(['home_delivery', 'branch_pickup']).toContain(t);
    }
    const max = adapter.capabilities.maxPackages;
    expect(max === null || (Number.isInteger(max) && max > 0)).toBe(true);
    expect(adapter.expireAfterDays === null || adapter.expireAfterDays > 0).toBe(true);
  });

  it('implements the methods its capabilities promise', () => {
    const c = adapter.capabilities;
    if (c.tracking) expect(adapter.getEvents).toBeTypeOf('function');
    if (c.asyncCancel) expect(adapter.getCancellation).toBeTypeOf('function');
    if (c.labels) expect(adapter.getLabel).toBeTypeOf('function');
    if (c.pickupBranches) expect(adapter.findPickupBranches).toBeTypeOf('function');
    if (c.pickupBranches) expect(c.serviceTypes).toContain('branch_pickup');
    if (c.idempotentCreate) expect(adapter.getOrderStatus).toBeTypeOf('function');
  });

  it('maps unknown events to null and never to an invalid status', () => {
    const e = { event: 'EventoQueNoExiste', cycle: null, reason: null, statusLabel: null };
    expect(adapter.mapEvent(e, 'home_delivery')).toBeNull();
  });

  it('builds tracking URLs as string or null and validates its config', () => {
    const url = adapter.trackingUrl('ABC123');
    expect(url === null || typeof url === 'string').toBe(true);
    const r = adapter.validateConfig(false);
    expect(Array.isArray(r.errors) && Array.isArray(r.warnings)).toBe(true);
  });

  it('round-trips create, events and label against its mock client', async () => {
    const payload = SAMPLE_PAYLOAD[code];
    expect(payload, `falta SAMPLE_PAYLOAD para ${code}`).toBeTypeOf('function');
    const outcome = await adapter.createOrder(payload(crypto.randomUUID()));
    expect(['created', 'pending', 'rejected']).toContain(outcome.status);
    expect(outcome.trackingNumber).toBeTruthy();

    const shipment = {
      id: crypto.randomUUID(),
      carrier_code: code,
      tracking_number: outcome.trackingNumber,
      group_number: outcome.groupNumber ?? null,
      contract: 'C-HOME',
      service_type: 'home_delivery'
    } as unknown as Shipment;

    if (adapter.getEvents) {
      andreaniMock.clock += 60_000;
      const events = await adapter.getEvents(shipment);
      for (const e of events) {
        expect(e.occurredAt).toBeInstanceOf(Date);
        const mapped = adapter.mapEvent(e, 'home_delivery');
        expect(mapped === null || VALID_STATUSES.includes(mapped)).toBe(true);
      }
    }
    if (adapter.capabilities.labels && adapter.getLabel) {
      const label = await adapter.getLabel(shipment);
      expect(label.data.length).toBeGreaterThan(0);
    }
  });
});
