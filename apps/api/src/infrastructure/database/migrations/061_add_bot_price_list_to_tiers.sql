-- Migration: 061_add_bot_price_list_to_tiers
-- Description: Lista de precios del bot de WhatsApp por presentación. NULL = el bot no la vende.
--   Única por producto: el bot identifica una presentación por (producto, lista). DEFERRABLE
--   INITIALLY IMMEDIATE: se valida al final de cada sentencia, así un UPDATE masivo puede
--   intercambiar listas entre presentaciones. El trigger product_price_tiers_catalog_bump (056)
--   ya cubre la columna. Sin carga inicial.
-- Created: 2026-12-14

ALTER TABLE product_price_tiers
  ADD COLUMN IF NOT EXISTS bot_price_list_id UUID REFERENCES price_lists(id) ON DELETE RESTRICT;

ALTER TABLE product_price_tiers
  ADD CONSTRAINT product_price_tiers_product_bot_list_key
  UNIQUE (product_id, bot_price_list_id) DEFERRABLE INITIALLY IMMEDIATE;

CREATE INDEX IF NOT EXISTS idx_product_price_tiers_bot_price_list_id
  ON product_price_tiers (bot_price_list_id)
  WHERE bot_price_list_id IS NOT NULL;

-- ROLLBACK:
-- DROP INDEX IF EXISTS idx_product_price_tiers_bot_price_list_id;
-- ALTER TABLE product_price_tiers DROP CONSTRAINT IF EXISTS product_price_tiers_product_bot_list_key;
-- ALTER TABLE product_price_tiers DROP COLUMN IF EXISTS bot_price_list_id;
