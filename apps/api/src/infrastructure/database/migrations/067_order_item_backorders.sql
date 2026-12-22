-- Migration: 067_order_item_backorders
-- Description: Faltantes confirmados (canal bot). Una línea de pedido puede vender unidades sin
--   stock que el equipo autorizó a reponer (`backorder_units`). Al crear el pedido se reserva y
--   descuenta solo lo que hay en stock; las unidades a reponer quedan pendientes hasta que el
--   admin aprieta "Llegó" en el panel (backorder_arrived_at). Desde ese momento la línea cuenta
--   completa (real_quantity) para los triggers de stock.
--
--   Unidades que manejan los triggers ("en stock" de la línea):
--     real_quantity - CASE WHEN backorder_arrived_at IS NULL THEN backorder_units ELSE 0 END
--
--   Reescribe (mismo cuerpo, con esas unidades en vez de real_quantity):
--     1. handle_stock_on_item_insert       (última versión: 034)
--     2. deduct_stock_on_payment_confirmed (última versión: 045)
--     3. release_stock_on_order_cancel     (última versión: 047)
--
--   Así un pedido cancelado antes de que llegue el faltante devuelve solo lo reservado o
--   descontado, y uno cancelado después devuelve todo.
--
-- Created: 2026-12-22

-- ============================================================================
-- Columnas
-- ============================================================================
ALTER TABLE order_items
  ADD COLUMN backorder_units INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN backorder_arrived_at TIMESTAMPTZ,
  ADD COLUMN backorder_arrived_by UUID REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE order_items
  ADD CONSTRAINT order_items_backorder_units_range
    CHECK (backorder_units >= 0 AND backorder_units <= real_quantity),
  ADD CONSTRAINT order_items_backorder_arrival_requires_units
    CHECK (backorder_arrived_at IS NULL OR backorder_units > 0);

-- Faltantes pendientes (listado "A reponer" y guardas de estado)
CREATE INDEX idx_order_items_backorder_pending
  ON order_items (product_id)
  WHERE backorder_units > 0 AND backorder_arrived_at IS NULL;

-- ============================================================================
-- handle_stock_on_item_insert (034) con unidades en stock
-- ============================================================================
CREATE OR REPLACE FUNCTION handle_stock_on_item_insert()
RETURNS TRIGGER AS $$
DECLARE
  order_status TEXT;
  available_stock INTEGER;
  stocked_units INTEGER;
BEGIN
  -- Skip if called from admin order edit (stock handled manually in that path)
  IF current_setting('app.skip_stock_trigger', true) = 'true' THEN
    RETURN NEW;
  END IF;

  -- Faltante confirmado (067): solo se reservan/descuentan las unidades que hay en stock
  stocked_units := NEW.real_quantity
    - CASE WHEN NEW.backorder_arrived_at IS NULL THEN NEW.backorder_units ELSE 0 END;

  -- Get the order status
  SELECT status INTO order_status
  FROM orders
  WHERE id = NEW.order_id;

  -- Lock the product row to prevent race conditions
  SELECT (stock - reserved_stock) INTO available_stock
  FROM products
  WHERE id = NEW.product_id
  FOR UPDATE;

  IF available_stock < stocked_units THEN
    RAISE EXCEPTION 'Stock insuficiente para el producto %. Disponible: %, Solicitado: %',
      NEW.product_id, available_stock, stocked_units
      USING ERRCODE = 'check_violation';
  END IF;

  IF order_status = 'payment_confirmed' OR order_status = 'processing' THEN
    -- Deduct actual units from stock directly (admin order / confirmed payment)
    UPDATE products
    SET stock = stock - stocked_units
    WHERE id = NEW.product_id;
  ELSE
    -- Normal order pending payment: reserve actual units
    UPDATE products
    SET reserved_stock = reserved_stock + stocked_units
    WHERE id = NEW.product_id;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ============================================================================
-- deduct_stock_on_payment_confirmed (045) con unidades en stock
-- ============================================================================
CREATE OR REPLACE FUNCTION deduct_stock_on_payment_confirmed()
RETURNS TRIGGER AS $$
DECLARE
  item RECORD;
BEGIN
  -- Only execute when status changes to 'payment_confirmed'
  IF NEW.status = 'payment_confirmed' AND OLD.status != 'payment_confirmed' THEN
    FOR item IN
      SELECT product_id,
             real_quantity
               - CASE WHEN backorder_arrived_at IS NULL THEN backorder_units ELSE 0 END
               AS stocked_units
      FROM order_items
      WHERE order_id = NEW.id
    LOOP
      -- Deduct actual units from both stock and reserved_stock
      UPDATE products
      SET
        stock = stock - item.stocked_units,
        reserved_stock = reserved_stock - item.stocked_units
      WHERE id = item.product_id;
    END LOOP;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ============================================================================
-- release_stock_on_order_cancel (047) con unidades en stock
-- ============================================================================
CREATE OR REPLACE FUNCTION release_stock_on_order_cancel()
RETURNS TRIGGER AS $$
DECLARE
  item RECORD;
  was_payment_confirmed BOOLEAN;
BEGIN
  IF NEW.status IN ('cancelled', 'failed')
     AND OLD.status NOT IN ('cancelled', 'failed') THEN
    was_payment_confirmed := (OLD.status = 'payment_confirmed' OR
                              OLD.status = 'processing' OR
                              OLD.status = 'ready_to_ship' OR
                              OLD.status = 'shipped');

    FOR item IN
      SELECT product_id,
             real_quantity
               - CASE WHEN backorder_arrived_at IS NULL THEN backorder_units ELSE 0 END
               AS stocked_units
      FROM order_items
      WHERE order_id = NEW.id
    LOOP
      IF was_payment_confirmed THEN
        -- Payment was confirmed: stock was decremented, reserved_stock is 0
        UPDATE products
        SET stock = stock + item.stocked_units
        WHERE id = item.product_id;
      ELSE
        -- Payment never confirmed: only reserved_stock was incremented
        UPDATE products
        SET reserved_stock = reserved_stock - item.stocked_units
        WHERE id = item.product_id;
      END IF;
    END LOOP;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Rollback SQL (commented for reference)
-- 1. Restaurar las funciones antes de borrar las columnas (las nuevas las referencian):
--    handle_stock_on_item_insert       → cuerpo de 034_fix_stock_triggers_real_quantity.sql
--    deduct_stock_on_payment_confirmed → cuerpo de 045_fix_deduct_stock_real_quantity.sql
--    release_stock_on_order_cancel     → cuerpo de 047_release_stock_on_order_failed.sql
--    Ojo: con faltantes pendientes, cancelar después del rollback devolvería unidades que nunca
--    se reservaron. Reponer o cancelar esos pedidos antes.
-- 2. Columnas:
-- DROP INDEX IF EXISTS idx_order_items_backorder_pending;
-- ALTER TABLE order_items DROP CONSTRAINT IF EXISTS order_items_backorder_arrival_requires_units;
-- ALTER TABLE order_items DROP CONSTRAINT IF EXISTS order_items_backorder_units_range;
-- ALTER TABLE order_items DROP COLUMN IF EXISTS backorder_arrived_by;
-- ALTER TABLE order_items DROP COLUMN IF EXISTS backorder_arrived_at;
-- ALTER TABLE order_items DROP COLUMN IF EXISTS backorder_units;
