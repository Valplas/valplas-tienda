import { describe, it, expect } from 'vitest';
import {
  buildCopyPlan,
  ENSURE_CHANNEL_ROWS_SQL,
  needsChannelRows,
  CATALOG_TABLES,
  dbIdentity,
  ORDER_TABLES,
  type SchemaSnapshot,
  type TableMeta
} from '../../infrastructure/database/scripts/prod-to-dev-plan.js';

function table(
  name: string,
  columns: Array<string | Partial<TableMeta['columns'][number]>>
): TableMeta {
  return {
    name,
    primaryKey: ['id'],
    columns: columns.map((col) =>
      typeof col === 'string'
        ? { name: col, generated: false, required: false }
        : { generated: false, required: false, name: '', ...col }
    )
  };
}

function schema(...tables: TableMeta[]): SchemaSnapshot {
  return new Map(tables.map((t) => [t.name, t]));
}

describe('buildCopyPlan', () => {
  it('copies the shared columns and lets dev-only columns take their default', () => {
    const source = schema(table('orders', ['id', 'total']));
    const target = schema(table('orders', ['id', 'total', 'sales_channel']));

    const plan = buildCopyPlan(source, target);

    expect(plan.errors).toEqual([]);
    expect(plan.copy).toEqual([
      {
        table: 'orders',
        columns: ['id', 'total'],
        defaulted: ['sales_channel'],
        primaryKey: ['id']
      }
    ]);
  });

  it('never inserts into generated columns', () => {
    const source = schema(
      table('order_items', ['id', 'qty', { name: 'revenue', generated: true }])
    );
    const target = schema(
      table('order_items', ['id', 'qty', { name: 'revenue', generated: true }])
    );

    const plan = buildCopyPlan(source, target);

    expect(plan.copy[0].columns).toEqual(['id', 'qty']);
    expect(plan.copy[0].defaulted).toEqual([]);
  });

  it('keeps schema_migrations untouched and empties refresh_tokens without copying it', () => {
    const tables = [table('schema_migrations', ['id']), table('refresh_tokens', ['id'])];
    const plan = buildCopyPlan(schema(...tables), schema(...tables));

    expect(plan.truncate).toEqual(['refresh_tokens']);
    expect(plan.copy).toEqual([]);
  });

  it('empties tables that only exist in dev', () => {
    const source = schema(table('orders', ['id']));
    const target = schema(table('orders', ['id']), table('outbound_webhook_events', ['id']));

    const plan = buildCopyPlan(source, target);

    expect(plan.errors).toEqual([]);
    expect(plan.truncate).toEqual(['orders', 'outbound_webhook_events']);
    expect(plan.targetOnly).toEqual(['outbound_webhook_events']);
    expect(plan.copy.map((c) => c.table)).toEqual(['orders']);
  });

  it('fails when prod has a table dev lacks (dev is missing migrations)', () => {
    const plan = buildCopyPlan(
      schema(table('orders', ['id']), table('coupons', ['id'])),
      schema(table('orders', ['id']))
    );

    expect(plan.errors).toEqual([expect.stringContaining('coupons')]);
  });

  it('fails when prod has a column dev lacks, instead of dropping data', () => {
    const plan = buildCopyPlan(
      schema(table('products', ['id', 'weight'])),
      schema(table('products', ['id']))
    );

    expect(plan.errors).toEqual([expect.stringContaining('products.weight')]);
  });

  it('fails when a dev-only column is NOT NULL without default', () => {
    const plan = buildCopyPlan(
      schema(table('users', ['id'])),
      schema(table('users', ['id', { name: 'tenant_id', required: true }]))
    );

    expect(plan.errors).toEqual([expect.stringContaining('users.tenant_id')]);
  });

  it('keeps the dev catalog_state so its version never goes back', () => {
    const tables = [table('products', ['id']), table('catalog_state', ['id', 'version'])];
    const plan = buildCopyPlan(schema(...tables), schema(...tables));

    expect(plan.truncate).toEqual(['products']);
    expect(plan.copy.map((c) => c.table)).toEqual(['products']);
  });

  it('empties everything with a single TRUNCATE when copying the whole database', () => {
    const tables = [table('orders', ['id'])];

    expect(buildCopyPlan(schema(...tables), schema(...tables)).strategy).toBe('truncate');
  });

  describe('scoped to a set of tables', () => {
    const only = new Set(['products', 'brands']);

    it('copies and empties only the tables in scope', () => {
      const tables = [
        table('products', ['id']),
        table('brands', ['id']),
        table('orders', ['id']),
        table('users', ['id'])
      ];

      const plan = buildCopyPlan(schema(...tables), schema(...tables), only);

      expect(plan.errors).toEqual([]);
      expect(plan.copy.map((c) => c.table)).toEqual(['brands', 'products']);
      expect(plan.truncate).toEqual(['brands', 'products']);
      expect(plan.targetOnly).toEqual([]);
    });

    it('deletes instead of truncating, because tables out of scope still reference them', () => {
      const tables = [table('products', ['id']), table('brands', ['id'])];

      expect(buildCopyPlan(schema(...tables), schema(...tables), only).strategy).toBe('delete');
    });

    it('ignores schema differences in tables out of scope', () => {
      const plan = buildCopyPlan(
        schema(
          table('products', ['id']),
          table('brands', ['id']),
          table('users', ['id', 'tenant_id']),
          table('coupons', ['id'])
        ),
        schema(table('products', ['id']), table('brands', ['id']), table('users', ['id'])),
        only
      );

      expect(plan.errors).toEqual([]);
    });

    it('still fails on schema differences in tables in scope', () => {
      const plan = buildCopyPlan(
        schema(table('products', ['id', 'weight']), table('brands', ['id'])),
        schema(table('products', ['id']), table('brands', ['id'])),
        only
      );

      expect(plan.errors).toEqual([expect.stringContaining('products.weight')]);
    });

    it('fails when a table in scope is missing in prod or in dev', () => {
      const missingInProd = buildCopyPlan(
        schema(table('products', ['id'])),
        schema(table('products', ['id']), table('brands', ['id'])),
        only
      );
      const missingInDev = buildCopyPlan(
        schema(table('products', ['id']), table('brands', ['id'])),
        schema(table('products', ['id'])),
        only
      );

      expect(missingInProd.errors).toEqual([expect.stringContaining('brands')]);
      expect(missingInDev.errors).toEqual([expect.stringContaining('brands')]);
    });
  });
});

