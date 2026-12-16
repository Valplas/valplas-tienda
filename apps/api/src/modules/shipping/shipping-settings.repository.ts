import type { PoolClient, QueryResultRow } from 'pg';
import { query } from '../../infrastructure/database/client.js';
import type { FreeShippingBand } from './distance-pricing.js';
import type {
  ChannelShippingSettings,
  ChannelShippingSettingsInput,
  ShippingChannel,
  ShippingDepot
} from './shipping-settings.types.js';

interface ChannelRow extends QueryResultRow {
  channel: ShippingChannel;
  is_active: boolean;
  carrier_id: string | null;
  carrier_name: string | null;
  price_per_km: string | null;
  max_distance_km: string | null;
  free_shipping_bands: Array<{ max_km: number | string; min_amount: number | string }> | null;
  estimated_days_min: number | null;
  estimated_days_max: number | null;
  updated_at: Date;
}

const SELECT_CHANNEL = `
  SELECT s.channel, s.is_active, s.carrier_id, c.name AS carrier_name, s.price_per_km,
         s.max_distance_km, s.free_shipping_bands, s.estimated_days_min, s.estimated_days_max,
         s.updated_at
  FROM shipping_channel_settings s
  LEFT JOIN shipping_carriers c ON c.id = s.carrier_id`;

function run<T extends QueryResultRow>(sql: string, params: unknown[], db?: PoolClient) {
  return db ? db.query<T>(sql, params) : query<T>(sql, params);
}

const toNumberOrNull = (value: string | number | null): number | null =>
  value === null || value === undefined ? null : Number(value);

function mapChannel(row: ChannelRow): ChannelShippingSettings {
  const bands: FreeShippingBand[] = (row.free_shipping_bands ?? []).map((b) => ({
    max_km: Number(b.max_km),
    min_amount: Number(b.min_amount)
  }));
  return {
    channel: row.channel,
    is_active: row.is_active,
    carrier_id: row.carrier_id,
    carrier_name: row.carrier_name,
    price_per_km: toNumberOrNull(row.price_per_km),
    max_distance_km: toNumberOrNull(row.max_distance_km),
    free_shipping_bands: bands,
    estimated_days_min: row.estimated_days_min,
    estimated_days_max: row.estimated_days_max,
    updated_at: row.updated_at
  };
}

export async function findChannelSettings(
  channel: ShippingChannel,
  db?: PoolClient
): Promise<ChannelShippingSettings> {
  const result = await run<ChannelRow>(`${SELECT_CHANNEL} WHERE s.channel = $1`, [channel], db);
  if (!result.rows[0])
    throw new Error(`Falta la fila de shipping_channel_settings para ${channel}`);
  return mapChannel(result.rows[0]);
}

export async function findAllChannelSettings(db?: PoolClient): Promise<ChannelShippingSettings[]> {
  const result = await run<ChannelRow>(`${SELECT_CHANNEL} ORDER BY s.channel`, [], db);
  return result.rows.map(mapChannel);
}

export async function updateChannelSettings(
  channel: ShippingChannel,
  input: ChannelShippingSettingsInput,
  updatedBy: string,
  db?: PoolClient
): Promise<ChannelShippingSettings> {
  await run(
    `UPDATE shipping_channel_settings
     SET is_active = $2, carrier_id = $3, price_per_km = $4, max_distance_km = $5,
         free_shipping_bands = $6::jsonb, estimated_days_min = $7, estimated_days_max = $8,
         updated_by = $9
     WHERE channel = $1`,
    [
      channel,
      input.is_active,
      input.carrier_id,
      input.price_per_km,
      input.max_distance_km,
      JSON.stringify(input.free_shipping_bands),
      input.estimated_days_min,
      input.estimated_days_max,
      updatedBy
    ],
    db
  );
  return findChannelSettings(channel, db);
}

export async function findDepot(db?: PoolClient): Promise<ShippingDepot> {
  const result = await run<ShippingDepot>(
    'SELECT depot_address AS address, depot_place_id AS place_id FROM store_settings WHERE id = 1',
    [],
    db
  );
  return result.rows[0] ?? { address: null, place_id: null };
}

/** Cambiar el depósito invalida las cachés de distancia: se comparan contra `place_id`. */
export async function updateDepot(
  address: string,
  placeId: string,
  updatedBy: string,
  db?: PoolClient
): Promise<ShippingDepot> {
  await run(
    'UPDATE store_settings SET depot_address = $1, depot_place_id = $2, updated_by = $3 WHERE id = 1',
    [address, placeId, updatedBy],
    db
  );
  return findDepot(db);
}

export async function saveDepotPlaceId(placeId: string, db?: PoolClient): Promise<void> {
  await run('UPDATE store_settings SET depot_place_id = $1 WHERE id = 1', [placeId], db);
}
