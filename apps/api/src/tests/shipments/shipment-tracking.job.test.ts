import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../modules/shipments/shipment.repository.js', () => ({
  claimDueForPolling: vi.fn(),
  updateShipment: vi.fn(),
  expireStaleShipments: vi.fn(),
  findOrdersPendingAutoCreate: vi.fn()
}));
vi.mock('../../modules/shipments/shipment-lifecycle.js', () => ({ pollShipment: vi.fn() }));
vi.mock('../../modules/shipments/shipment-auto.js', () => ({
  tryAutoCreateForOrder: vi.fn(),
  activeAutoCreateCarrierCodes: vi.fn()
}));
vi.mock('../../modules/shipments/carriers/availability.js', () => ({
  envEnabledCarrierCodes: vi.fn()
}));
vi.mock('../../modules/shipments/carriers/registry.js', () => ({
  findCarrierAdapter: vi.fn()
}));
vi.mock('../../infrastructure/logger/index.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
}));
const envState = vi.hoisted(() => ({ SHIPMENTS_POLL_CRON: '', ANDREANI_POLL_CRON: '' }));
vi.mock('../../env.js', () => ({ env: envState }));

import {
  pollShipments,
  scheduleShipmentTracking,
  shipmentsPollCron
} from '../../infrastructure/jobs/shipment-tracking.job.js';
import * as repo from '../../modules/shipments/shipment.repository.js';
import { pollShipment } from '../../modules/shipments/shipment-lifecycle.js';
import {
  activeAutoCreateCarrierCodes,
  tryAutoCreateForOrder
} from '../../modules/shipments/shipment-auto.js';
import { envEnabledCarrierCodes } from '../../modules/shipments/carriers/availability.js';
import { findCarrierAdapter } from '../../modules/shipments/carriers/registry.js';
import type { CarrierAdapter } from '../../modules/shipments/carriers/types.js';
import type { Shipment } from '../../modules/shipments/shipment.types.js';

const ship = (id: string, poll_failures = 0) =>
  ({ id, poll_failures, carrier_code: 'andreani' }) as unknown as Shipment;

const EXPIRE_DAYS: Record<string, number | null> = { andreani: 30, correo_argentino: null };

beforeEach(() => {
  vi.resetAllMocks();
  envState.SHIPMENTS_POLL_CRON = '';
  envState.ANDREANI_POLL_CRON = '*/10 * * * *';
  vi.mocked(envEnabledCarrierCodes).mockReturnValue(['andreani']);
  vi.mocked(activeAutoCreateCarrierCodes).mockResolvedValue([]);
  vi.mocked(findCarrierAdapter).mockImplementation(
    (code) => ({ code, expireAfterDays: EXPIRE_DAYS[code] ?? null }) as unknown as CarrierAdapter
  );
  vi.mocked(repo.claimDueForPolling).mockResolvedValue([]);
  vi.mocked(repo.expireStaleShipments).mockResolvedValue([]);
  vi.mocked(repo.findOrdersPendingAutoCreate).mockResolvedValue([]);
});

