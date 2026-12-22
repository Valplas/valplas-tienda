// apps/api/src/tests/setup.ts
//
// Limpieza post-test SCOPED a datos creados por los tests:
// - usuarios `*@vitest.local` (ver helpers.ts)
// - usuarios legacy de test `vitest.*@sinmail.local` (createLegacyUser)
// - cuentas absorbidas en un merge de test (email NULL, merged_into_id → usuario de test)
// - carriers de envío con prefijo `vitest-`
// - categorías/marcas con slug `vitest-`
//
// IMPORTANTE: no borrar por `%test.com` — los usuarios seed (cliente@test.com,
// maria@test.com) usan ese dominio y el cleanup viejo los destruía, rompiendo
// cualquier suite que dependiera del seed.

import { afterEach, vi } from 'vitest';
import { query } from '../infrastructure/database/client.js';
import { googleMapsFake } from './fakes/google-maps.fake.js';
import { shippingSettingsFake } from './fakes/shipping-settings.fake.js';
import { shippingZonesFake } from './fakes/shipping-zones.fake.js';

// Ningún test llama a Google real: todo el módulo se reemplaza por el fake.
vi.mock(
  '../infrastructure/external/google-maps/index.js',
  () => import('./fakes/google-maps.fake.js')
);

// Ningún test escribe las filas reales web/bot ni el depósito: el repositorio se reemplaza por el fake.
vi.mock(
  '../modules/shipping/shipping-settings.repository.js',
  () => import('./fakes/shipping-settings.fake.js')
);

// Tampoco las zonas de envío reales: el repositorio de zonas también es un fake en memoria.
vi.mock(
  '../modules/shipping/shipping-zones.repository.js',
  () => import('./fakes/shipping-zones.fake.js')
);

const TEST_USER_MATCH = "(email LIKE '%@vitest.local' OR email LIKE 'vitest.%@sinmail.local')";
const TEST_USERS = `SELECT id FROM users WHERE ${TEST_USER_MATCH}
  OR merged_into_id IN (SELECT id FROM users WHERE ${TEST_USER_MATCH})`;
const TEST_ORDERS = `SELECT id FROM orders WHERE user_id IN (${TEST_USERS})`;

afterEach(async () => {
  googleMapsFake.reset();
  shippingSettingsFake.reset();
  shippingZonesFake.reset();
  // Orden: hijos → padres (FKs sin CASCADE en varios casos)
  await query(`DELETE FROM refresh_tokens WHERE user_id IN (${TEST_USERS})`);
  await query(`DELETE FROM order_items WHERE order_id IN (${TEST_ORDERS})`);
  await query(`DELETE FROM order_status_history WHERE order_id IN (${TEST_ORDERS})`);
  await query(`DELETE FROM orders WHERE user_id IN (${TEST_USERS})`);
  await query(`DELETE FROM user_addresses WHERE user_id IN (${TEST_USERS})`);
  // Absorbidas primero: su merged_into_id apunta a usuarios de test
  await query(
    `DELETE FROM users WHERE merged_into_id IN (SELECT id FROM users WHERE ${TEST_USER_MATCH})`
  );
  await query(`DELETE FROM users WHERE ${TEST_USER_MATCH}`);
  await query("DELETE FROM shipping_carriers WHERE code LIKE 'vitest-%'");
  // Banners antes que categorías (link_category_id es SET NULL, pero así no
  // quedan banners de test apuntando a nada)
  await query("DELETE FROM banners WHERE title LIKE 'vitest-%'");
  // Productos de test (createTestProduct) antes que categorías; los tiers caen por CASCADE.
  // order_items.product_id es RESTRICT, pero sus filas de test ya se borraron arriba.
  await query("DELETE FROM products WHERE sku LIKE 'VITEST-%'");
  // Listas de precios de test (createTestPriceList): los tiers que las usan ya cayeron con los productos
  await query("DELETE FROM price_lists WHERE name LIKE 'vitest-%'");
  // Definiciones de atributos de test: después de productos (valores RESTRICT), antes de categorías
  await query("DELETE FROM attribute_definitions WHERE key LIKE 'vitest\\_%'");
  await query("DELETE FROM categories WHERE slug LIKE 'vitest-%'");
  // Marcas de test: después de productos (brand_id)
  await query("DELETE FROM brands WHERE slug LIKE 'vitest-%'");
});
