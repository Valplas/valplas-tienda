-- Migration: 063_enable_rls_shipping_channel_settings
-- Description: Habilita Row Level Security en shipping_channel_settings (creada en 062), según la
--   convención de 044_enable_rls_public_tables.sql: toda tabla nueva en public tiene RLS activado
--   y sin políticas. El backend se conecta como owner (postgres, BYPASSRLS), así que no cambia
--   su acceso; solo se cierra el acceso por PostgREST/anon.
-- Created: 2026-12-15

ALTER TABLE shipping_channel_settings ENABLE ROW LEVEL SECURITY;

-- ROLLBACK:
-- ALTER TABLE shipping_channel_settings DISABLE ROW LEVEL SECURITY;
