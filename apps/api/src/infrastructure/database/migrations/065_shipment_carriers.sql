-- Migration: 065_shipment_carriers
-- Description: Envíos multi-transportista. shipments.carrier_code deja de tener default
--   'andreani' (lo escribe siempre el adapter del transportista) y pasa a ser FK a
--   shipping_carriers(code): admite cualquier transportista dado de alta, incluido el propio
--   (flete_valplas), sin una lista cerrada que haya que tocar al sumar uno nuevo.
--   andreani_state se renombra a carrier_state. Seed: Correo Argentino (externo), apagado por
--   el admin hasta que se habilite explícitamente desde /admin/envios.
-- Created: 2026-12-21

ALTER TABLE shipments RENAME COLUMN andreani_state TO carrier_state;

-- Mismo largo que shipping_carriers.code (VARCHAR(50)): el ON UPDATE CASCADE no puede truncar.
ALTER TABLE shipments ALTER COLUMN carrier_code TYPE VARCHAR(50);
ALTER TABLE shipments ALTER COLUMN carrier_code DROP DEFAULT;

-- La FK falla si hay códigos huérfanos: se cortan acá con un mensaje claro.
DO $$
DECLARE
  orphans TEXT;
BEGIN
  SELECT string_agg(DISTINCT s.carrier_code, ', ')
    INTO orphans
  FROM shipments s
  LEFT JOIN shipping_carriers c ON c.code = s.carrier_code
  WHERE c.id IS NULL;
  IF orphans IS NOT NULL THEN
    RAISE EXCEPTION 'shipments.carrier_code sin transportista en shipping_carriers: %', orphans;
  END IF;
END $$;

ALTER TABLE shipments
  ADD CONSTRAINT shipments_carrier_code_fkey
  FOREIGN KEY (carrier_code) REFERENCES shipping_carriers(code)
  ON UPDATE CASCADE ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS idx_shipments_carrier_code ON shipments (carrier_code);

INSERT INTO shipping_carriers (name, code, is_active, is_external)
VALUES ('Correo Argentino', 'correo_argentino', false, true)
ON CONFLICT (code) DO UPDATE SET is_external = true;

-- Rollback SQL (commented for reference)
-- DELETE FROM shipping_carriers WHERE code = 'correo_argentino'
--   AND NOT EXISTS (SELECT 1 FROM shipments WHERE carrier_code = 'correo_argentino');
-- DROP INDEX IF EXISTS idx_shipments_carrier_code;
-- ALTER TABLE shipments DROP CONSTRAINT IF EXISTS shipments_carrier_code_fkey;
-- ALTER TABLE shipments ALTER COLUMN carrier_code SET DEFAULT 'andreani';
-- ALTER TABLE shipments ALTER COLUMN carrier_code TYPE VARCHAR(30);
-- ALTER TABLE shipments RENAME COLUMN carrier_state TO andreani_state;
