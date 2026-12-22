// apps/api/src/tests/shipments/carriers.test.ts
//
// Abstracción de transportistas: filtro de activos (entorno > admin) y ciclo de vida genérico
// con un adapter falso registrado en el registry (alta NO idempotente, cancelación síncrona,
// sin rótulo). DB real; el transportista falso tiene su propia fila `vitest-*` en
// shipping_carriers (la limpia el setup global).

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { query } from '../../infrastructure/database/client.js';
import { AppError } from '../../shared/middleware/error.middleware.js';
import { createTestUser, createRawOrder, uniqueSuffix } from '../helpers.js';
import * as domain from '../../modules/shipments/shipment.domain.js';
import { pollShipment } from '../../modules/shipments/shipment-lifecycle.js';
import { unconfirmedCreateMessage } from '../../modules/shipments/shipment-lifecycle.js';
import {
  assertCarrierActive,
  envEnabledCarrierCodes,
  listCarriers,
  listIntegrations,
  resolveCarrierAvailability,
  setCarrierAdminEnabled
} from '../../modules/shipments/carriers/availability.js';
import { registerCarrierAdapterForTests } from '../../modules/shipments/carriers/registry.js';
import type { CarrierAdapter } from '../../modules/shipments/carriers/types.js';
import type { Shipment } from '../../modules/shipments/shipment.types.js';

class FakeCarrierError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean
  ) {
    super(message);
  }
}

const env = { enabled: true };

function fakeAdapter(code: string) {
  const createOrder = vi.fn<CarrierAdapter['createOrder']>();
  const getEvents = vi.fn<NonNullable<CarrierAdapter['getEvents']>>();
  const cancel = vi.fn<CarrierAdapter['cancel']>();
  const adapter: CarrierAdapter = {
    code,
    envKey: 'FAKE_MODE',
    envMode: () => (env.enabled ? 'mock' : 'disabled'),
    envEnabled: () => env.enabled,
    capabilities: {
      serviceTypes: ['home_delivery'],
      maxPackages: 1,
      idempotentCreate: false,
      asyncCancel: false,
      labels: false,
      tracking: true,
      pickupBranches: false,
      autoCreate: false,
      quote: false
    },
    async preview(ctx) {
      return {
        packages: [{ kilos: 1, volumeCm3: 1000, declaredValue: ctx.subtotal }],
        totalKg: 1,
        totalVolumeCm3: 1000,
        destinationBranch: null,
        fields: [{ key: 'state', label: 'Provincia', type: 'select', value: 'B' }],
        warnings: [],
        errors: []
      };
    },
    async prepareCreate(ctx) {
      return {
        contract: null,
        channel: null,
        packages: [{ kilos: 1, volumeCm3: 1000, declaredValue: ctx.subtotal }],
        destinationBranch: null,
        localidad: null,
        buildRequest: (shipmentId) => ({ shipmentId, state: ctx.fields.state ?? null })
      };
    },
    createOrder,
    getEvents,
    mapEvent: (e) =>
      e.event === 'ENTREGADO' ? 'delivered' : e.event === 'EN_CAMINO' ? 'in_transit' : null,
    cancel,
    isCarrierError: (e) => e instanceof FakeCarrierError,
    isRetryable: (e) => e instanceof FakeCarrierError && e.retryable,
    describeCreateRejection: (e) => ({
      detail: (e as Error).message,
      error: new AppError('FAKE_VALIDATION', `Fake rechazó el envío: ${(e as Error).message}`, 422)
    }),
    describeCancelRejection: (e) => `Fake no permite cancelar: ${(e as Error).message}`,
    trackingUrl: (tn) => `https://fake.test/${tn}`,
    expireAfterDays: null,
    autoCreateEnabled: () => false,
    validateConfig: () => ({ errors: [], warnings: [] })
  };
  return { adapter, createOrder, getEvents, cancel };
}

let code: string;
let fake: ReturnType<typeof fakeAdapter>;
let unregister: () => void;

async function insertCarrier(c: string, active: boolean) {
  await query(
    `INSERT INTO shipping_carriers (name, code, is_active, is_external)
     VALUES ($1, $2, $3, true)`,
    [`Fake ${c}`, c, active]
  );
}

async function processingOrder() {
  const user = await createTestUser();
  const orderId = await createRawOrder(user.id);
  await query("UPDATE orders SET status = 'processing' WHERE id = $1", [orderId]);
  return orderId;
}

