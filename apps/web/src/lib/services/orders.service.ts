// apps/web/src/lib/services/orders.service.ts

import { get, post, patch } from '../api';
import type { ApiResponse } from '../api';
import type { BranchSnapshot, ServiceType, Shipment, ShipmentStatus } from './shipments.service';

export type OrderStatus =
  | 'pending_payment'
  | 'payment_confirmed'
  | 'processing'
  | 'ready_to_ship'
  | 'delivered'
  | 'cancelled'
  | 'refunded'
  | 'shipped'
  | 'failed';

export interface OrderShippingAddress {
  id: string;
  alias: string;
  street: string;
  streetNumber: string;
  floor: string | null;
  apartment: string | null;
  city: string;
  province: string;
  postcode: string;
}

export interface OrderUser {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  phone: string;
}

export interface OrderStatusHistoryEntry {
  id: string;
  orderId: string;
  status: OrderStatus;
  notes: string | null;
  changedBy: string | null;
  createdAt: string;
}

export interface Order {
  id: string;
  orderNumber: string;
  userId: string;
  status: OrderStatus;
  subtotal: number;
  shippingCost: number;
  /** Distancia cobrada (km); null si el pedido no se cotizó por km */
  shippingDistanceKm?: number | null;
  shippingPricePerKm?: number | null;
  /** Punto de entrega compartido por WhatsApp; null si no hay */
  shippingLatitude?: number | null;
  shippingLongitude?: number | null;
  shippingFreeFrom?: number | null;
  /** Cobro por zona (bot): zona y localidad cobradas; null si se cobró por km */
  shippingZoneName?: string | null;
  shippingZoneLocality?: string | null;
  total: number;
  paymentMethod: string;
  paymentId: string | null;
  /** Notas del cliente al comprar (el bot escribe acá, p. ej. "A reponer: ...") */
  customerNotes?: string | null;
  /** Notas internas: solo llegan en el detalle admin */
  adminNotes?: string | null;
  shippingAddress?: OrderShippingAddress;
  shippingCarrier?: {
    id: string;
    name: string;
  };
  shippingCarrierId?: string | null;
  carrierName?: string | null;
  /** El envío lo gestiona un proveedor externo: la dirección no se puede editar */
  shippingCarrierIsExternal?: boolean;
  /** Canal de venta del pedido: define el canal de la cotización de envío */
  salesChannel?: 'web' | 'whatsapp' | 'admin' | 'legacy';
  items: Array<{
    id: string;
    productId: string;
    productName: string;
    productSku: string;
    quantity: number;
    unitPrice: number;
    subtotal: number;
    presentationLabelSnapshot?: string | null;
    /** Solo en el detalle */
    bundleSizeSnapshot?: number;
    realQuantity?: number;
    /** Unidades vendidas sin stock (faltante confirmado del bot), a reponer */
    backorderUnits?: number;
    /** Cuándo se marcó "Llegó"; null = faltante pendiente */
    backorderArrivedAt?: string | null;
  }>;
  user?: OrderUser;
  trackingNumber?: string | null;
  shippedAt?: string | null;
  deliveredAt?: string | null;
  cancelledAt?: string | null;
  paidAt?: string | null;
  shippingMethod?: ServiceType;
  pickupBranch?: BranchSnapshot | null;
  statusHistory?: OrderStatusHistoryEntry[];
  shipments?: Shipment[];
  /** Solo en listados de pedidos */
  activeShipment?: { id: string; status: ShipmentStatus; trackingNumber: string | null } | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateOrderRequest {
  shippingAddressId: string;
  carrierId: string;
  paymentMethod: 'mercadopago';
  notes?: string;
  items: Array<{ productId: string; quantity: number; priceListId?: string }>;
  payerIdentification?: { type: string; number: string };
}

export interface CreateOrderResponse {
  order: Order;
  paymentUrl?: string; // URL de Mercado Pago para pagar
}

/**
 * Crear una orden desde el carrito actual
 */
export async function createOrder(
  request: CreateOrderRequest
): Promise<ApiResponse<CreateOrderResponse>> {
  return post<CreateOrderResponse>('/orders', {
    shipping_address_id: request.shippingAddressId,
    shipping_carrier_id: request.carrierId,
    payment_method: request.paymentMethod,
    notes: request.notes,
    items: request.items.map((item) => ({
      product_id: item.productId,
      quantity: item.quantity,
      price_list_id: item.priceListId
    })),
    payer_identification: request.payerIdentification
  });
}

/**
 * Obtener todas las órdenes del usuario actual
 */
export async function getUserOrders(): Promise<ApiResponse<Order[]>> {
  return get<Order[]>('/orders/me');
}

/**
 * Obtener orden por ID
 */
export async function getOrderById(id: string): Promise<Order> {
  const response = await get<Order>(`/orders/${id}`);

  if (response.success && response.data) {
    return response.data;
  }

  throw new Error(response.error?.message || 'Error al obtener orden');
}

/**
 * Obtener orden por orderNumber
 */
export async function getOrderByNumber(orderNumber: string): Promise<Order> {
  const response = await get<Order>(`/orders/number/${orderNumber}`);

  if (response.success && response.data) {
    return response.data;
  }

  throw new Error(response.error?.message || 'Error al obtener orden');
}

// ─── Admin ────────────────────────────────────────────────────────────────────

// Valid status transitions (mirrors backend VALID_STATUS_TRANSITIONS)
const ORDER_STATUS_TRANSITIONS: Record<string, string[]> = {
  pending_payment: ['payment_confirmed', 'cancelled', 'failed'],
  payment_confirmed: ['processing', 'refunded', 'cancelled'],
  processing: ['ready_to_ship', 'cancelled'],
  ready_to_ship: ['shipped', 'processing', 'cancelled'],
  shipped: ['delivered', 'cancelled'],
  delivered: ['refunded'],
  cancelled: [],
  refunded: [],
  failed: []
};

export function getValidNextStatuses(currentStatus: string): string[] {
  return ORDER_STATUS_TRANSITIONS[currentStatus] ?? [];
}

export async function getAdminOrders(params?: {
  /** Paginación clásica (OFFSET). Si se omite, se pagina por cursor. */
  page?: number;
  /** Cursor devuelto por la página anterior (solo modo cursor). */
  cursor?: string;
  limit?: number;
  status?: string;
  fromDate?: string;
  toDate?: string;
  search?: string;
  includeItems?: boolean;
}) {
  const query = new URLSearchParams();
  if (params?.page) query.set('page', String(params.page));
  if (params?.cursor) query.set('cursor', params.cursor);
  if (params?.limit) query.set('limit', String(params.limit));
  if (params?.status && params.status !== 'all') query.set('status', params.status);
  if (params?.fromDate) query.set('from_date', params.fromDate);
  if (params?.toDate) query.set('to_date', params.toDate);
  if (params?.search) query.set('search', params.search);
  if (params?.includeItems) query.set('include_items', 'true');

  const qs = query.toString();
  const res = await get<Order[]>(`/orders/admin/all${qs ? `?${qs}` : ''}`);
  if (!res.success || !res.data) {
    return {
      orders: [],
      total: 0,
      totalPages: 0,
      hasMore: false,
      nextCursor: null as string | null
    };
  }
  return {
    orders: res.data,
    // Con cursor el total solo llega en la primera página: ahí es el que se muestra
    total: res.pagination?.total ?? res.data.length,
    totalPages: res.pagination?.totalPages ?? 1,
    hasMore: res.pagination?.hasMore ?? false,
    nextCursor: (res.pagination?.cursor ?? null) as string | null
  };
}

// NOTE: Same endpoint as getOrderById but used from admin context.
// In the future, admin may need a separate admin-scoped endpoint.
export async function getAdminOrderById(id: string): Promise<Order> {
  const res = await get<Order>(`/orders/${id}`);
  if (!res.success || !res.data) throw new Error(res.error?.message ?? 'Pedido no encontrado');
  return res.data;
}

export async function updateOrderStatus(id: string, status: string): Promise<Order> {
  const res = await patch<Order>(`/orders/${id}/status`, { status });
  if (!res.success || !res.data)
    throw new Error(res.error?.message ?? 'Error al actualizar estado');
  return res.data;
}

export interface AdminCreateOrderItem {
  productId: string;
  priceListId: string;
  quantity: number;
}

export async function adminCreateOrder(data: {
  userId: string;
  shippingAddressId?: string;
  items: AdminCreateOrderItem[];
  notes?: string;
  paymentMethod?: string;
}): Promise<Order> {
  const res = await post<Order>('/orders/admin/create', {
    user_id: data.userId,
    shipping_address_id: data.shippingAddressId,
    items: data.items.map((item) => ({
      product_id: item.productId,
      price_list_id: item.priceListId,
      quantity: item.quantity
    })),
    notes: data.notes,
    payment_method: data.paymentMethod
  });
  if (!res.success || !res.data) throw new Error(res.error?.message ?? 'Error al crear pedido');
  return res.data;
}

export interface AdminUpdateOrderItem {
  productId: string;
  priceListId: string;
  quantity: number;
}

/**
 * keep: se mantiene el costo de envío cobrado. recalculate: se cotiza el carrier del pedido para
 * la nueva dirección (el cliente paga/recibe la diferencia).
 */
export type ShippingCostMode = 'keep' | 'recalculate';

export async function adminUpdateOrder(
  id: string,
  data: {
    /** Sin dirección se conserva la del pedido */
    shippingAddressId?: string;
    shippingCostMode?: ShippingCostMode;
    items: AdminUpdateOrderItem[];
  }
): Promise<Order> {
  const res = await patch<Order>(`/orders/admin/${id}`, {
    shipping_address_id: data.shippingAddressId,
    shipping_cost_mode: data.shippingCostMode,
    items: data.items.map((item) => ({
      product_id: item.productId,
      price_list_id: item.priceListId,
      quantity: item.quantity
    }))
  });
  if (!res.success || !res.data)
    throw new Error(res.error?.message ?? 'Error al actualizar pedido');
  return res.data;
}

// ============= FALTANTES (backorders) =============

/** Faltante sin reponer de un pedido activo: una fila por (pedido, producto). */
export interface PendingBackorder {
  orderId: string;
  orderNumber: string;
  orderStatus: OrderStatus;
  orderCreatedAt: string;
  customerFirstName: string | null;
  customerLastName: string | null;
  customerPhone: string | null;
  productId: string;
  productName: string;
  productSku: string;
  /** Unidades a reponer */
  units: number;
  /** Disponible hoy (stock - reservado) */
  availableStock: number;
}

export async function getPendingBackorders(params: { page: number; limit: number }) {
  const res = await get<PendingBackorder[]>(
    `/orders/admin/backorders?page=${params.page}&limit=${params.limit}`
  );
  if (!res.success || !res.data) {
    throw new Error(res.error?.message ?? 'Error al cargar los faltantes');
  }
  return {
    items: res.data,
    total: res.pagination?.total ?? res.data.length,
    totalPages: res.pagination?.totalPages ?? 1
  };
}

export interface BackorderArrivedResult {
  orderId: string;
  orderNumber: string;
  productId: string;
  productName: string;
  units: number;
  receivedUnits: number;
}

/**
 * "Llegó": suma al pedido las unidades a reponer del producto. `receivedUnits` entra primero al
 * stock (0 si ya se cargó desde el producto).
 */
export async function markBackorderArrived(
  orderId: string,
  productId: string,
  receivedUnits: number
): Promise<BackorderArrivedResult> {
  const res = await post<BackorderArrivedResult>(
    `/orders/admin/${orderId}/backorders/${productId}/arrived`,
    { received_units: receivedUnits }
  );
  if (!res.success || !res.data) {
    throw new Error(res.error?.message ?? 'No se pudo marcar el faltante como llegado');
  }
  return res.data;
}