describe('ORDER_TABLES', () => {
  it('covers orders and what hangs from them, but no users, catalog or counters', () => {
    expect([...ORDER_TABLES].sort()).toEqual([
      'order_items',
      'order_status_history',
      'orders',
      'outbound_webhook_events',
      'shipment_events',
      'shipments'
    ]);
  });

  it('shares no table with the catalog, so both scopes can be combined', () => {
    expect([...ORDER_TABLES].filter((t) => CATALOG_TABLES.has(t))).toEqual([]);
  });
});

describe('CATALOG_TABLES', () => {
  it('covers the catalog and price lists but no customer or sales data', () => {
    expect([...CATALOG_TABLES].sort()).toEqual([
      'attribute_definitions',
      'brands',
      'categories',
      'category_attributes',
      'price_lists',
      'product_attribute_values',
      'product_images',
      'product_price_tiers',
      'products'
    ]);
  });
});

describe('dbIdentity', () => {
  it('reads the Supabase project ref from the pooler user', () => {
    const id = dbIdentity(
      'postgres://postgres.abcdefghij:secret@aws-0-sa-east-1.pooler.supabase.com:5432/postgres'
    );

    expect(id.ref).toBe('abcdefghij');
  });

  it('reads the Supabase project ref from a direct connection host', () => {
    const id = dbIdentity('postgresql://postgres:secret@db.abcdefghij.supabase.co:5432/postgres');

    expect(id.ref).toBe('abcdefghij');
  });

  it('identifies the same database regardless of password or query params', () => {
    const a = dbIdentity('postgres://postgres.ref1:one@host.example.com:5432/postgres');
    const b = dbIdentity('postgres://postgres.ref1:two@HOST.example.com/postgres?sslmode=require');
    const c = dbIdentity('postgres://postgres.ref2:one@host.example.com:5432/postgres');

    expect(a.key).toBe(b.key);
    expect(a.key).not.toBe(c.key);
  });

  it('tells apart two local databases on the same host', () => {
    const a = dbIdentity('postgres://postgres:pw@localhost:5432/valplas');
    const b = dbIdentity('postgres://postgres:pw@localhost:5432/valplas_dev');

    expect(a.ref).not.toBe(b.ref);
  });

  it('never exposes the password', () => {
    const id = dbIdentity('postgres://postgres.ref1:supersecret@host.example.com:5432/postgres');

    expect(JSON.stringify(id)).not.toContain('supersecret');
  });
});

describe('canales de envío tras la copia completa', () => {
  const withTable = schema(table('shipping_channel_settings', ['id', 'channel']));

  it('se garantizan en copia completa si la tabla existe en dev', () => {
    expect(needsChannelRows(undefined, withTable)).toBe(true);
    expect(needsChannelRows(undefined, schema())).toBe(false);
  });

  it('no se tocan en copias parciales', () => {
    expect(needsChannelRows(CATALOG_TABLES, withTable)).toBe(false);
    expect(needsChannelRows(ORDER_TABLES, withTable)).toBe(false);
  });

  it('el SQL es idempotente e inserta ambos canales inactivos', () => {
    expect(ENSURE_CHANNEL_ROWS_SQL).toContain('ON CONFLICT (channel) DO NOTHING');
    expect(ENSURE_CHANNEL_ROWS_SQL).toContain("('web', false), ('bot', false)");
  });
});
