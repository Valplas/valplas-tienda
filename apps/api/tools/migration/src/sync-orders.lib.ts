/**
 * Lógica pura de sync-orders.ts: mapea pedidos, ítems, productos y clientes de Valplas Gestión
 * (CRM) a la tienda y decide qué insertar, qué actualizar y qué dejar igual. Sin I/O para poder
 * testearla. Los mapeos replican migrate-orders / migrate-order-items / migrate-products /
 * migrate-clients, salvo donde se indica.
 */
import slugifyLib from 'slugify';

const slugify = (s: string) => slugifyLib(s, { lower: true, strict: true, locale: 'es' });

/** El order_number legacy usa la fecha del pedido en Buenos Aires, como la tienda. */
const TIME_ZONE = 'America/Argentina/Buenos_Aires';

/** OrderStatus del CRM → order_status. El CRM solo emite 0 (pedido entregado). */
export const ORDER_STATUS_MAP: Record<number, string> = { 0: 'delivered' };

export interface CrmOrder {
  OrderID: string;
  ClientID: string;
  OrderNumber: number | string;
  OrderStatus: number;
  OrderDate: Date;
  /** pg devuelve el centinela 'infinity' de Postgres como Infinity. */
  RealDeliveryDate: Date | number | null;
  Amount: string | null;
  TotalAmount: string | null;
  Address: string | null;
}

export interface CrmItem {
  OrderID: string;
  ProductID: string;
  Quantity: number;
  UnitaryPrice: string | null;
  CostPrice: string | null;
  ListPriceID: string | null;
  /** NULL cuando el producto ya no existe en el CRM (LEFT JOIN). */
  ProductName: string | null;
  ProductCode: number | null;
}

export interface CrmProduct {
  ProductID: string;
  Name: string | null;
  Description: string | null;
  Manufacturer: string | null;
  Code: number | null;
  CostPrice: string | null;
  Quantity: number | null;
  IsDeleted: boolean;
  WeightKg: string | null;
  Width: string | null;
  Long: string | null;
  Height: string | null;
  Origin: string | null;
}

export interface CrmClient {
  ClientID: string;
  ClientName: string | null;
  ClientSurname: string | null;
  ClientEmail: string | null;
  ClientPhone: string | null;
  ClientAddress: string | null;
  ClientLocality: string | null;
  IsDeleted: boolean;
  ClientDate: Date | null;
}

export interface MappedOrder {
  id: string;
  user_id: string;
  order_number: string;
  status: string;
  subtotal: string;
  shipping_cost: string;
  total: string;
  shipping_street: string;
  delivered_at: string | null;
  created_at: string;
}

export interface MappedItem {
  order_id: string;
  product_id: string;
  product_name: string;
  product_sku: string;
  quantity: number;
  unit_price: string;
  cost_price_snapshot: string;
  price_list_id: string | null;
}

/** Pedido tal como está en la tienda, con las columnas que el sync compara. */
export interface TargetOrder {
  id: string;
  user_id: string;
  order_number: string;
  status: string;
  subtotal: string;
  shipping_cost: string;
  total: string;
  shipping_street: string;
  delivered_at: Date | null;
  sales_channel: string;
}

export type Skip = { skip: string };

/**
 * Monto → centavos, redondeando a 2 decimales mitad hacia arriba (lejos del cero) como el
 * NUMERIC(12,2) de la tienda. Opera sobre el texto: en float 1.005 * 100 = 100.4999… y
 * Math.round bajaría a 1.00. El CRM guarda 3 decimales.
 */
function toCents(value: string | number | null | undefined): number {
  if (value == null || value === '') return 0;
  const text = String(value).trim();
  const match = text.match(/^(-?)(\d*)(?:\.(\d*))?$/);
  if (!match) return Math.round((Number(text) || 0) * 100);
  const [, sign, whole, fraction = ''] = match;
  const digits = (fraction + '000').slice(0, 3);
  const cents =
    Number(whole || '0') * 100 + Number(digits.slice(0, 2)) + (Number(digits[2]) >= 5 ? 1 : 0);
  return sign ? -cents : cents;
}
const fromCents = (cents: number): string => (cents / 100).toFixed(2);

function validDate(value: Date | number | null): Date | null {
  if (value === null) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function legacyOrderNumber(orderDate: Date, orderNumber: number | string): string {
  // en-CA formatea como YYYY-MM-DD
  const ymd = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  })
    .format(orderDate)
    .replace(/-/g, '');
  return `VLP-${ymd}-${String(orderNumber).padStart(6, '0')}`;
}

