-- Migration: 064_address_location_pin
-- Description: Nuevo estado 'pinned' en user_addresses.geocode_status (dirección que Google no
--   pudo ubicar y el cliente ubicó compartiendo su ubicación por WhatsApp). Un 'pinned' exige
--   latitude/longitude. orders guarda el punto de envío para que el chofer navegue a él.
-- Created: 2026-12-16

ALTER TABLE user_addresses DROP CONSTRAINT IF EXISTS user_addresses_geocode_status_check;
ALTER TABLE user_addresses
  ADD CONSTRAINT user_addresses_geocode_status_check
  CHECK (geocode_status IN ('pending', 'located', 'not_found', 'pinned'));

ALTER TABLE user_addresses
  ADD CONSTRAINT user_addresses_pinned_requires_point
  CHECK (geocode_status <> 'pinned' OR (latitude IS NOT NULL AND longitude IS NOT NULL));

ALTER TABLE orders ADD COLUMN IF NOT EXISTS shipping_latitude DECIMAL(10, 8);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS shipping_longitude DECIMAL(11, 8);

-- ROLLBACK:
-- ALTER TABLE orders DROP COLUMN IF EXISTS shipping_longitude;
-- ALTER TABLE orders DROP COLUMN IF EXISTS shipping_latitude;
-- ALTER TABLE user_addresses DROP CONSTRAINT IF EXISTS user_addresses_pinned_requires_point;
-- ALTER TABLE user_addresses DROP CONSTRAINT IF EXISTS user_addresses_geocode_status_check;
-- UPDATE user_addresses SET geocode_status = 'pending', latitude = NULL, longitude = NULL
--   WHERE geocode_status = 'pinned';
-- ALTER TABLE user_addresses
--   ADD CONSTRAINT user_addresses_geocode_status_check
--   CHECK (geocode_status IN ('pending', 'located', 'not_found'));
