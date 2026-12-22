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
  it('findChannelSettings(bot) devuelve la forma esperada con carrier_name y carrier_active', async () => {
    const bot = await repo.findChannelSettings('bot');
    expect(bot.channel).toBe('bot');
    expect(typeof bot.is_active).toBe('boolean');
    expect(typeof bot.carrier_active).toBe('boolean');
    expect(Array.isArray(bot.free_shipping_bands)).toBe(true);
    if (bot.carrier_id) expect(typeof bot.carrier_name).toBe('string');
    else expect(bot.carrier_active).toBe(false);
  });

  it('updateChannelSettings y updateDepot se ven dentro de la transacción y no persisten', async () => {
    const admin = await createTestUser();
    const before = await repo.findChannelSettings('web');
    await inRollback(async (client) => {
      const current = await repo.findChannelSettings('web', client);
      const saved = await repo.updateChannelSettings(
        'web',
        {
          is_active: current.is_active,
          pricing_mode: current.pricing_mode,
          carrier_id: current.carrier_id,
          price_per_km: 2500,
          max_distance_km: current.max_distance_km,
          free_shipping_bands: [{ max_km: 5, min_amount: 1234 }],
          estimated_days_min: current.estimated_days_min,
          estimated_days_max: current.estimated_days_max
        },
        admin.id,
        client
      );
      expect(saved.price_per_km).toBe(2500);
      expect(saved.free_shipping_bands).toEqual([{ max_km: 5, min_amount: 1234 }]);

      await repo.updateDepot('Calle 1 100, Moreno', 'pid-x', admin.id, client);
      expect(await repo.findDepot(client)).toEqual({
        address: 'Calle 1 100, Moreno',
        place_id: 'pid-x'
      });
    });
    expect(await repo.findChannelSettings('web')).toEqual(before);
  });

  it('fila faltante: devuelve el default inactivo y el update la recrea (upsert)', async () => {
    const admin = await createTestUser();
    const before = await repo.findChannelSettings('web');
    await inRollback(async (client) => {
      await client.query("DELETE FROM shipping_channel_settings WHERE channel = 'web'");

      const missing = await repo.findChannelSettings('web', client);
      expect(missing).toMatchObject({
        channel: 'web',
        is_active: false,
        carrier_id: null,
        carrier_active: false,
        price_per_km: null,
        max_distance_km: null,
        free_shipping_bands: []
      });

      const recreated = await repo.updateChannelSettings(
        'web',
        {
          is_active: false,
          pricing_mode: 'per_km',
          carrier_id: null,
          price_per_km: 1111,
          max_distance_km: null,
          free_shipping_bands: [],
          estimated_days_min: null,
          estimated_days_max: null
        },
        admin.id,
        client
      );
      expect(recreated.price_per_km).toBe(1111);
      expect((await repo.findAllChannelSettings(client)).map((c) => c.channel)).toContain('web');
    });
    expect(await repo.findChannelSettings('web')).toEqual(before);
  });

  it('carrier_active es false si el transportista asignado está inactivo', async () => {
    await inRollback(async (client) => {
      const carrier = await client.query<{ id: string }>(
        `INSERT INTO shipping_carriers (name, code, is_active)
         VALUES ('vitest-ca', 'vitest-ca-' || floor(random()*1e9)::text, true) RETURNING id`
      );
      const id = carrier.rows[0].id;
      await client.query(
        "UPDATE shipping_channel_settings SET is_active = false, carrier_id = $1 WHERE channel = 'web'",
        [id]
      );
      expect((await repo.findChannelSettings('web', client)).carrier_active).toBe(true);
      await client.query('UPDATE shipping_carriers SET is_active = false WHERE id = $1', [id]);
      expect((await repo.findChannelSettings('web', client)).carrier_active).toBe(false);
    });
  });
});
