import { describe, it, expect, vi } from 'vitest';
import type { PoolClient } from 'pg';
import { transaction } from '../../infrastructure/database/client.js';
import { ZoneUniqueViolation } from '../../modules/shipping/shipping-zones.types.js';
import { normalizeLocality } from '../../modules/shipping/zone-matching.js';
import { createTestUser } from '../helpers.js';

// El repositorio está mockeado globalmente (setup.ts): acá se usa el real, siempre con ROLLBACK.
const repo = await vi.importActual<
  typeof import('../../modules/shipping/shipping-zones.repository.js')
>('../../modules/shipping/shipping-zones.repository.js');

const ROLLBACK = new Error('ROLLBACK');

async function inRollback(fn: (client: PoolClient) => Promise<void>) {
  await expect(
    transaction(async (client) => {
      await fn(client);
      throw ROLLBACK;
    })
  ).rejects.toBe(ROLLBACK);
}

const suffix = () => Math.floor(Math.random() * 1e9).toString();

const loc = (name: string, province = 'Buenos Aires') => ({
  name,
  normalized_name: normalizeLocality(name),
  province
});

async function storeUpdatedAt(client: PoolClient): Promise<Date> {
  const result = await client.query<{ updated_at: Date }>(
    'SELECT updated_at FROM store_settings WHERE id = 1'
  );
  return result.rows[0].updated_at;
}

describe('shipping-zones.repository (SQL real, con ROLLBACK)', () => {
  it('crea, lee, edita y borra una zona con sus localidades, y sube store_settings.updated_at', async () => {
    const admin = await createTestUser();
    const name = `vitest-zona-${suffix()}`;
    const before = await repo.findAllZones();

    await inRollback(async (client) => {
      // El trigger de store_settings fija updated_at = NOW(), constante dentro de la transacción
      const txNow = (await client.query<{ now: Date }>('SELECT NOW() AS now')).rows[0].now;
      expect((await storeUpdatedAt(client)).getTime()).toBeLessThan(txNow.getTime());

      const created = await repo.createZone(
        {
          name,
          free_shipping_from: 40000,
          price: 5000,
          is_active: true,
          sort_order: 3,
          localities: [loc(`Vitest Moreno ${suffix()}`), loc(`Vitest Gral. Rodríguez ${suffix()}`)]
        },
        admin.id,
        client
      );
      expect(created).toMatchObject({
        name,
        free_shipping_from: 40000,
        price: 5000,
        is_active: true,
        sort_order: 3
      });
      expect(created.localities).toHaveLength(2);
      expect(created.localities[0].normalized_name).toMatch(/^vitest /);
      expect((await storeUpdatedAt(client)).getTime()).toBe(txNow.getTime());

      expect((await repo.findActiveZones(client)).some((z) => z.id === created.id)).toBe(true);

      const updated = await repo.updateZone(
        created.id,
        {
          name,
          free_shipping_from: 50000,
          price: null,
          is_active: false,
          sort_order: 3,
          localities: [loc(`Vitest Paso del Rey ${suffix()}`)]
        },
        admin.id,
        client
      );
      expect(updated).toMatchObject({ free_shipping_from: 50000, price: null, is_active: false });
      expect(updated?.localities).toHaveLength(1);
      expect((await repo.findActiveZones(client)).some((z) => z.id === created.id)).toBe(false);

      expect(await repo.deleteZone(created.id, client)).toBe(true);
      expect(await repo.findZoneById(created.id, client)).toBeNull();
      const orphans = await client.query(
        'SELECT 1 FROM shipping_price_zone_localities WHERE zone_id = $1',
        [created.id]
      );
      expect(orphans.rowCount).toBe(0);
    });

    expect(await repo.findAllZones()).toEqual(before);
  });

  it('updateZone y deleteZone de una zona inexistente', async () => {
    const admin = await createTestUser();
    await inRollback(async (client) => {
      const id = '00000000-0000-4000-8000-000000000999';
      expect(
        await repo.updateZone(
          id,
          {
            name: `vitest-x-${suffix()}`,
            free_shipping_from: 0,
            price: null,
            is_active: true,
            sort_order: 0,
            localities: []
          },
          admin.id,
          client
        )
      ).toBeNull();
      expect(await repo.deleteZone(id, client)).toBe(false);
    });
  });

  it('findLocalityConflicts: misma localidad en otra zona y la regla de una sola zona con CABA', async () => {
    const admin = await createTestUser();
    const shared = loc(`Vitest Moreno ${suffix()}`);
    await inRollback(async (client) => {
      const zone = await repo.createZone(
        {
          name: `vitest-zona-${suffix()}`,
          free_shipping_from: 0,
          price: null,
          is_active: true,
          sort_order: 0,
          localities: [shared, loc('Vitest Capital', 'CABA')]
        },
        admin.id,
        client
      );

      const conflicts = await repo.findLocalityConflicts(
        [shared, loc('Otra cosa', 'CABA'), loc(shared.name, 'Córdoba')],
        null,
        client
      );
      expect(conflicts.map((c) => [c.name, c.province, c.zone_name])).toEqual(
        expect.arrayContaining([
          [shared.name, 'Buenos Aires', zone.name],
          ['Vitest Capital', 'CABA', zone.name]
        ])
      );
      // Misma localidad, otra provincia: no choca
      expect(conflicts.some((c) => c.province === 'Córdoba')).toBe(false);

      // La propia zona no choca consigo misma
      expect(await repo.findLocalityConflicts([shared], zone.id, client)).toEqual([]);
    });
  });

  it('la unique de localidad y la de nombre se traducen a ZoneUniqueViolation', async () => {
    const admin = await createTestUser();
    const shared = loc(`Vitest Moreno ${suffix()}`);
    const name = `vitest-zona-${suffix()}`;

    await inRollback(async (client) => {
      await repo.createZone(
        {
          name,
          free_shipping_from: 0,
          price: null,
          is_active: true,
          sort_order: 0,
          localities: [shared]
        },
        admin.id,
        client
      );
      await client.query('SAVEPOINT dup_locality');
      await expect(
        repo.createZone(
          {
            name: `${name}-b`,
            free_shipping_from: 0,
            price: null,
            is_active: true,
            sort_order: 0,
            localities: [shared]
          },
          admin.id,
          client
        )
      ).rejects.toEqual(new ZoneUniqueViolation('locality'));
      await client.query('ROLLBACK TO SAVEPOINT dup_locality');

      await expect(
        repo.createZone(
          {
            name,
            free_shipping_from: 0,
            price: null,
            is_active: true,
            sort_order: 0,
            localities: []
          },
          admin.id,
          client
        )
      ).rejects.toEqual(new ZoneUniqueViolation('name'));
    });
  });
});