async function orderStatus(orderId: string) {
  return (await query<{ status: string }>('SELECT status FROM orders WHERE id = $1', [orderId]))
    .rows[0].status;
}

beforeEach(async () => {
  env.enabled = true;
  code = `vitest-${uniqueSuffix()}`;
  await insertCarrier(code, true);
  fake = fakeAdapter(code);
  unregister = registerCarrierAdapterForTests(fake.adapter);
  fake.createOrder.mockResolvedValue({
    status: 'created',
    trackingNumber: 'FAKE-1',
    carrierState: 'PRE',
    raw: { ok: true }
  });
  fake.getEvents.mockResolvedValue([]);
  fake.cancel.mockResolvedValue('cancelled');
});

afterEach(() => {
  unregister();
});

describe('availability: env > admin', () => {
  it.each([
    [true, true, true, null],
    [true, false, false, 'admin_disabled'],
    [false, true, false, 'env_disabled'],
    [false, false, false, 'env_disabled']
  ] as const)('env %s + admin %s -> active %s (%s)', async (envOn, adminOn, active, reason) => {
    env.enabled = envOn;
    await query('UPDATE shipping_carriers SET is_active = $2 WHERE code = $1', [code, adminOn]);
    const a = await resolveCarrierAvailability(code);
    expect(a).toMatchObject({
      code,
      name: `Fake ${code}`,
      integrated: true,
      envEnabled: envOn,
      adminEnabled: adminOn,
      active,
      reason
    });
  });

  it('a carrier without adapter is never active (not_integrated)', async () => {
    const a = await resolveCarrierAvailability('flete_valplas');
    expect(a).toMatchObject({ integrated: false, active: false, reason: 'not_integrated' });
    await expect(assertCarrierActive('flete_valplas')).rejects.toMatchObject({
      code: 'CARRIER_NOT_INTEGRATED',
      statusCode: 404
    });
  });

  it('listCarriers filters by active true / false / all', async () => {
    const inactive = `vitest-${uniqueSuffix()}`;
    await insertCarrier(inactive, false);
    const all = (await listCarriers()).map((c) => c.code);
    expect(all).toEqual(expect.arrayContaining([code, inactive, 'flete_valplas']));
    const active = (await listCarriers({ active: true })).map((c) => c.code);
    expect(active).toContain(code);
    expect(active).not.toContain(inactive);
    expect(active).not.toContain('flete_valplas');
    const off = (await listCarriers({ active: false })).map((c) => c.code);
    expect(off).toEqual(expect.arrayContaining([inactive, 'flete_valplas']));
    expect(off).not.toContain(code);
  });

  it('soft-deleted carriers are not listed', async () => {
    await query('UPDATE shipping_carriers SET deleted_at = NOW() WHERE code = $1', [code]);
    expect((await listCarriers()).map((c) => c.code)).not.toContain(code);
  });

  it('envEnabledCarrierCodes only lists carriers with the env on', () => {
    expect(envEnabledCarrierCodes()).toContain(code);
    env.enabled = false;
    expect(envEnabledCarrierCodes()).not.toContain(code);
  });

  it('setCarrierAdminEnabled: cannot turn on with the env off; can turn off', async () => {
    env.enabled = false;
    await expect(setCarrierAdminEnabled(code, true, null)).rejects.toMatchObject({
      code: 'CARRIER_ENV_DISABLED',
      statusCode: 409
    });
    const off = await setCarrierAdminEnabled(code, false, null);
    expect(off).toMatchObject({ adminEnabled: false, active: false, reason: 'env_disabled' });
    env.enabled = true;
    const on = await setCarrierAdminEnabled(code, true, null);
    expect(on).toMatchObject({ adminEnabled: true, active: true, reason: null });
  });

  it('listIntegrations counts in-flight shipments per carrier (not delivered ones)', async () => {
    const orderId = await processingOrder();
    const s = await domain.createForOrder(
      orderId,
      { carrier: code, serviceType: 'home_delivery' },
      null
    );
    const mine = (await listIntegrations()).find((c) => c.code === code);
    expect(mine?.activeShipments).toBe(1);
    await query("UPDATE shipments SET status = 'delivered' WHERE id = $1", [s.id]);
    const after = (await listIntegrations()).find((c) => c.code === code);
    expect(after?.activeShipments).toBe(0);
  });
});

