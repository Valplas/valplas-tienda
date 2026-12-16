// Migración 064: estado 'pinned' de user_addresses y punto de envío en orders. Escrituras solo
// dentro de transaction() con ROLLBACK (la DB es compartida con staging).

import { describe, it, expect } from 'vitest';
import { query, transaction } from '../../infrastructure/database/client.js';
import { createTestUser, createTestAddress } from '../helpers.js';

const ROLLBACK = new Error('rollback');

async function expectDbError(
  fn: (c: Parameters<Parameters<typeof transaction>[0]>[0]) => Promise<unknown>
) {
  let caught: unknown;
  try {
    await transaction(async (client) => {
      try {
        await fn(client);
      } catch (e) {
        caught = e;
      }
      throw ROLLBACK;
    });
  } catch (e) {
    if (e !== ROLLBACK) throw e;
  }
  return caught as { code?: string; constraint?: string } | undefined;
}

describe('migration 064 address location pin schema', () => {
  it('rejects pinned without a point', async () => {
    const user = await createTestUser();
    const address = await createTestAddress(user.id);
    const err = await expectDbError((c) =>
      c.query(
        `UPDATE user_addresses SET geocode_status = 'pinned', latitude = NULL, longitude = NULL
         WHERE id = $1`,
        [address.id]
      )
    );
    expect(err?.code).toBe('23514');
    expect(err?.constraint).toBe('user_addresses_pinned_requires_point');
  });

  it('accepts pinned with a point', async () => {
    const user = await createTestUser();
    const address = await createTestAddress(user.id);
    const err = await expectDbError((c) =>
      c.query(
        `UPDATE user_addresses
         SET geocode_status = 'pinned', latitude = -34.6037, longitude = -58.3816
         WHERE id = $1`,
        [address.id]
      )
    );
    expect(err).toBeUndefined();
  });

  it('rejects unknown status', async () => {
    const user = await createTestUser();
    const address = await createTestAddress(user.id);
    const err = await expectDbError((c) =>
      c.query("UPDATE user_addresses SET geocode_status = 'bogus' WHERE id = $1", [address.id])
    );
    expect(err?.code).toBe('23514');
    expect(err?.constraint).toBe('user_addresses_geocode_status_check');
  });

  it('orders has shipping point columns', async () => {
    const { rows } = await query<{
      column_name: string;
      numeric_precision: number;
      numeric_scale: number;
      is_nullable: string;
    }>(
      `SELECT column_name, numeric_precision, numeric_scale, is_nullable
       FROM information_schema.columns
       WHERE table_name = 'orders' AND column_name IN ('shipping_latitude', 'shipping_longitude')
       ORDER BY column_name`
    );
    expect(rows).toEqual([
      {
        column_name: 'shipping_latitude',
        numeric_precision: 10,
        numeric_scale: 8,
        is_nullable: 'YES'
      },
      {
        column_name: 'shipping_longitude',
        numeric_precision: 11,
        numeric_scale: 8,
        is_nullable: 'YES'
      }
    ]);
  });
});