export function mapOrder(order: CrmOrder): MappedOrder | Skip {
  const status = ORDER_STATUS_MAP[order.OrderStatus];
  if (!status) {
    return { skip: `OrderStatus ${order.OrderStatus} sin mapear (agregarlo a ORDER_STATUS_MAP)` };
  }
  const subtotal = toCents(order.Amount);
  const total = toCents(order.TotalAmount);
  const deliveredAt = status === 'delivered' ? validDate(order.RealDeliveryDate) : null;

  return {
    id: order.OrderID,
    user_id: order.ClientID,
    order_number: legacyOrderNumber(order.OrderDate, order.OrderNumber),
    status,
    subtotal: fromCents(subtotal),
    shipping_cost: fromCents(Math.max(total - subtotal, 0)),
    total: fromCents(total),
    shipping_street: (order.Address || 'Sin dirección').substring(0, 255),
    delivered_at: deliveredAt?.toISOString() ?? null,
    created_at: order.OrderDate.toISOString()
  };
}

export function productSku(code: number | null, productId: string): string {
  return code != null
    ? String(code).padStart(6, '0')
    : 'AUTO-' + productId.replace(/-/g, '').substring(0, 8).toUpperCase();
}

export function mapItem(item: CrmItem, priceListIds: ReadonlySet<string>): MappedItem | Skip {
  if (item.ProductName === null && item.ProductCode === null) {
    return { skip: `producto ${item.ProductID} no existe en Gestión` };
  }
  // pg puede devolver la cantidad como texto (NUMERIC); en la tienda es un entero positivo
  const quantity = Number(item.Quantity);
  if (!Number.isInteger(quantity) || quantity <= 0) return { skip: `cantidad ${item.Quantity}` };
  const unitPrice = toCents(item.UnitaryPrice);
  if (unitPrice < 0) return { skip: 'precio unitario negativo' };

  return {
    order_id: item.OrderID,
    product_id: item.ProductID,
    product_name: (item.ProductName || 'Producto sin nombre').substring(0, 255),
    product_sku: productSku(item.ProductCode, item.ProductID),
    quantity,
    unit_price: fromCents(unitPrice),
    cost_price_snapshot: fromCents(toCents(item.CostPrice)),
    price_list_id: item.ListPriceID && priceListIds.has(item.ListPriceID) ? item.ListPriceID : null
  };
}

type SignatureItem = Pick<
  MappedItem,
  'product_id' | 'quantity' | 'unit_price' | 'cost_price_snapshot' | 'price_list_id'
>;

/** Firma de los ítems de un pedido: independiente del orden y del formato de los montos. */
export function itemSignature(items: SignatureItem[]): string {
  return items
    .map(
      (i) =>
        `${i.product_id}|${Number(i.quantity)}|${toCents(i.unit_price)}|` +
        `${toCents(i.cost_price_snapshot)}|${i.price_list_id ?? ''}`
    )
    .sort()
    .join('\n');
}

function changedFields(mapped: MappedOrder, current: TargetOrder): string[] {
  const changed: string[] = [];
  if (mapped.user_id !== current.user_id) changed.push('user_id');
  if (mapped.order_number !== current.order_number) changed.push('order_number');
  if (mapped.status !== current.status) changed.push('status');
  for (const key of ['subtotal', 'shipping_cost', 'total'] as const) {
    if (toCents(mapped[key]) !== toCents(current[key])) changed.push(key);
  }
  if (mapped.shipping_street !== current.shipping_street) changed.push('shipping_street');
  if (mapped.delivered_at !== (current.delivered_at?.toISOString() ?? null)) {
    changed.push('delivered_at');
  }
  return changed;
}

export interface PlanInput {
  /** Pedidos vivos del CRM (IsDeleted = false). */
  crmOrders: CrmOrder[];
  crmItems: CrmItem[];
  target: {
    orders: Map<string, TargetOrder>;
    /** order_number → id de todos los pedidos de la tienda. */
    orderNumbers: Map<string, string>;
    /** order_id → itemSignature de sus ítems en la tienda. */
    itemSignatures: Map<string, string>;
    userIds: ReadonlySet<string>;
    productIds: ReadonlySet<string>;
    priceListIds: ReadonlySet<string>;
  };
}

