/**
 * Lógica pura de copy-prod-to-dev.ts: decide qué tablas y columnas se copian comparando el
 * esquema de prod (origen) con el de dev (destino). Sin I/O para poder testearla.
 */

export interface ColumnMeta {
  name: string;
  /** GENERATED ALWAYS: Postgres lo calcula, no se puede insertar. */
  generated: boolean;
  /** NOT NULL sin DEFAULT: si falta en el origen, el INSERT falla. */
  required: boolean;
}

export interface TableMeta {
  name: string;
  columns: ColumnMeta[];
  primaryKey: string[];
}

export type SchemaSnapshot = Map<string, TableMeta>;

export interface TableCopy {
  table: string;
  /** Columnas que se leen de prod y se insertan en dev. */
  columns: string[];
  /** Columnas que solo existen en dev (migraciones no aplicadas en prod): toman su DEFAULT. */
  defaulted: string[];
  primaryKey: string[];
}

export interface CopyPlan {
  copy: TableCopy[];
  /** Tablas de dev que se vacían antes de copiar. */
  truncate: string[];
  /**
   * Cómo se vacían: copia completa → un solo TRUNCATE. Copia parcial → DELETE, porque TRUNCATE
   * falla si una tabla fuera del alcance las referencia (order_items → products).
   */
  strategy: 'truncate' | 'delete';
  /** Tablas que solo existen en dev: se vacían y quedan vacías. */
  targetOnly: string[];
  errors: string[];
}

/**
 * Catálogo y precios: lo que se vende, sin clientes ni pedidos. Ninguna de estas tablas apunta a
 * users/orders; desde afuera las referencian order_items (product_id, price_list_id) y banners.
 */
export const CATALOG_TABLES: ReadonlySet<string> = new Set([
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

/**
 * Pedidos y lo que cuelga de ellos. Apuntan a users, user_addresses, products y price_lists, que
 * quedan como están en dev: si falta alguno, el chequeo de FKs aborta la copia.
 * order_number_counters no se reemplaza: el script deja en dev el mayor entre su contador y el
 * de prod (dev suele ir adelante por los tests), así un pedido nuevo de dev nunca repite un
 * número que ya usó prod.
 */
export const ORDER_TABLES: ReadonlySet<string> = new Set([
  'order_items',
  'order_status_history',
  'orders',
  'outbound_webhook_events',
  'shipment_events',
  'shipments'
]);

/**
 * Cada base conserva su historial de migraciones y su versión de catálogo (catalog_state): la
 * de prod puede ser menor, y si la versión baja los clientes que cachean por versión (bot) no
 * se enteran del cambio. El script la incrementa después de copiar.
 */
const KEEP_IN_TARGET = new Set(['schema_migrations', 'catalog_state']);
/** Sesiones: no sirven fuera de su entorno. Se vacían en dev pero no se copian. */
const NEVER_COPY = new Set([...KEEP_IN_TARGET, 'refresh_tokens']);

/** `only`: copiar solo esas tablas (p. ej. CATALOG_TABLES); el resto de dev queda intacto. */
export function buildCopyPlan(
  source: SchemaSnapshot,
  target: SchemaSnapshot,
  only?: ReadonlySet<string>
): CopyPlan {
  const errors: string[] = [];
  const copy: TableCopy[] = [];
  const inScope = (name: string) => !only || only.has(name);

  for (const name of [...source.keys()].sort()) {
    if (NEVER_COPY.has(name) || !inScope(name)) continue;
    if (!target.has(name)) {
      errors.push(`La tabla ${name} existe en prod pero no en dev: correr las migraciones en dev.`);
    }
  }
  for (const name of [...(only ?? [])].sort()) {
    if (!source.has(name)) errors.push(`La tabla ${name} no existe en prod.`);
  }

  for (const [name, targetTable] of [...target.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const sourceTable = source.get(name);
    if (!sourceTable || NEVER_COPY.has(name) || !inScope(name)) continue;

    const targetColumns = new Map(targetTable.columns.map((col) => [col.name, col]));
    const sourceColumns = new Set(sourceTable.columns.map((col) => col.name));

    for (const col of sourceTable.columns) {
      if (!targetColumns.has(col.name)) {
        errors.push(
          `La columna ${name}.${col.name} existe en prod pero no en dev: correr las migraciones en dev.`
        );
      }
    }

    const columns: string[] = [];
    const defaulted: string[] = [];
    for (const col of targetTable.columns) {
      if (col.generated) continue;
      if (sourceColumns.has(col.name)) {
        columns.push(col.name);
      } else if (col.required) {
        errors.push(`La columna ${name}.${col.name} es NOT NULL sin DEFAULT y prod no la tiene.`);
      } else {
        defaulted.push(col.name);
      }
    }

    copy.push({ table: name, columns, defaulted, primaryKey: targetTable.primaryKey });
  }

  const truncate = [...target.keys()]
    .filter((name) => !KEEP_IN_TARGET.has(name) && inScope(name))
    .sort();
  const targetOnly = truncate.filter((name) => !source.has(name));

  return { copy, truncate, strategy: only ? 'delete' : 'truncate', targetOnly, errors };
}

export interface DbIdentity {
  /** host:puerto/base usuario — dos URLs con la misma key apuntan a la misma base. */
  key: string;
  /** Project ref de Supabase (o host/base si no es Supabase). Se usa para confirmar el destino. */
  ref: string;
  host: string;
}

export function dbIdentity(url: string): DbIdentity {
  const parsed = new URL(url);
  const host = parsed.hostname.toLowerCase();
  const user = decodeURIComponent(parsed.username);
  const database = parsed.pathname.replace(/^\//, '') || 'postgres';
  const port = parsed.port || '5432';

  // Pooler: usuario postgres.<ref>. Conexión directa: host db.<ref>.supabase.co
  const ref =
    user.match(/^[^.]+\.(.+)$/)?.[1] ??
    host.match(/^db\.([^.]+)\.supabase\.co$/)?.[1] ??
    `${host}/${database}`;

  return { key: `${host}:${port}/${database} ${user}`, ref, host };
}

/**
 * Tras una copia COMPLETA, shipping_channel_settings queda con lo que tenga prod (nada, si prod
 * no corrió la migración 062). Este SQL recrea las filas web/bot faltantes inactivas; no pisa
 * las que ya llegaron. Las copias parciales (--catalog/--orders) no tocan esa tabla.
 */
export const ENSURE_CHANNEL_ROWS_SQL = `
  INSERT INTO shipping_channel_settings (channel, is_active)
  VALUES ('web', false), ('bot', false)
  ON CONFLICT (channel) DO NOTHING`;

export function needsChannelRows(only: ReadonlySet<string> | undefined, target: SchemaSnapshot) {
  return !only && target.has('shipping_channel_settings');
}
