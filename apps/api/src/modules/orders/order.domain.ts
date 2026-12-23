// apps/api/src/modules/orders/order.domain.ts

import * as orderRepository from './order.repository.js';
import { AppError } from '../../shared/middleware/error.middleware.js';
import {
  quoteShipping,
  quoteErrorToAppError,
  toPricingSnapshot
} from '../shipping/shipping-quote.js';
import { formatKm } from '../shipping/distance-pricing.js';
import { pinnedPoint } from '../shipping/address-distance.js';
import type { GeoPoint } from '../../infrastructure/external/google-maps/index.js';
import { priceOrderItems, pricingProblemToError } from './order-pricing.js';
import { createPaymentLinkForOrder } from './order-payment.js';
import { assertNoPendingBackorders } from './order-backorders.js';
import type { CreateOrderChannelOptions } from './order.repository.js';
import * as addressRepository from '../addresses/address.repository.js';
import * as shippingRepository from '../shipping/shipping.repository.js';
import { findProductsByIds } from '../products/product.repository.js';
import { getTiersForCartItems } from '../cart/cart.repository.js';
import { describeLineTier, presentationSnapshot } from '../catalog/presentation.js';
import { priceChannelForSalesChannel, type PriceChannel } from '../price-lists/price-channel.js';
import { findPriceListsByIds } from '../price-lists/price-list.repository.js';
import type { PoolClient } from 'pg';
import { transaction } from '../../infrastructure/database/client.js';
import { findBlockingByOrderId } from '../shipments/shipment.repository.js';
import {
  CUSTOMER_HIDDEN_SHIPMENT_STATUSES,
  customerVisibleShipments,
  toAdminShipment
} from '../shipments/shipment.view.js';
import { VALID_STATUS_TRANSITIONS } from './order.types.js';
import type {
  Order,
  OrderWithDetails,
  OrderDetailView,
  CreateOrderInput,
  CreateAdminOrderInput,
  UpdateAdminOrderInput,
  UpdateOrderStatusInput,
  OrderFilters,
  OrderStatus
} from './order.types.js';

/**
 * Get user's orders
 */
export async function getUserOrders(userId: string, filters: Omit<OrderFilters, 'user_id'>) {
  const result = await orderRepository.findOrders({
    ...filters,
    user_id: userId,
    // La vista "Mis pedidos" del cliente renderiza la cantidad de items de
    // cada orden — sin esto el front recibe orders sin `items` y explota.
    includeItems: true
  });
  // Las notas internas del admin nunca se exponen al cliente (tampoco en el listado), ni los
  // envíos que el detalle le oculta (fallidos o sin confirmar con el correo).
  return {
    ...result,
    orders: result.orders.map((o) => {
      const visible = stripAdminNotes(o);
      const hidden =
        visible.active_shipment &&
        (CUSTOMER_HIDDEN_SHIPMENT_STATUSES as readonly string[]).includes(
          visible.active_shipment.status
        );
      return hidden ? { ...visible, active_shipment: null } : visible;
    })
  };
}

/**
 * Get all orders (admin only)
 */
export async function getAllOrders(filters: OrderFilters) {
  return orderRepository.findOrders(filters);
}

/**
 * Get order by ID
 */
export async function getOrderById(
  id: string,
  userId: string,
  isAdmin: boolean = false
): Promise<OrderDetailView> {
  const order = await orderRepository.findOrderWithDetails(id);

  if (!order) {
    throw new AppError('ORDER_NOT_FOUND', 'Orden no encontrada', 404);
  }

  // Check ownership unless admin
  if (!isAdmin && order.user_id !== userId) {
    throw new AppError('ORDER_FORBIDDEN', 'No tienes permiso para ver esta orden', 403);
  }

  return toOrderDetailView(order, isAdmin);
}

/** Las notas internas del admin nunca se exponen al cliente. */
function stripAdminNotes<T extends { admin_notes?: string | null }>(order: T): T {
  const copy = { ...order };
  delete (copy as Partial<T>).admin_notes;
  return copy;
}