export interface SyncPlan {
  /** Pedidos nuevos y cambiados: van a INSERT ... ON CONFLICT (id) DO UPDATE. */
  upsert: MappedOrder[];
  inserted: number;
  updated: number;
  unchanged: number;
  /** Pedidos existentes cuyos ítems se borran antes de reinsertarlos. */
  replaceItemsFor: string[];
  /** Ítems a insertar: los de los pedidos nuevos y los de replaceItemsFor. */
  items: MappedItem[];
  /** Clientes y productos que la tienda no tiene: crearlos antes de los pedidos. */
  missingClientIds: string[];
  missingProductIds: string[];
  skipped: Array<{ orderNumber: string; reason: string }>;
  skippedItems: Array<{ orderId: string; reason: string }>;
  /** Cuántos pedidos actualizados cambiaron cada campo (items = cambiaron sus ítems). */
  changedFields: Record<string, number>;
}

export function planSync({ crmOrders, crmItems, target }: PlanInput): SyncPlan {
  const plan: SyncPlan = {
    upsert: [],
    inserted: 0,
    updated: 0,
    unchanged: 0,
    replaceItemsFor: [],
    items: [],
    missingClientIds: [],
    missingProductIds: [],
    skipped: [],
    skippedItems: [],
    changedFields: {}
  };

  const itemsByOrder = new Map<string, MappedItem[]>();
  for (const raw of crmItems) {
    const item = mapItem(raw, target.priceListIds);
    if ('skip' in item) {
      plan.skippedItems.push({ orderId: raw.OrderID, reason: item.skip });
      continue;
    }
    const list = itemsByOrder.get(item.order_id) ?? [];
    list.push(item);
    itemsByOrder.set(item.order_id, list);
  }

  const missingClients = new Set<string>();
  const missingProducts = new Set<string>();
  const claimedNumbers = new Map<string, string>();

  for (const order of crmOrders) {
    const mapped = mapOrder(order);
    if ('skip' in mapped) {
      plan.skipped.push({ orderNumber: String(order.OrderNumber), reason: mapped.skip });
      continue;
    }
    const current = target.orders.get(mapped.id);
    if (current && current.sales_channel !== 'legacy') {
      plan.skipped.push({
        orderNumber: mapped.order_number,
        reason: `el id ya es un pedido ${current.sales_channel} de la tienda`
      });
      continue;
    }
    const numberOwner =
      target.orderNumbers.get(mapped.order_number) ?? claimedNumbers.get(mapped.order_number);
    if (numberOwner && numberOwner !== mapped.id) {
      plan.skipped.push({
        orderNumber: mapped.order_number,
        reason: 'otro pedido ya usa ese número'
      });
      continue;
    }
    claimedNumbers.set(mapped.order_number, mapped.id);

    const items = itemsByOrder.get(mapped.id) ?? [];
    let writeItems = false;
    if (!current) {
      plan.inserted++;
      plan.upsert.push(mapped);
      writeItems = true;
    } else {
      const changed = changedFields(mapped, current);
      const itemsChanged = itemSignature(items) !== (target.itemSignatures.get(mapped.id) ?? '');
      if (itemsChanged) changed.push('items');
      if (changed.length === 0) {
        plan.unchanged++;
        continue;
      }
      plan.updated++;
      plan.upsert.push(mapped);
      for (const field of changed) plan.changedFields[field] = (plan.changedFields[field] ?? 0) + 1;
      if (itemsChanged) {
        plan.replaceItemsFor.push(mapped.id);
        writeItems = true;
      }
    }

    if (!target.userIds.has(mapped.user_id)) missingClients.add(mapped.user_id);
    if (writeItems) {
      plan.items.push(...items);
      for (const item of items) {
        if (!target.productIds.has(item.product_id)) missingProducts.add(item.product_id);
      }
    }
  }

  plan.missingClientIds = [...missingClients].sort();
  plan.missingProductIds = [...missingProducts].sort();
  return plan;
}

export interface ProductContext {
  categoryId: string;
  /** Manufacturer en minúsculas → brand_id (brand-mapping.json). */
  brandMapping: Record<string, string>;
  /** Slugs y SKUs usados en la tienda: se van completando con cada producto mapeado. */
  usedSlugs: Set<string>;
  usedSkus: Set<string>;
  now: string;
}