describe('pollShipments', () => {
  it('polls claimed shipments sequentially, only for env-enabled carriers', async () => {
    vi.mocked(envEnabledCarrierCodes).mockReturnValue(['andreani', 'correo_argentino']);
    vi.mocked(repo.claimDueForPolling).mockResolvedValue([ship('a'), ship('b')]);
    const order: string[] = [];
    vi.mocked(pollShipment).mockImplementation(async (s) => {
      order.push(`start-${s.id}`);
      await new Promise((r) => setTimeout(r, 5));
      order.push(`end-${s.id}`);
      return s;
    });

    const r = await pollShipments();

    expect(order).toEqual(['start-a', 'end-a', 'start-b', 'end-b']);
    expect(r).toEqual({ processed: 2, failed: 0, expired: 0 });
    expect(repo.claimDueForPolling).toHaveBeenCalledWith(50, 600, ['andreani', 'correo_argentino']);
  });

  it('a failing shipment increments poll_failures and backs off', async () => {
    vi.mocked(repo.claimDueForPolling).mockResolvedValue([
      ship('a', 0),
      ship('b', 2),
      ship('c', 9)
    ]);
    vi.mocked(pollShipment).mockRejectedValue(new Error('boom'));
    const before = Date.now();

    const r = await pollShipments();

    expect(r.failed).toBe(3);
    const calls = vi.mocked(repo.updateShipment).mock.calls;
    const expectations: [string, number, number][] = [
      ['a', 1, 15],
      ['b', 3, 60],
      ['c', 10, 720]
    ];
    expectations.forEach(([id, failures, minutes], i) => {
      expect(calls[i][0]).toBe(id);
      const patch = calls[i][1];
      expect(patch.poll_failures).toBe(failures);
      const delta = (patch.next_poll_at as Date).getTime() - before;
      expect(Math.abs(delta - minutes * 60_000)).toBeLessThan(5_000);
    });
  });

  it('resets poll_failures after a success, only when it was > 0', async () => {
    vi.mocked(repo.claimDueForPolling).mockResolvedValue([ship('a', 0), ship('b', 3)]);
    vi.mocked(pollShipment).mockImplementation(async (s) => s);

    await pollShipments();

    expect(repo.updateShipment).toHaveBeenCalledTimes(1);
    expect(repo.updateShipment).toHaveBeenCalledWith('b', { poll_failures: 0 });
  });

  it('does not reset poll_failures when the polling itself incremented them', async () => {
    vi.mocked(repo.claimDueForPolling).mockResolvedValue([ship('c', 3)]);
    vi.mocked(pollShipment).mockImplementation(async (s) => ({ ...s, poll_failures: 4 }));

    await pollShipments();

    expect(repo.updateShipment).not.toHaveBeenCalled();
  });

  it('expires stale pre-envíos per carrier, skipping carriers without expiry', async () => {
    vi.mocked(envEnabledCarrierCodes).mockReturnValue(['andreani', 'correo_argentino']);
    vi.mocked(repo.expireStaleShipments).mockResolvedValue(['x', 'y']);
    const r = await pollShipments();
    expect(r.expired).toBe(2);
    expect(repo.expireStaleShipments).toHaveBeenCalledTimes(1);
    expect(repo.expireStaleShipments).toHaveBeenCalledWith('andreani', 30);
  });

  it('no-op when no carrier is enabled by env', async () => {
    vi.mocked(envEnabledCarrierCodes).mockReturnValue([]);
    const r = await pollShipments();
    expect(r).toEqual({ processed: 0, failed: 0, expired: 0 });
    expect(repo.claimDueForPolling).not.toHaveBeenCalled();
    expect(repo.expireStaleShipments).not.toHaveBeenCalled();
  });

  it('runs auto-create backstop only for carriers with auto-create on', async () => {
    vi.mocked(repo.findOrdersPendingAutoCreate).mockResolvedValue(['o1', 'o2']);
    vi.mocked(tryAutoCreateForOrder).mockResolvedValue('created');

    await pollShipments();
    expect(tryAutoCreateForOrder).not.toHaveBeenCalled();

    vi.mocked(activeAutoCreateCarrierCodes).mockResolvedValue(['andreani']);
    await pollShipments();
    expect(repo.findOrdersPendingAutoCreate).toHaveBeenCalledWith(20, ['andreani']);
    expect(tryAutoCreateForOrder).toHaveBeenCalledTimes(2);
    expect(tryAutoCreateForOrder).toHaveBeenNthCalledWith(1, 'o1');
    expect(tryAutoCreateForOrder).toHaveBeenNthCalledWith(2, 'o2');
  });
});

describe('shipmentsPollCron', () => {
  it('SHIPMENTS_POLL_CRON > ANDREANI_POLL_CRON > every 15 min', () => {
    envState.SHIPMENTS_POLL_CRON = '*/5 * * * *';
    expect(shipmentsPollCron()).toBe('*/5 * * * *');
    envState.SHIPMENTS_POLL_CRON = '';
    expect(shipmentsPollCron()).toBe('*/10 * * * *');
    envState.ANDREANI_POLL_CRON = '';
    expect(shipmentsPollCron()).toBe('*/15 * * * *');
  });
});

describe('scheduleShipmentTracking', () => {
  it('returns null when no carrier is enabled by env', () => {
    vi.mocked(envEnabledCarrierCodes).mockReturnValue([]);
    expect(scheduleShipmentTracking()).toBeNull();
  });

  it('returns null on an invalid cron expression', () => {
    envState.SHIPMENTS_POLL_CRON = 'not a cron';
    expect(scheduleShipmentTracking()).toBeNull();
  });

  it('returns a stoppable task for a valid cron', () => {
    const task = scheduleShipmentTracking();
    expect(task).not.toBeNull();
    task?.stop();
  });
});