/** Admin: envíos sin payloads crudos. Cliente: sin notas internas y solo envíos visibles y saneados. */
function toOrderDetailView(order: OrderWithDetails, isAdmin: boolean): OrderDetailView {
  if (isAdmin) return { ...order, shipments: order.shipments.map(toAdminShipment) };
  return { ...stripAdminNotes(order), shipments: customerVisibleShipments(order.shipments) };
}

const SHIPMENT_ACTIVE_CANCEL_MESSAGE =
  'El pedido tiene un envío activo con el transportista. Cancelá el envío antes de cancelar el pedido.';

/** Bloquea la operación sobre el pedido si hay un envío activo con el correo. */
export async function assertNoBlockingShipment(
  orderId: string,
  message: string = SHIPMENT_ACTIVE_CANCEL_MESSAGE,
  client?: PoolClient
): Promise<void> {
  const shipment = await findBlockingByOrderId(orderId, client);
  if (shipment) throw new AppError('SHIPMENT_ACTIVE', message, 409);
}

/**
 * Cancela el pedido en UNA transacción que primero lo bloquea (FOR UPDATE): se serializa con la
 * tx1 del alta de envío (que bloquea el pedido y luego inserta), así no se puede cancelar un
 * pedido mientras otro request le crea un envío. Devuelve null si falló el compare-and-swap.
 */
