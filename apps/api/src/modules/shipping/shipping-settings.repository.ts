import type { PoolClient, QueryResultRow } from 'pg';
import { logger } from '../../infrastructure/logger/index.js';
import { query } from '../../infrastructure/database/client.js';
import type { FreeShippingBand } from './distance-pricing.js';
import type {
  ChannelShippingSettings,
  ChannelShippingSettingsInput,
  PricingMode,
  ShippingChannel,
  ShippingDepot
} from './shipping-settings.types.js';

interface ChannelRow extends QueryResultRow {
  channel: ShippingChannel;
  is_active: boolean;
  pricing_mode: PricingMode;
  carrier_id: string | null;
  carrier_name: string | null;
  carrier_active: boolean;
  price_per_km: string | null;
  max_distance_km: string | null;
  free_shipping_bands: Array<{ max_km: number | string; min_amount: number | string }> | null;
  estimated_days_min: number | null;
  estimated_days_max: number | null;
  updated_at: Date;
}

const SELECT_CHANNEL = `
  SELECT s.channel, s.is_active, s.pricing_mode, s.carrier_id, c.name AS carrier_name,
         (c.id IS NOT NULL AND c.is_active AND c.deleted_at IS NULL) AS carrier_active, s.price_per_km,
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
    pricing_mode: row.pricing_mode,
    carrier_id: row.carrier_id,
    carrier_name: row.carrier_name,
    carrier_active: row.carrier_active,
    price_per_km: toNumberOrNull(row.price_per_km),
    max_distance_km: toNumberOrNull(row.max_distance_km),
    free_shipping_bands: bands,
    estimated_days_min: row.estimated_days_min,
    estimated_days_max: row.estimated_days_max,
    updated_at: row.updated_at
  };
}

function inactiveDefault(channel: ShippingChannel): ChannelShippingSettings {
  return {
    channel,
    is_active: false,
    pricing_mode: 'per_km',
    carrier_id: null,
    carrier_name: null,
    carrier_active: false,
    price_per_km: null,
    max_distance_km: null,
    free_shipping_bands: [],
    estimated_days_min: null,
    estimated_days_max: null,
    updated_at: new Date()
  };
}

export async function findChannelSettings(
  channel: ShippingChannel,
  db?: PoolClient
): Promise<ChannelShippingSettings> {
  const result = await run<ChannelRow>(`${SELECT_CHANNEL} WHERE s.channel = $1`, [channel], db);
  if (!result.rows[0]) {
    // Fila faltante (p. ej. copia completa de prod sin la migración 062): envío inactivo, sin 500
    logger.warn(`Falta la fila de shipping_channel_settings para ${channel}: se usa inactivo`);
    return inactiveDefault(channel);
  }
  return mapChannel(result.rows[0]);
}

export async function findAllChannelSettings(db?: PoolClient): Promise<ChannelShippingSettings[]> {
  const result = await run<ChannelRow>(`${SELECT_CHANNEL} ORDER BY s.channel`, [], db);
  return result.rows.map(mapChannel);
}

/**
 * Guarda la configuración del canal. La del bot cambia lo que el bot cuenta del envío (zonas en
 * /store/info), así que también sube store_settings.updated_at (storeInfoUpdatedAt).
 */
export async function updateChannelSettings(
  channel: ShippingChannel,
  input: ChannelShippingSettingsInput,
  updatedBy: string,
  db?: PoolClient
): Promise<ChannelShippingSettings> {
  await run(
    `WITH saved AS (
       INSERT INTO shipping_channel_settings
         (channel, is_active, pricing_mode, carrier_id, price_per_km, max_distance_km,
          free_shipping_bands, estimated_days_min, estimated_days_max, updated_by)
       VALUES ($1, $2, $10, $3, $4, $5, $6::jsonb, $7, $8, $9)
       ON CONFLICT (channel) DO UPDATE
       SET is_active = EXCLUDED.is_active, pricing_mode = EXCLUDED.pricing_mode,
           carrier_id = EXCLUDED.carrier_id,
           price_per_km = EXCLUDED.price_per_km, max_distance_km = EXCLUDED.max_distance_km,
           free_shipping_bands = EXCLUDED.free_shipping_bands,
           estimated_days_min = EXCLUDED.estimated_days_min,
           estimated_days_max = EXCLUDED.estimated_days_max, updated_by = EXCLUDED.updated_by
       RETURNING channel
     )
     UPDATE store_settings SET updated_at = NOW()
     WHERE id = 1 AND EXISTS (SELECT 1 FROM saved WHERE channel = 'bot')`,
    [
      channel,
      input.is_active,
      input.carrier_id,
      input.price_per_km,
      input.max_distance_km,
      JSON.stringify(input.free_shipping_bands),
      input.estimated_days_min,
      input.estimated_days_max,
      updatedBy,
      input.pricing_mode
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