/** Producto que falta en la tienda. Activo salvo que esté borrado en el CRM. */
export function mapProduct(row: CrmProduct, ctx: ProductContext) {
  const sku = productSku(row.Code, row.ProductID);
  if (ctx.usedSkus.has(sku)) {
    throw new Error(
      `El SKU ${sku} (${row.Name}) ya lo usa otro producto de la tienda: revisar a mano.`
    );
  }
  ctx.usedSkus.add(sku);

  const base = slugify(row.Name || 'sin-nombre').substring(0, 200) || 'producto';
  let slug = base;
  for (let i = 2; ctx.usedSlugs.has(slug); i++) slug = `${base}-${i}`;
  ctx.usedSlugs.add(slug);

  const manufacturer = row.Manufacturer?.trim().toLowerCase();
  const decimal = (value: string | null) => (value != null ? Number(value) : null);

  return {
    id: row.ProductID,
    sku,
    name: row.Name || 'Sin nombre',
    slug,
    description: row.Description || null,
    category_id: ctx.categoryId,
    brand_id: manufacturer ? (ctx.brandMapping[manufacturer] ?? null) : null,
    cost_price: fromCents(toCents(row.CostPrice)),
    stock: Math.max(Number(row.Quantity) || 0, 0),
    is_active: !row.IsDeleted,
    deleted_at: row.IsDeleted ? ctx.now : null,
    weight: decimal(row.WeightKg),
    width: decimal(row.Width),
    length: decimal(row.Long),
    height: decimal(row.Height),
    origin: row.Origin?.trim() || null
  };
}

/** "Av. Corrientes 1234 piso 3" → calle, número y el resto como notas. */
export function parseAddress(raw: string): {
  street: string;
  street_number: string;
  notes: string | null;
} {
  const trimmed = raw.trim();
  const match = trimmed.match(/^(.+?)\s+(\d+[\w/]*)(.*)$/);
  if (match) {
    return {
      street: match[1].trim(),
      street_number: match[2].trim(),
      notes: match[3].trim() || null
    };
  }
  return { street: trimmed, street_number: 's/n', notes: null };
}

export interface ClientContext {
  usedUsernames: Set<string>;
  usedEmails: Set<string>;
  usedPhones: Set<string>;
  now: string;
}

/**
 * Cliente que falta en la tienda, como customer legacy. A diferencia de migrate-clients, sin
 * password_hash (NULL): no hereda el placeholder compartido; entra reseteando la contraseña o
 * con Google.
 */
export function mapClient(row: CrmClient, ctx: ClientContext) {
  const firstName = (row.ClientName?.trim() ?? '').substring(0, 100);
  const lastName = (row.ClientSurname?.trim() ?? '').substring(0, 100);

  const base =
    slugify(`${firstName}.${lastName}`)
      .replace(/^\.+|\.+$/g, '')
      .substring(0, 40) || 'cliente';
  let username = base;
  for (let i = 2; ctx.usedUsernames.has(username); i++) username = `${base}${i}`;
  ctx.usedUsernames.add(username);

  let email = row.ClientEmail?.trim().toLowerCase() || null;
  if (!email || ctx.usedEmails.has(email))
    email = `migrado.${row.ClientID.substring(0, 8)}@sinmail.local`;
  ctx.usedEmails.add(email);

  let phone = row.ClientPhone?.trim().substring(0, 20) || null;
  if (phone && ctx.usedPhones.has(phone)) phone = null;
  if (phone) ctx.usedPhones.add(phone);

  const createdAt = row.ClientDate ? row.ClientDate.toISOString() : ctx.now;
  const user = {
    id: row.ClientID,
    email,
    username,
    first_name: firstName,
    last_name: lastName,
    phone,
    password_hash: null,
    role: 'customer',
    is_active: !row.IsDeleted,
    email_verified: false,
    created_at: createdAt,
    deleted_at: row.IsDeleted ? ctx.now : null,
    is_legacy: true,
    signup_channel: 'legacy'
  };

  const rawAddress = row.ClientAddress?.trim() || '';
  const address = rawAddress
    ? {
        user_id: row.ClientID,
        ...parseAddress(rawAddress),
        city: (row.ClientLocality?.trim() || 'Sin especificar').substring(0, 100),
        province: 'Buenos Aires',
        postcode: '0000',
        is_default: true,
        is_active: true,
        created_at: createdAt
      }
    : null;

  return { user, address };
}