async function cancelOrderGuarded(
  orderId: string,
  notes: string | undefined,
  userId: string,
  expectedStatus: OrderStatus
): Promise<Order | null> {
  return transaction(async (client) => {
    await client.query('SELECT id FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
    await assertNoBlockingShipment(orderId, undefined, client);
    return orderRepository.updateOrderStatusTx(
      client,
      orderId,
      { status: 'cancelled', notes },
      userId,
      { expectedStatus }
    );
  });
}

/**
 * Get order by order number
 */
export async function getOrderByNumber(
  orderNumber: string,
  userId: string,
  isAdmin: boolean = false
): Promise<OrderDetailView> {
  const order = await orderRepository.findOrderByNumber(orderNumber);

  if (!order) {
    throw new AppError('ORDER_NOT_FOUND', 'Orden no encontrada', 404);
  }

  const orderWithDetails = await orderRepository.findOrderWithDetails(order.id);

  if (!orderWithDetails) {
    throw new AppError('ORDER_OPERATION_FAILED', 'Error al obtener detalles de la orden', 500);
  }

  // Check ownership unless admin
  if (!isAdmin && orderWithDetails.user_id !== userId) {
    throw new AppError('ORDER_FORBIDDEN', 'No tienes permiso para ver esta orden', 403);
  }

  return toOrderDetailView(orderWithDetails, isAdmin);
}

export interface CreateOrderOptions extends CreateOrderChannelOptions {
  /**
   * No crear el link de MP dentro de createOrder: el llamador lo crea después con
   * createPaymentLinkForOrder y decide qué hacer si MP falla (el bot devuelve la orden igual
   * y reintenta el link; el checkout web propaga el error).
   */
  deferPaymentLink?: boolean;
  /**
   * Bot: unidades sin stock autorizadas por producto (faltante confirmado). Las líneas guardan
   * lo que realmente falta y los triggers reservan solo el resto.
   */
  backorderAllowance?: ReadonlyMap<string, number>;
}

/**
 * Create order from cart or items
 */
export async function createOrder(
  userId: string,
  data: CreateOrderInput,
  options: CreateOrderOptions = {}
): Promise<{ order: OrderWithDetails; paymentUrl?: string }> {
  // Validate address belongs to user and is active
  const address = await addressRepository.findAddressById(data.shipping_address_id);
  if (!address || address.user_id !== userId || !address.is_active) {
    throw new AppError('INVALID_SHIPPING_ADDRESS', 'Dirección de envío inválida', 400);
  }

  // Validate shipping carrier exists and is active
  const carrier = await shippingRepository.findCarrierById(data.shipping_carrier_id);
  if (!carrier || !carrier.is_active) {
    throw new AppError('INVALID_CARRIER', 'Transportista inválido', 400);
  }

  // Validate items and calculate totals (batch, sin N+1). El primer problema corta el pedido.
  // El canal de precio lo define el canal de venta; el llamador no lo elige
  const priceChannel = priceChannelForSalesChannel(options.channel ?? 'web');
  const { lines, subtotal, problems } = await priceOrderItems(data.items, {
    priceChannel,
    backorderAllowance: options.backorderAllowance
  });
  if (problems.length > 0) {
    throw pricingProblemToError(problems[0]);
  }
  const itemsWithPrices = lines.map(
    ({ available_stock: _availableStock, item_index: _itemIndex, ...line }) => line
  );

  // Envío por distancia: la MISMA función y canal que la cotización, con el subtotal real del
  // pedido. Corre antes de abrir la transacción (llama a Google, nunca dentro de la DB).
  const { option, error } = await quoteShipping({
    channel: priceChannel,
    address,
    subtotal
  });
  if (error || !option) {
    throw quoteErrorToAppError(
      error ?? { code: 'SHIPPING_UNAVAILABLE', message: 'No pudimos calcular el envío.' }
    );
  }
  if (data.shipping_carrier_id !== option.carrier_id) {
    throw new AppError('INVALID_CARRIER', 'Transportista inválido', 400);
  }
  const shippingCost = option.price;
  const total = subtotal + shippingCost;

  // Create order — snapshot de envío desde la dirección validada (columnas NOT NULL)
  const order = await orderRepository.createOrder(
    userId,
    {
      ...data,
      items: itemsWithPrices
    },
    subtotal,
    shippingCost,
    total,
    {
      shipping_street: address.street,
      shipping_street_number: address.street_number,
      shipping_floor: address.floor ?? null,
      shipping_apartment: address.apartment ?? null,
      shipping_city: address.city,
      shipping_province: address.province,
      shipping_postcode: address.postcode,
      carrier_name: carrier.name,
      shipping_pricing: toPricingSnapshot(option),
      shipping_point: pinnedPoint(address)
    },
    { channel: options.channel, clientReference: options.clientReference }
  );

  // Return with details
  const orderWithDetails = await orderRepository.findOrderWithDetails(order.id);

  if (!orderWithDetails) {
    throw new AppError('ORDER_OPERATION_FAILED', 'Error al crear orden', 500);
  }

  let paymentUrl: string | undefined;
  if (data.payment_method === 'mercadopago' && !options.deferPaymentLink) {
    paymentUrl = await createPaymentLinkForOrder(orderWithDetails, {
      payerIdentification: data.payer_identification
    });
  }

  return { order: orderWithDetails, paymentUrl };
}

/**
 * Update order status
 */
export async function updateOrderStatus(
  orderId: string,
  data: UpdateOrderStatusInput,
  userId: string,
  isAdmin: boolean = false
): Promise<Order> {
  const order = await orderRepository.findOrderById(orderId);

  if (!order) {
    throw new AppError('ORDER_NOT_FOUND', 'Orden no encontrada', 404);
  }

  // Solo admin/owner cambian estados (el controller y la ruta ya lo exigen; defensa en profundidad)
  if (!isAdmin) {
    throw new AppError('ORDER_FORBIDDEN', 'No tienes permiso para modificar esta orden', 403);
  }

  // Otro admin ya aplicó este mismo estado (doble click / request concurrente): conflicto
  if (order.status === data.status) {
    throw new AppError(
      'ORDER_STATUS_CONFLICT',
      'El estado de la orden cambió mientras se procesaba la solicitud',
      409
    );
  }

  // Validate status transition
  const validTransitions = VALID_STATUS_TRANSITIONS[order.status];
  if (!validTransitions.includes(data.status)) {
    throw new AppError(
      'INVALID_STATUS_TRANSITION',
      `Transición de estado inválida: ${order.status} -> ${data.status}. ` +
        `Estados válidos: ${validTransitions.join(', ')}`,
      400
    );
  }

  // Con faltantes sin reponer no hay mercadería para preparar ni despachar
  if (data.status === 'ready_to_ship' || data.status === 'shipped') {
    await assertNoPendingBackorders(
      orderId,
      'El pedido tiene faltantes sin reponer. Marcá "Llegó" antes de prepararlo o enviarlo.'
    );
  }

  // Volver a "En proceso" con un envío vivo dejaría al pedido sin reflejar el envío generado
  if (order.status === 'ready_to_ship' && data.status === 'processing') {
    await assertNoBlockingShipment(
      orderId,
      'El pedido tiene un envío activo con el transportista. Cancelá o descartá el envío antes de volver el pedido a "En proceso".'
    );
  }

  // Compare-and-swap: si otro proceso cambió el estado entre la lectura y el UPDATE, 409.
  // Cancelar además revisa los envíos activos dentro de la misma transacción.
  const updated =
    data.status === 'cancelled'
      ? await cancelOrderGuarded(orderId, data.notes, userId, order.status)
      : await orderRepository.updateOrderStatus(orderId, data, userId, {
          expectedStatus: order.status
        });

  if (!updated) {
    throw new AppError(
      'ORDER_STATUS_CONFLICT',
      'El estado de la orden cambió mientras se procesaba la solicitud',
      409
    );
  }

  return updated;
}

/**
 * Cancel order
 */
export async function cancelOrder(
  orderId: string,
  notes: string,
  userId: string,
  isAdmin: boolean = false
): Promise<Order> {
  const order = await orderRepository.findOrderById(orderId);

  if (!order) {
    throw new AppError('ORDER_NOT_FOUND', 'Orden no encontrada', 404);
  }

  // Check ownership unless admin
  if (!isAdmin && order.user_id !== userId) {
    throw new AppError('ORDER_FORBIDDEN', 'No tienes permiso para cancelar esta orden', 403);
  }

  // El cliente solo puede cancelar mientras el pago está pendiente
  if (!isAdmin && order.status !== 'pending_payment') {
    throw new AppError(
      'ORDER_NOT_CANCELLABLE',
      `No se puede cancelar una orden en estado: ${order.status}`,
      400
    );
  }

  // Check if cancellation is allowed
  const validTransitions = VALID_STATUS_TRANSITIONS[order.status];
  if (!validTransitions.includes('cancelled')) {
    throw new AppError(
      'ORDER_NOT_CANCELLABLE',
      `No se puede cancelar una orden en estado: ${order.status}`,
      400
    );
  }

  const cancelled = await cancelOrderGuarded(orderId, notes, userId, order.status);

  if (!cancelled) {
    throw new AppError(
      'ORDER_STATUS_CONFLICT',
      'El estado de la orden cambió mientras se procesaba la solicitud',
      409
    );
  }

  return isAdmin ? cancelled : stripAdminNotes(cancelled);
}

/**
 * Producto, tamaño de bulto y precio unitario de cada ítem de un pedido admin, resueltos con
 * 3 queries en total (productos, listas de precio y tiers) en vez de 4 por ítem. Sin tier activo
 * para (producto, lista) el pedido admin vende por unidad (bulto = 1). El precio unitario usa la
 * misma fórmula que price-list.service.calculatePrice: costo × (1 + margen/100), truncado.
 */
async function resolveAdminItemPricing(
  items: Array<{ product_id: string; price_list_id: string }>,
  options: {
    priceChannel: PriceChannel;
    /** Líneas ya existentes del pedido por "productId:priceListId": conservan bulto y texto. */
    snapshots?: ReadonlyMap<string, { bundleSize: number; presentationLabel: string | null }>;
  }
) {
  const [products, priceLists, tierMap] = await Promise.all([
    findProductsByIds([...new Set(items.map((i) => i.product_id))]),
    findPriceListsByIds([...new Set(items.map((i) => i.price_list_id))]),
    getTiersForCartItems(
      items.map((i) => ({ productId: i.product_id, priceListId: i.price_list_id })),
      options.priceChannel
    )
  ]);
  const productMap = new Map(products.map((p) => [p.id, p]));
  const priceListMap = new Map(priceLists.map((pl) => [pl.id, pl]));

  return items.map((item) => {
    const product = productMap.get(item.product_id);
    if (!product || !product.isActive) {
      throw new AppError(
        'PRODUCT_NOT_FOUND',
        `Producto ${item.product_id} no encontrado o inactivo`,
        400
      );
    }
    const priceList = priceListMap.get(item.price_list_id);
    if (!priceList) {
      throw new AppError('PRICE_LIST_NOT_FOUND', 'Lista de precios no encontrada', 404);
    }

    const key = `${item.product_id}:${item.price_list_id}`;
    const snapshot = options.snapshots?.get(key);
    const tier = tierMap.get(key);
    const bundleSize = snapshot?.bundleSize ?? tier?.minQuantity ?? 1;
    const costPrice = Number(product.costPrice);
    const unitPrice = Math.trunc(costPrice * (1 + Number(priceList.margin) / 100) * 100) / 100;

    const presentationLabelSnapshot = snapshot
      ? snapshot.presentationLabel
      : presentationSnapshot(
          describeLineTier(
            {
              label: product.unitLabel,
              contentQuantity: product.unitContentQuantity,
              contentLabel: product.unitContentLabel
            },
            {
              priceListId: item.price_list_id,
              minQuantity: bundleSize,
              unitPrice,
              label: tier?.label ?? null
            }
          )
        );

    return { product, bundleSize, unitPrice, costPrice, presentationLabelSnapshot };
  });
}

/**
 * Create order by admin (bypasses shipping validation, uses pre-calculated prices)
 */
export async function createAdminOrder(
  adminId: string,
  data: CreateAdminOrderInput
): Promise<OrderWithDetails> {
  // Validate address if provided
  let addressSnapshot = {
    shipping_street: '',
    shipping_street_number: '',
    shipping_floor: null as string | null,
    shipping_apartment: null as string | null,
    shipping_city: '',
    shipping_province: '',
    shipping_postcode: '',
    shipping_point: null as GeoPoint | null
  };

  if (data.shipping_address_id) {
    const address = await addressRepository.findAddressById(data.shipping_address_id);
    if (!address || address.user_id !== data.user_id || !address.is_active) {
      throw new AppError('INVALID_SHIPPING_ADDRESS', 'Dirección de envío inválida', 400);
    }
    addressSnapshot = {
      shipping_street: address.street,
      shipping_street_number: address.street_number,
      shipping_floor: address.floor ?? null,
      shipping_apartment: address.apartment ?? null,
      shipping_city: address.city,
      shipping_province: address.province,
      shipping_postcode: address.postcode,
      shipping_point: pinnedPoint(address)
    };
  }

  // Validate items, calculate prices server-side, and build totals
  let subtotal = 0;
  const validatedItems = [];

  // Precios, bultos y producto de TODOS los ítems en 3 queries (antes: 4 por ítem)
  const pricing = await resolveAdminItemPricing(data.items, { priceChannel: 'web' });

  for (const [index, item] of data.items.entries()) {
    const {
      product,
      bundleSize: bundleSizeSnapshot,
      unitPrice,
      costPrice,
      presentationLabelSnapshot
    } = pricing[index];

    const availableStock = product.stock - product.reservedStock;
    const realQuantity = item.quantity * bundleSizeSnapshot;

    if (availableStock < realQuantity) {
      throw new AppError(
        'INSUFFICIENT_STOCK',
        `Stock insuficiente para ${product.name}. Disponible: ${availableStock}, requerido: ${realQuantity}`,
        409
      );
    }

    // unit_price / cost_price_snapshot se guardan POR BULTO (igual que el checkout web):
    // el trigger de subtotal y la columna revenue multiplican por quantity (bultos).
    const pricePerBundle = Math.round(unitPrice * bundleSizeSnapshot * 100) / 100;
    const costPerBundle = Math.round(costPrice * bundleSizeSnapshot * 100) / 100;

    subtotal += Math.round(pricePerBundle * item.quantity * 100) / 100;
    validatedItems.push({
      product_id: item.product_id,
      product_name: product.name,
      product_sku: product.sku,
      quantity: item.quantity,
      bundle_size_snapshot: bundleSizeSnapshot,
      real_quantity: realQuantity,
      unit_price: pricePerBundle,
      price_list_id: item.price_list_id,
      cost_price_snapshot: costPerBundle,
      presentation_label_snapshot: presentationLabelSnapshot
    });
  }

  subtotal = Math.round(subtotal * 100) / 100;

  const order = await orderRepository.createAdminOrder(adminId, {
    ...data,
    ...addressSnapshot,
    items: validatedItems,
    subtotal,
    total: subtotal
  });

  const orderWithDetails = await orderRepository.findOrderWithDetails(order.id);
  if (!orderWithDetails) {
    throw new AppError(
      'ORDER_OPERATION_FAILED',
      'Error al obtener detalles de la orden creada',
      500
    );
  }

  return orderWithDetails;
}

type OrderAddressSnapshot = Pick<
  Order,
  | 'shipping_address_id'
  | 'shipping_street'
  | 'shipping_street_number'
  | 'shipping_floor'
  | 'shipping_apartment'
  | 'shipping_city'
  | 'shipping_province'
  | 'shipping_postcode'
>;

const SNAPSHOT_FIELDS = [
  'shipping_street',
  'shipping_street_number',
  'shipping_floor',
  'shipping_apartment',
  'shipping_city',
  'shipping_province',
  'shipping_postcode'
] as const;

function sameShippingSnapshot(a: OrderAddressSnapshot, b: OrderAddressSnapshot): boolean {
  return SNAPSHOT_FIELDS.every((field) => (a[field] ?? '') === (b[field] ?? ''));
}

const formatArs = (amount: number) =>
  `$${amount.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function formatOrderAddress(
  a: Pick<
    Order,
    'shipping_street' | 'shipping_street_number' | 'shipping_city' | 'shipping_postcode'
  >
): string {
  if (!a.shipping_street) return 'sin dirección';
  return `${a.shipping_street} ${a.shipping_street_number}, ${a.shipping_city} (${a.shipping_postcode})`;
}

/** Nota de auditoría de una edición admin: qué cambió en la dirección y en el envío. */
export function buildAdminEditNote(params: {
  previousAddress: string;
  newAddress: string | null;
  carrierName: string | null;
  currentShippingCost: number;
  newShippingCost: number | null;
  /** Km cobrados en la recotización por distancia */
  newDistanceKm?: number | null;
  /** Zona cobrada en la recotización por zona */
  newZoneName?: string | null;
  /** El punto de entrega (pin de WhatsApp) cambió */
  pointChanged?: boolean;
}): string {
  const parts = ['Pedido editado por administrador'];
  if (params.newAddress) {
    parts.push(`Dirección: ${params.previousAddress} → ${params.newAddress}`);
    if (params.pointChanged) parts.push('Punto de entrega actualizado');
    if (params.newShippingCost !== null) {
      const diff = Math.round((params.newShippingCost - params.currentShippingCost) * 100) / 100;
      const diffText =
        diff > 0
          ? `diferencia a cobrar al cliente: ${formatArs(diff)}`
          : diff < 0
            ? `diferencia a favor del cliente: ${formatArs(-diff)}`
            : 'sin diferencia';
      const rule =
        params.newDistanceKm != null
          ? `${formatKm(params.newDistanceKm)} km, `
          : params.newZoneName
            ? `zona ${params.newZoneName}, `
            : '';
      parts.push(
        `Envío recalculado${params.carrierName ? ` (${params.carrierName})` : ''}: ${formatArs(params.currentShippingCost)} → ${formatArs(params.newShippingCost)} (${rule}${diffText})`
      );
    } else if (params.carrierName) {
      parts.push(`Envío: se mantiene el costo de ${formatArs(params.currentShippingCost)}`);
    }
  }
  return parts.join('. ');
}

/**
 * Update order items and/or address (admin only, processing status only)
 */
export async function updateAdminOrder(
  orderId: string,
  data: UpdateAdminOrderInput,
  adminId: string
): Promise<OrderWithDetails> {
  const order = await orderRepository.findOrderById(orderId);
  if (!order) throw new AppError('ORDER_NOT_FOUND', 'Orden no encontrada', 404);
  if (order.status !== 'processing') {
    throw new AppError(
      'ORDER_NOT_EDITABLE',
      'Solo se pueden editar órdenes en estado "En proceso"',
      400
    );
  }
  await assertNoBlockingShipment(
    orderId,
    'El pedido tiene un envío activo con el transportista. Cancelá o descartá el envío antes de editar el pedido.'
  );
  // La edición reinserta los ítems y recalcula el stock con real_quantity completo: con un
  // faltante pendiente descontaría unidades que todavía no llegaron
  await assertNoPendingBackorders(
    orderId,
    'El pedido tiene faltantes sin reponer. Marcá "Llegó" antes de editarlo.'
  );

  // Validate address belongs to the order's user and is active. Sin chequeo de zona: los
  // pedidos del admin pueden ir a direcciones sin cobertura (el front avisa).
  const address = data.shipping_address_id
    ? await addressRepository.findAddressById(data.shipping_address_id)
    : null;
  if (
    data.shipping_address_id &&
    (!address || address.user_id !== order.user_id || !address.is_active)
  ) {
    throw new AppError('INVALID_SHIPPING_ADDRESS', 'Dirección de envío inválida', 400);
  }

  // Sin dirección nueva se conserva el snapshot actual de la orden
  const snapshot: OrderAddressSnapshot = address
    ? {
        shipping_address_id: address.id,
        shipping_street: address.street,
        shipping_street_number: address.street_number,
        shipping_floor: address.floor ?? null,
        shipping_apartment: address.apartment ?? null,
        shipping_city: address.city,
        shipping_province: address.province,
        shipping_postcode: address.postcode
      }
    : {
        shipping_address_id: order.shipping_address_id,
        shipping_street: order.shipping_street,
        shipping_street_number: order.shipping_street_number,
        shipping_floor: order.shipping_floor,
        shipping_apartment: order.shipping_apartment,
        shipping_city: order.shipping_city,
        shipping_province: order.shipping_province,
        shipping_postcode: order.shipping_postcode
      };

  // El punto sigue a la dirección de la orden; sin dirección nueva se conserva el actual
  const shippingPoint: GeoPoint | null = address
    ? pinnedPoint(address)
    : order.shipping_latitude !== null && order.shipping_longitude !== null
      ? { latitude: order.shipping_latitude, longitude: order.shipping_longitude }
      : null;

  // Cambio real: otra dirección, o la misma con datos corregidos desde el backoffice
  const pointChanged =
    (shippingPoint?.latitude ?? null) !== order.shipping_latitude ||
    (shippingPoint?.longitude ?? null) !== order.shipping_longitude;
  const addressChanged =
    address !== null &&
    (address.id !== order.shipping_address_id ||
      !sameShippingSnapshot(snapshot, order) ||
      pointChanged);

  // Carrier externo (ej: Andreani, Correo Argentino): el envío ya está generado con esa dirección
  const carrier = order.shipping_carrier_id
    ? await shippingRepository.findCarrierById(order.shipping_carrier_id)
    : null;
  if (addressChanged && carrier?.is_external) {
    throw new AppError(
      'SHIPPING_ADDRESS_LOCKED',
      `El envío de este pedido lo gestiona ${carrier.name}: la dirección no se puede modificar`,
      400
    );
  }

  // Filter out items with quantity = 0, validate and calculate prices server-side
  const activeItems = data.items.filter((i) => i.quantity > 0);
  if (activeItems.length === 0) {
    throw new AppError(
      'EMPTY_ORDER',
      'El pedido debe tener al menos un producto con cantidad mayor a 0',
      400
    );
  }

  const enrichedItems = [];
  // Precios, bultos y producto de TODOS los ítems en 3 queries (antes: 4 por ítem)
  // Las líneas que ya estaban conservan su bulto (aunque la lista cambie o el pedido sea previo a
  // las listas del bot); las nuevas toman el tier del canal del pedido.
  const snapshots = new Map<string, { bundleSize: number; presentationLabel: string | null }>();
  for (const row of await orderRepository.findOrderItemSnapshots(orderId)) {
    const key = `${row.product_id}:${row.price_list_id}`;
    if (row.price_list_id && !snapshots.has(key)) {
      snapshots.set(key, {
        bundleSize: row.bundle_size_snapshot,
        presentationLabel: row.presentation_label_snapshot
      });
    }
  }
  const pricing = await resolveAdminItemPricing(activeItems, {
    priceChannel: priceChannelForSalesChannel(order.sales_channel),
    snapshots
  });
  for (const [index, item] of activeItems.entries()) {
    const {
      product,
      bundleSize: bundleSizeSnapshot,
      unitPrice,
      costPrice,
      presentationLabelSnapshot
    } = pricing[index];
    const realQuantity = item.quantity * bundleSizeSnapshot;
    // Precio y costo POR BULTO, igual que en createAdminOrder y en el checkout web
    enrichedItems.push({
      product_id: item.product_id,
      product_name: product.name,
      product_sku: product.sku,
      quantity: item.quantity,
      bundle_size_snapshot: bundleSizeSnapshot,
      real_quantity: realQuantity,
      unit_price: Math.round(unitPrice * bundleSizeSnapshot * 100) / 100,
      price_list_id: item.price_list_id,
      cost_price_snapshot: Math.round(costPrice * bundleSizeSnapshot * 100) / 100,
      presentation_label_snapshot: presentationLabelSnapshot
    });
  }

  // Costo de envío: se mantiene el cobrado salvo que el admin elija recotizar para la nueva dirección
  const currentShippingCost = Number(order.shipping_cost);
  let newShippingCost: number | null = null;
  let requote: Awaited<ReturnType<typeof quoteShipping>>['option'] = null;
  if (data.shipping_cost_mode === 'recalculate') {
    if (!address || !addressChanged) {
      throw new AppError(
        'SHIPPING_COST_NOT_RECALCULABLE',
        'Solo se puede recalcular el envío al cambiar la dirección del pedido',
        400
      );
    }
    // Se cotiza ANTES de escribir nada: si falla, la edición completa se rechaza sin cambios
    const quote = await quoteShipping({
      channel: priceChannelForSalesChannel(order.sales_channel),
      address,
      subtotal: orderRepository.calculateAdminOrderSubtotal(enrichedItems)
    });
    if (quote.error || !quote.option) {
      throw quoteErrorToAppError(
        quote.error ?? { code: 'SHIPPING_UNAVAILABLE', message: 'No pudimos calcular el envío.' }
      );
    }
    requote = quote.option;
    newShippingCost = requote.price;
  }

  const updated = await orderRepository.updateAdminOrder(
    orderId,
    {
      items: enrichedItems,
      ...snapshot,
      shipping_point: shippingPoint,
      shipping_cost: newShippingCost,
      ...(requote && {
        shipping_carrier_id: requote.carrier_id,
        carrier_name: requote.carrier_name,
        shipping_pricing: toPricingSnapshot(requote)
      }),
      history_note: buildAdminEditNote({
        previousAddress: formatOrderAddress(order),
        newAddress: addressChanged ? formatOrderAddress(snapshot) : null,
        pointChanged: addressChanged && pointChanged,
        carrierName: requote?.carrier_name ?? carrier?.name ?? null,
        currentShippingCost,
        newShippingCost,
        newDistanceKm: requote?.pricing_mode === 'per_km' ? requote.distance_km : null,
        newZoneName: requote?.pricing_mode === 'per_zone' ? requote.zone_name : null
      })
    },
    adminId
  );

  if (!updated) throw new AppError('ORDER_OPERATION_FAILED', 'Error al actualizar pedido', 500);

  const orderWithDetails = await orderRepository.findOrderWithDetails(orderId);
  if (!orderWithDetails)
    throw new AppError('ORDER_OPERATION_FAILED', 'Error al obtener pedido actualizado', 500);
  return orderWithDetails;
}

/**
 * Get order summary statistics
 */
export async function getUserOrderSummary(userId: string): Promise<{
  total_orders: number;
  pending_payment: number;
  processing: number;
  delivered: number;
}> {
  const [total, pending, processing, delivered] = await Promise.all([
    orderRepository.countUserOrders(userId),
    orderRepository.countUserOrders(userId, 'pending_payment'),
    orderRepository.countUserOrders(userId, 'processing'),
    orderRepository.countUserOrders(userId, 'delivered')
  ]);

  return {
    total_orders: total,
    pending_payment: pending,
    processing,
    delivered
  };
}
