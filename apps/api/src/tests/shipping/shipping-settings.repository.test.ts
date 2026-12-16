import { describe, it, expect, vi } from 'vitest';
import type { PoolClient } from 'pg';
import { transaction } from '../../infrastructure/database/client.js';
import { createTestUser } from '../helpers.js';

// El repositorio está mockeado globalmente (setup.ts): acá se usa el real, siempre con ROLLBACK.
const repo = await vi.importActual<
  typeof import('../../modules/shipping/shipping-settings.repository.js')
>('../../modules/shipping/shipping-settings.repository.js');

const ROLLBACK = new Error('ROLLBACK');

async function inRollback(fn: (client: PoolClient) => Promise<void>) {
  await expect(
    transaction(async (client) => {
      await fn(client);
      throw ROLLBACK;
    })
  ).rejects.toBe(ROLLBACK);
}

describe('shipping-settings.repository (SQL real, con ROLLBACK)', () => {
  it('findChannelSettings(bot) devuelve el seed con carrier_name', async () => {
    const bot = await repo.findChannelSettings('bot');
    expect(bot.channel).toBe('bot');
    expect(bot.carrier_name).toBe('Flete Valplas');
    expect(bot.price_per_km).toBe(2000);
    expect(bot.max_distance_km).toBe(300);
    expect(bot.free_shipping_bands[0]).toEqual({ max_km: 10, min_amount: 40000 });
  });

  it('updateChannelSettings y updateDepot se ven dentro de la transacción y no persisten', async () => {
    const admin = await createTestUser();
    await inRollback(async (client) => {
      const current = await repo.findChannelSettings('web', client);
      await repo.updateChannelSettings(
        'web',
        {
          is_active: current.is_active,
          carrier_id: current.carrier_id,
          price_per_km: 2500,
          max_distance_km: current.max_distance_km,
          free_shipping_bands: current.free_shipping_bands,
          estimated_days_min: current.estimated_days_min,
          estimated_days_max: current.estimated_days_max
        },
        admin.id,
        client
      );
      expect((await repo.findChannelSettings('web', client)).price_per_km).toBe(2500);

      await repo.updateDepot('Calle 1 100, Moreno', 'pid-x', admin.id, client);
      expect(await repo.findDepot(client)).toEqual({
        address: 'Calle 1 100, Moreno',
        place_id: 'pid-x'
      });
    });
    expect((await repo.findChannelSettings('web')).price_per_km).toBe(2000);
  });
});