describe('generic lifecycle with a non-idempotent carrier', () => {
  it('creates with carrier_code, payload from the adapter and moves the order', async () => {
    const orderId = await processingOrder();
    const s = await domain.createForOrder(
      orderId,
      { carrier: code, serviceType: 'home_delivery', fields: { state: 'C' } },
      null
    );
    expect(s).toMatchObject({
      carrier_code: code,
      status: 'created',
      tracking_number: 'FAKE-1',
      carrier_state: 'PRE'
    });
    expect(s.request_payload).toEqual({ shipmentId: s.id, state: 'C' });
    expect(await orderStatus(orderId)).toBe('ready_to_ship');
    const view = await domain.toAdminView(s);
    expect(view.tracking_url).toBe('https://fake.test/FAKE-1');
    expect(view.carrier_name).toBe(`Fake ${code}`);
    expect(view.carrier_capabilities).toMatchObject({ labels: false, maxPackages: 1 });
  });

  it('preview exposes the carrier capabilities and fields', async () => {
    const orderId = await processingOrder();
    const p = await domain.previewForOrder(orderId, { carrier: code });
    expect(p.canCreate).toBe(true);
    expect(p.carrier.capabilities.maxPackages).toBe(1);
    expect(p.fields).toEqual([{ key: 'state', label: 'Provincia', type: 'select', value: 'B' }]);
  });

  it('unsupported service type and too many packages are rejected', async () => {
    const orderId = await processingOrder();
    await expect(
      domain.createForOrder(orderId, { carrier: code, serviceType: 'branch_pickup' }, null)
    ).rejects.toMatchObject({ code: 'SHIPMENT_SERVICE_UNSUPPORTED', statusCode: 422 });
    const pkg = { kilos: 1, volumeCm3: 1000 };
    await expect(
      domain.createForOrder(
        orderId,
        { carrier: code, serviceType: 'home_delivery', packages: [pkg, pkg] },
        null
      )
    ).rejects.toMatchObject({ code: 'SHIPMENT_TOO_MANY_PACKAGES', statusCode: 422 });
    expect(fake.createOrder).not.toHaveBeenCalled();
  });

  it('a timeout leaves the shipment in error (no retry) and answers CARRIER_CREATE_UNCONFIRMED', async () => {
    const orderId = await processingOrder();
    fake.createOrder.mockRejectedValueOnce(new FakeCarrierError('timeout', true));
    await expect(
      domain.createForOrder(orderId, { carrier: code, serviceType: 'home_delivery' }, null)
    ).rejects.toMatchObject({ code: 'CARRIER_CREATE_UNCONFIRMED', statusCode: 502 });
    const r = await query<Pick<Shipment, 'status' | 'error_message' | 'next_poll_at'>>(
      'SELECT status, error_message, next_poll_at FROM shipments WHERE order_id = $1',
      [orderId]
    );
    expect(r.rows[0]).toEqual({
      status: 'error',
      error_message: unconfirmedCreateMessage(`Fake ${code}`),
      next_poll_at: null
    });
    expect(fake.createOrder).toHaveBeenCalledTimes(1);
    expect(await orderStatus(orderId)).toBe('processing');
  });

  it('a requesting row left by a dead process is marked error without re-POST', async () => {
    const orderId = await processingOrder();
    const r = await query<Shipment>(
      `INSERT INTO shipments (order_id, carrier_code, service_type, status, request_payload,
                              next_poll_at)
       VALUES ($1, $2, 'home_delivery', 'requesting', '{"x":1}', NOW()) RETURNING *`,
      [orderId, code]
    );
    const out = await pollShipment(r.rows[0]);
    expect(out.status).toBe('error');
    expect(out.error_message).toBe(unconfirmedCreateMessage(`Fake ${code}`));
    expect(fake.createOrder).not.toHaveBeenCalled();
  });

  it('a definitive rejection uses the adapter error (422)', async () => {
    const orderId = await processingOrder();
    fake.createOrder.mockRejectedValueOnce(new FakeCarrierError('CP inválido', false));
    await expect(
      domain.createForOrder(orderId, { carrier: code, serviceType: 'home_delivery' }, null)
    ).rejects.toMatchObject({ code: 'FAKE_VALIDATION', statusCode: 422 });
  });

  it('synchronous cancel -> cancelled at once and order back to processing', async () => {
    const orderId = await processingOrder();
    const s = await domain.createForOrder(
      orderId,
      { carrier: code, serviceType: 'home_delivery' },
      null
    );
    const out = await domain.cancelShipment(s.id);
    expect(out.status).toBe('cancelled');
    expect(out.cancelled_at).not.toBeNull();
    expect(out.next_poll_at).toBeNull();
    expect(await orderStatus(orderId)).toBe('processing');
  });

  it('a carrier refusing the cancel -> SHIPMENT_NOT_CANCELLABLE with its message', async () => {
    const orderId = await processingOrder();
    const s = await domain.createForOrder(
      orderId,
      { carrier: code, serviceType: 'home_delivery' },
      null
    );
    fake.cancel.mockRejectedValueOnce(new FakeCarrierError('ya impuesto', false));
    await expect(domain.cancelShipment(s.id)).rejects.toMatchObject({
      code: 'SHIPMENT_NOT_CANCELLABLE',
      message: 'Fake no permite cancelar: ya impuesto'
    });
  });

  it('label is refused when the carrier has no labels', async () => {
    const orderId = await processingOrder();
    const s = await domain.createForOrder(
      orderId,
      { carrier: code, serviceType: 'home_delivery' },
      null
    );
    await expect(domain.getLabel(s.id)).rejects.toMatchObject({
      code: 'SHIPMENT_LABEL_UNSUPPORTED'
    });
  });

  it('events go through the carrier mapper and advance the order', async () => {
    const orderId = await processingOrder();
    const s = await domain.createForOrder(
      orderId,
      { carrier: code, serviceType: 'home_delivery' },
      null
    );
    const base = {
      cycle: null,
      reason: null,
      subReason: null,
      statusLabel: 'Entregado',
      branchName: null,
      branchId: null,
      comment: null,
      raw: {}
    };
    fake.getEvents.mockResolvedValue([
      { ...base, event: 'EN_CAMINO', occurredAt: new Date('2026-12-01T10:00:00Z') },
      { ...base, event: 'ENTREGADO', occurredAt: new Date('2026-12-02T10:00:00Z') }
    ]);
    const out = await domain.refreshShipment(s.id);
    expect(out.status).toBe('delivered');
    expect(out.carrier_state).toBe('Entregado');
    expect(await orderStatus(orderId)).toBe('delivered');
  });
});

