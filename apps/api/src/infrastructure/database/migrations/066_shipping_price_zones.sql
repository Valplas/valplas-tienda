-- Migration: 066_shipping_price_zones
-- Description: Envío por zonas para el canal bot (pedido del negocio 2026-12-20). Cada zona tiene
--   localidades, compra mínima (envío gratis desde) y costo fijo. shipping_channel_settings suma
--   pricing_mode (per_km | per_zone; per_zone solo en el bot). orders guarda el snapshot de la zona
--   cobrada. user_addresses guarda localidad/partido/provincia que devolvió Google (respaldo del
--   reconocimiento de zona). Las zonas arrancan vacías: las carga el negocio desde el panel.
--   Nombres distintos de las tablas viejas shipping_zones/zone_postcodes/shipping_rates (012/013,
--   sin uso).
-- Created: 2026-12-22

-- ============================================================================
-- TABLE: shipping_price_zones
-- ============================================================================
CREATE TABLE IF NOT EXISTS shipping_price_zones (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name VARCHAR(100) NOT NULL UNIQUE,
  free_shipping_from NUMERIC(12, 2) NOT NULL CHECK (free_shipping_from >= 0),
  -- NULL = sin dato: por debajo de la compra mínima no se puede cotizar (SHIPPING_NOT_CONFIGURED)
  price NUMERIC(12, 2) CHECK (price > 0),
  is_active BOOLEAN NOT NULL DEFAULT true,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_shipping_price_zones_updated_by
  ON shipping_price_zones(updated_by);

CREATE TRIGGER update_shipping_price_zones_updated_at
  BEFORE UPDATE ON shipping_price_zones
  FOR EACH ROW
  EXECUTE FUNCTION update_updated_at_column();

-- ============================================================================
-- TABLE: shipping_price_zone_localities
-- ============================================================================
-- Una fila por nombre reconocido (incluye nombres alternativos: "CABA", "Capital").
-- normalized_name lo calcula la API (normalizeLocality): sin tildes, minúsculas, abreviaturas
-- expandidas y sin artículo inicial. Una localidad pertenece a una sola zona.
CREATE TABLE IF NOT EXISTS shipping_price_zone_localities (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  zone_id UUID NOT NULL REFERENCES shipping_price_zones(id) ON DELETE CASCADE,
  name VARCHAR(100) NOT NULL,
  normalized_name VARCHAR(100) NOT NULL,
  province VARCHAR(50) NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  CONSTRAINT shipping_price_zone_localities_unique UNIQUE (normalized_name, province)
);

CREATE INDEX IF NOT EXISTS idx_shipping_price_zone_localities_zone_id
  ON shipping_price_zone_localities(zone_id);

-- Sin policies: solo la API (service role) accede, como 044/063
ALTER TABLE shipping_price_zones ENABLE ROW LEVEL SECURITY;
ALTER TABLE shipping_price_zone_localities ENABLE ROW LEVEL SECURITY;

-- ============================================================================
-- shipping_channel_settings: modo de cobro
-- ============================================================================
ALTER TABLE shipping_channel_settings
  ADD COLUMN IF NOT EXISTS pricing_mode VARCHAR(10) NOT NULL DEFAULT 'per_km';

ALTER TABLE shipping_channel_settings
  DROP CONSTRAINT IF EXISTS shipping_channel_settings_pricing_mode_check;
ALTER TABLE shipping_channel_settings
  ADD CONSTRAINT shipping_channel_settings_pricing_mode_check
  CHECK (pricing_mode IN ('per_km', 'per_zone'));

-- Por zona solo en el bot: la web sigue cobrando por km
ALTER TABLE shipping_channel_settings
  DROP CONSTRAINT IF EXISTS shipping_channel_settings_zone_only_bot;
ALTER TABLE shipping_channel_settings
  ADD CONSTRAINT shipping_channel_settings_zone_only_bot
  CHECK (channel = 'bot' OR pricing_mode = 'per_km');

-- Activo por zona no necesita precio por km ni distancia máxima
ALTER TABLE shipping_channel_settings
  DROP CONSTRAINT IF EXISTS shipping_channel_settings_active_requires_config;
ALTER TABLE shipping_channel_settings
  ADD CONSTRAINT shipping_channel_settings_active_requires_config CHECK (
    NOT is_active OR (
      carrier_id IS NOT NULL AND (
        pricing_mode = 'per_zone' OR (price_per_km IS NOT NULL AND max_distance_km IS NOT NULL)
      )
    )
  );

-- ============================================================================
-- orders: snapshot de la zona cobrada (shipping_free_from ya existe desde 062)
-- ============================================================================
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS shipping_zone_name VARCHAR(100),
  ADD COLUMN IF NOT EXISTS shipping_zone_locality VARCHAR(100);

-- ============================================================================
-- user_addresses: lo que devolvió Google (respaldo para reconocer la zona)
-- ============================================================================
-- geo_components_at: ya se consultó (aunque no haya venido localidad); evita repetir la consulta.
ALTER TABLE user_addresses
  ADD COLUMN IF NOT EXISTS geo_locality VARCHAR(100),
  ADD COLUMN IF NOT EXISTS geo_partido VARCHAR(100),
  ADD COLUMN IF NOT EXISTS geo_province VARCHAR(100),
  ADD COLUMN IF NOT EXISTS geo_components_at TIMESTAMP WITH TIME ZONE;

-- ============================================================================
-- ROLLBACK:
-- ============================================================================
-- ALTER TABLE user_addresses DROP COLUMN IF EXISTS geo_components_at,
--   DROP COLUMN IF EXISTS geo_province, DROP COLUMN IF EXISTS geo_partido,
--   DROP COLUMN IF EXISTS geo_locality;
-- ALTER TABLE orders DROP COLUMN IF EXISTS shipping_zone_locality,
--   DROP COLUMN IF EXISTS shipping_zone_name;
-- UPDATE shipping_channel_settings SET pricing_mode = 'per_km';
-- ALTER TABLE shipping_channel_settings
--   DROP CONSTRAINT IF EXISTS shipping_channel_settings_active_requires_config;
-- ALTER TABLE shipping_channel_settings
--   ADD CONSTRAINT shipping_channel_settings_active_requires_config CHECK (
--     NOT is_active OR (carrier_id IS NOT NULL AND price_per_km IS NOT NULL AND max_distance_km IS NOT NULL)
--   );
-- ALTER TABLE shipping_channel_settings DROP CONSTRAINT IF EXISTS shipping_channel_settings_zone_only_bot;
-- ALTER TABLE shipping_channel_settings DROP CONSTRAINT IF EXISTS shipping_channel_settings_pricing_mode_check;
-- ALTER TABLE shipping_channel_settings DROP COLUMN IF EXISTS pricing_mode;
-- DROP TABLE IF EXISTS shipping_price_zone_localities;
-- DROP TABLE IF EXISTS shipping_price_zones;
