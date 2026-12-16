-- Migration: 062_distance_shipping
-- Description: Envío por distancia desde el depósito. Tabla shipping_channel_settings (una fila
--   por canal: web, bot), depósito en store_settings, caché de geocodificación y distancia en
--   user_addresses y snapshot del cálculo en orders. Seed: carrier "Flete Valplas" y filas
--   web (inactiva) y bot (activa) con los valores del negocio (2026-12-09).
-- Created: 2026-12-15

-- ============================================================================
-- TABLE: shipping_channel_settings
-- ============================================================================
CREATE TABLE IF NOT EXISTS shipping_channel_settings (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  channel VARCHAR(10) NOT NULL UNIQUE CHECK (channel IN ('web', 'bot')),
  is_active BOOLEAN NOT NULL DEFAULT false,
  carrier_id UUID REFERENCES shipping_carriers(id) ON DELETE RESTRICT,
  price_per_km NUMERIC(12, 2) CHECK (price_per_km > 0),
  max_distance_km NUMERIC(6, 1) CHECK (max_distance_km > 0),
  free_shipping_bands JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(free_shipping_bands) = 'array'),
  estimated_days_min SMALLINT,
  estimated_days_max SMALLINT,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT shipping_channel_settings_active_requires_config CHECK (
    NOT is_active OR (carrier_id IS NOT NULL AND price_per_km IS NOT NULL AND max_distance_km IS NOT NULL)
  ),
  CONSTRAINT shipping_channel_settings_days_order CHECK (
    estimated_days_min IS NULL OR estimated_days_max IS NULL OR estimated_days_min <= estimated_days_max
  )
);

CREATE INDEX IF NOT EXISTS idx_shipping_channel_settings_carrier_id
  ON shipping_channel_settings(carrier_id);
CREATE INDEX IF NOT EXISTS idx_shipping_channel_settings_updated_by
  ON shipping_channel_settings(updated_by);

CREATE TRIGGER update_shipping_channel_settings_updated_at
  BEFORE UPDATE ON shipping_channel_settings
  FOR EACH ROW
  EXECUTE FUNCTION update_updated_at_column();

-- ============================================================================
-- store_settings: depósito
-- ============================================================================
ALTER TABLE store_settings
  ADD COLUMN IF NOT EXISTS depot_address TEXT,
  ADD COLUMN IF NOT EXISTS depot_place_id TEXT,
  ADD COLUMN IF NOT EXISTS shipping_policy TEXT;

UPDATE store_settings
SET depot_address = 'José Luis Cabezas 124, General Rodríguez, Buenos Aires'
WHERE id = 1 AND depot_address IS NULL;

-- ============================================================================
-- user_addresses: geocodificación y caché de distancia
-- ============================================================================
ALTER TABLE user_addresses
  ADD COLUMN IF NOT EXISTS geocode_status VARCHAR(12) NOT NULL DEFAULT 'pending'
    CHECK (geocode_status IN ('pending', 'located', 'not_found')),
  ADD COLUMN IF NOT EXISTS geocoded_at TIMESTAMP WITH TIME ZONE,
  ADD COLUMN IF NOT EXISTS route_distance_m INTEGER,
  ADD COLUMN IF NOT EXISTS route_origin_place_id TEXT,
  ADD COLUMN IF NOT EXISTS route_computed_at TIMESTAMP WITH TIME ZONE;

-- ============================================================================
-- orders: snapshot del cálculo (NULL en pedidos viejos, del admin y Andreani)
-- ============================================================================
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS shipping_distance_km NUMERIC(6, 1),
  ADD COLUMN IF NOT EXISTS shipping_price_per_km NUMERIC(12, 2),
  ADD COLUMN IF NOT EXISTS shipping_free_from NUMERIC(12, 2);

-- ============================================================================
-- SEED (idempotente)
-- ============================================================================
INSERT INTO shipping_carriers (name, code, is_external, is_active)
SELECT 'Flete Valplas', 'flete_valplas', false, true
WHERE NOT EXISTS (
  SELECT 1 FROM shipping_carriers WHERE code = 'flete_valplas' AND deleted_at IS NULL
);

INSERT INTO shipping_channel_settings
  (channel, is_active, carrier_id, price_per_km, max_distance_km, free_shipping_bands,
   estimated_days_min, estimated_days_max)
SELECT v.channel, v.is_active, c.id, 2000, 300,
  '[{"max_km":10,"min_amount":40000},{"max_km":20,"min_amount":55000},{"max_km":30,"min_amount":80000}]'::jsonb,
  1, 3
FROM (VALUES ('bot', true), ('web', false)) AS v(channel, is_active)
CROSS JOIN (
  SELECT id FROM shipping_carriers WHERE code = 'flete_valplas' AND deleted_at IS NULL LIMIT 1
) c
ON CONFLICT (channel) DO NOTHING;

-- ROLLBACK:
-- ALTER TABLE orders DROP COLUMN IF EXISTS shipping_free_from, DROP COLUMN IF EXISTS shipping_price_per_km, DROP COLUMN IF EXISTS shipping_distance_km;
-- ALTER TABLE user_addresses DROP COLUMN IF EXISTS route_computed_at, DROP COLUMN IF EXISTS route_origin_place_id, DROP COLUMN IF EXISTS route_distance_m, DROP COLUMN IF EXISTS geocoded_at, DROP COLUMN IF EXISTS geocode_status;
-- ALTER TABLE store_settings DROP COLUMN IF EXISTS shipping_policy, DROP COLUMN IF EXISTS depot_place_id, DROP COLUMN IF EXISTS depot_address;
-- DROP TRIGGER IF EXISTS update_shipping_channel_settings_updated_at ON shipping_channel_settings;
-- DROP TABLE IF EXISTS shipping_channel_settings;
-- DELETE FROM shipping_carriers WHERE code = 'flete_valplas';
