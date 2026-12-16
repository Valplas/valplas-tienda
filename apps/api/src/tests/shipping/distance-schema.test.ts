// Migración 062: esquema y seed del envío por distancia. Solo lecturas, o escrituras dentro de
// transaction() con ROLLBACK (la DB es compartida con staging).

import { describe, it, expect } from 'vitest';
import { query, transaction } from '../../infrastructure/database/client.js';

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

describe('migration 062 distance shipping schema', () => {
  it('seeds bot active and web inactive with the business values', async () => {
    const carrier = await query<{ id: string; name: string; is_external: boolean }>(
      `SELECT id, name, is_external FROM shipping_carriers
       WHERE code = 'flete_valplas' AND deleted_at IS NULL`
    );
    expect(carrier.rows).toHaveLength(1);
    expect(carrier.rows[0].name).toBe('Flete Valplas');
    expect(carrier.rows[0].is_external).toBe(false);

    const { rows } = await query<Record<string, unknown>>(
      `SELECT channel, is_active, carrier_id, price_per_km::float AS price_per_km,
              max_distance_km::float AS max_distance_km, free_shipping_bands,
              estimated_days_min, estimated_days_max
       FROM shipping_channel_settings ORDER BY channel`
    );
    const bot = rows.find((r) => r.channel === 'bot');
    const web = rows.find((r) => r.channel === 'web');
    expect(bot?.is_active).toBe(true);
    expect(web?.is_active).toBe(false);
    for (const row of [bot, web]) {
      expect(row?.carrier_id).toBe(carrier.rows[0].id);
      expect(row?.price_per_km).toBe(2000);
      expect(row?.max_distance_km).toBe(300);
      expect(row?.free_shipping_bands).toEqual([
        { max_km: 10, min_amount: 40000 },
        { max_km: 20, min_amount: 55000 },
        { max_km: 30, min_amount: 80000 }
      ]);
      expect(row?.estimated_days_min).toBe(1);
      expect(row?.estimated_days_max).toBe(3);
    }
  });

  it('seeds the depot address', async () => {
    const { rows } = await query<{ depot_address: string }>(
      'SELECT depot_address FROM store_settings WHERE id = 1'
    );
    expect(rows[0].depot_address).toBe('José Luis Cabezas 124, General Rodríguez, Buenos Aires');
  });

  it('rejects an unknown channel', async () => {
    const err = await expectDbError((c) =>
      c.query("INSERT INTO shipping_channel_settings (channel) VALUES ('tienda')")
    );
    expect(err?.code).toBe('23514');
    expect(err?.constraint).toBe('shipping_channel_settings_channel_check');
  });

  it('rejects an active row without price', async () => {
    const err = await expectDbError((c) =>
      c.query("UPDATE shipping_channel_settings SET price_per_km = NULL WHERE channel = 'bot'")
    );
    expect(err?.code).toBe('23514');
    expect(err?.constraint).toBe('shipping_channel_settings_active_requires_config');
  });

  it('enables row level security on shipping_channel_settings', async () => {
    const { rows } = await query<{ relrowsecurity: boolean }>(
      'SELECT relrowsecurity FROM pg_class WHERE oid = \'public.shipping_channel_settings\'::regclass'
    );
    expect(rows[0].relrowsecurity).toBe(true);
  });

  it('defaults new addresses to pending', async () => {
    const { rows } = await query<{ column_default: string; is_nullable: string }>(
      `SELECT column_default, is_nullable FROM information_schema.columns
       WHERE table_name = 'user_addresses' AND column_name = 'geocode_status'`
    );
    expect(rows[0].column_default).toContain("'pending'");
    expect(rows[0].is_nullable).toBe('NO');
  });
});