describe('carrier without tracking queries', () => {
  it('stops polling instead of being re-claimed every lease', async () => {
    const orderId = await processingOrder();
    const s = await domain.createForOrder(
      orderId,
      { carrier: code, serviceType: 'home_delivery' },
      null
    );
    expect(s.next_poll_at).not.toBeNull();
    const withoutEvents: CarrierAdapter = { ...fake.adapter, getEvents: undefined };
    unregister();
    unregister = registerCarrierAdapterForTests(withoutEvents);
    const out = await pollShipment(s);
    expect(out.status).toBe('created');
    expect(out.next_poll_at).toBeNull();
  });
});

describe('admin switch off: no new shipments, existing ones keep working', () => {
  it('blocks create/preview but refresh and cancel still work', async () => {
    const orderId = await processingOrder();
    const s = await domain.createForOrder(
      orderId,
      { carrier: code, serviceType: 'home_delivery' },
      null
    );
    await setCarrierAdminEnabled(code, false, null);

    const other = await processingOrder();
    await expect(
      domain.createForOrder(other, { carrier: code, serviceType: 'home_delivery' }, null)
    ).rejects.toMatchObject({ code: 'CARRIER_DISABLED', details: { reason: 'admin_disabled' } });
    expect((await domain.getIntegrationConfig()).carriers.map((c) => c.code)).not.toContain(code);

    await expect(domain.refreshShipment(s.id)).resolves.toMatchObject({ id: s.id });
    await expect(domain.cancelShipment(s.id)).resolves.toMatchObject({ status: 'cancelled' });
  });

  it('with the env off, existing shipments cannot be operated (CARRIER_DISABLED)', async () => {
    const orderId = await processingOrder();
    const s = await domain.createForOrder(
      orderId,
      { carrier: code, serviceType: 'home_delivery' },
      null
    );
    env.enabled = false;
    await expect(domain.refreshShipment(s.id)).rejects.toMatchObject({
      code: 'CARRIER_DISABLED',
      details: { reason: 'env_disabled' }
    });
  });
});
