// apps/api/src/modules/shipments/shipment.domain.ts
//
// Envíos tercerizados desde el backoffice: preview, alta, cancelación, rótulo y sucursales, para
// cualquier transportista integrado. Lo genérico (estado del pedido, destinatario, dirección,
// valor declarado) vive acá; lo propio de cada correo, en su adapter (carriers/). El ciclo de
// vida posterior vive en shipment-lifecycle.ts.

import { query, transaction } from '../../infrastructure/database/client.js';
import { AppError } from '../../shared/middleware/error.middleware.js';
import { findOrderById, revertOrderToProcessing } from '../orders/order.repository.js';
import type { Order } from '../orders/order.types.js';
import { assertNoPendingBackorders, findPendingBackorders } from '../orders/order-backorders.js';
import {
  assertCarrierActive,
  assertCarrierOperable,
  getCarrierName,
  listCarriers,
  type CarrierAvailability
} from './carriers/availability.js';
import type {
  CarrierCapabilities,
  CarrierField,
  CarrierOrderContext,
  OrderAddress,
  ShipmentRecipient
} from './carriers/types.js';
import * as shipmentRepository from './shipment.repository.js';
import {
  applyCreateResult,
  carrierUnavailableError,
  guardedCarrierCall,
  handleCreateFailure,
  markCancelled
} from './shipment-lifecycle.js';
import type {
  BranchSnapshot,
  CarrierCode,
  ServiceType,
  Shipment,
  ShipmentPackage
} from './shipment.types.js';
import { toAdminShipment, type AdminShipmentView } from './shipment.view.js';

export { applyCreateResult, pollShipment, refreshShipment } from './shipment-lifecycle.js';
export type { ShipmentRecipient } from './carriers/types.js';

const CREATABLE_ORDER_STATUSES = ['payment_confirmed', 'processing', 'ready_to_ship'];
const CANCELLABLE_STATUSES = ['pending', 'created'];
const DISCARD_MESSAGE = 'Descartado manualmente por un administrador';
const NO_LABEL_STATUSES = ['requesting', 'error', 'rejected', 'cancelled', 'expired'];

export interface ShipmentPreview {
  carrier: { code: CarrierCode; name: string; capabilities: CarrierCapabilities };
  serviceType: ServiceType;
  destinationBranch: BranchSnapshot | null;
  packages: ShipmentPackage[];
  totalKg: number;
  totalVolumeCm3: number;
  fields: CarrierField[];
  recipient: ShipmentRecipient;
  warnings: string[];
  canCreate: boolean;
  blockReason: string | null;
}

export interface CreateShipmentInput {
  carrier: CarrierCode;
  serviceType: ServiceType;
  branchId?: string;
  packages?: (Omit<ShipmentPackage, 'declaredValue'> & { declaredValue?: number })[];
  /** Valores de los campos propios del transportista (preview.fields editables). */
  fields?: Record<string, string>;
}

export interface PreviewOptions {
  carrier: CarrierCode;
  serviceType?: ServiceType;
  branchId?: string;
  fields?: Record<string, string>;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** Dirección del pedido, o null si falta algún dato obligatorio (pedidos sin dirección). */
function orderAddress(o: Order): OrderAddress | null {
  const street = (o.shipping_street ?? '').trim();
  const number = (o.shipping_street_number ?? '').trim();
  const city = (o.shipping_city ?? '').trim();
  const postcode = (o.shipping_postcode ?? '').trim();
  if (!street || !number || !city || !postcode) return null;
  return {
    street,
    number,
    floor: o.shipping_floor?.trim() || null,
    apartment: o.shipping_apartment?.trim() || null,
    city,
    province: o.shipping_province?.trim() || null,
    postcode
  };
}

async function loadRecipient(o: Order): Promise<ShipmentRecipient> {
  const r = await query<{
    first_name: string | null;
    last_name: string | null;
    email: string | null;
    phone: string | null;
  }>('SELECT first_name, last_name, email, phone FROM users WHERE id = $1', [o.user_id]);
  const u = r.rows[0];
  const fullName = [u?.first_name, u?.last_name].filter(Boolean).join(' ').trim();
  return {
    fullName: fullName || 'Cliente Valplas',
    email: u?.email ?? null,
    phone: u?.phone ?? null,
    document: o.recipient_document ?? null
  };
}

async function loadOrder(orderId: string): Promise<Order> {
  const order = await findOrderById(orderId);
  if (!order) throw new AppError('ORDER_NOT_FOUND', 'Pedido no encontrado', 404);
  return order;
}

function withDeclaredValues(
  input: NonNullable<CreateShipmentInput['packages']>,
  subtotal: number
): ShipmentPackage[] {
  const base = round2(subtotal / input.length);
  let allocated = 0;
  return input.map((p, i) => {
    const declaredValue =
      p.declaredValue ?? (i === input.length - 1 ? round2(subtotal - allocated) : base);
    allocated = round2(allocated + declaredValue);
    return { ...p, declaredValue };
  });
}

async function buildContext(
  order: Order,
  opts: {
    serviceType: ServiceType;
    branchId?: string;
    packages?: CreateShipmentInput['packages'];
    fields?: Record<string, string>;
  }
): Promise<CarrierOrderContext> {
  const subtotal = Number(order.subtotal);
  const [recipient, lines] = await Promise.all([
    loadRecipient(order),
    opts.packages ? Promise.resolve([]) : shipmentRepository.findPackageLinesForOrder(order.id)
  ]);
  return {
    order,
    serviceType: opts.serviceType,
    address: orderAddress(order),
    recipient,
    subtotal,
    lines,
    branchId: opts.branchId ?? null,
    packages: opts.packages ? withDeclaredValues(opts.packages, subtotal) : null,
    fields: opts.fields ?? {}
  };
}

export async function previewForOrder(
  orderId: string,
  opts: PreviewOptions
): Promise<ShipmentPreview> {
  const order = await loadOrder(orderId);
  const { adapter, name } = await assertCarrierActive(opts.carrier);
  const serviceType = opts.serviceType ?? order.shipping_method;
  const reasons: string[] = [];

  if (!adapter.capabilities.serviceTypes.includes(serviceType)) {
    reasons.push(`${name} no ofrece esta modalidad de entrega`);
  }
  if (!CREATABLE_ORDER_STATUSES.includes(order.status)) {
    reasons.push('El pedido no está listo para generar el envío (falta confirmar el pago)');
  }
  const existing = await shipmentRepository.findBlockingByOrderId(orderId);
  if (existing) reasons.push('El pedido ya tiene un envío activo');
  const pendingBackorders = await findPendingBackorders(orderId);
  if (pendingBackorders.length > 0) {
    const detail = pendingBackorders
      .map((line) => `${line.units} u. de ${line.product_name}`)
      .join(', ');
    reasons.push(`Faltan reponer ${detail}: marcá "Llegó" cuando entre la mercadería`);
  }

  const ctx = await buildContext(order, { ...opts, serviceType });
  const preview = await guardedCarrierCall(adapter, name, () => adapter.preview(ctx));
  reasons.push(...preview.errors);

  return {
    carrier: { code: adapter.code, name, capabilities: adapter.capabilities },
    serviceType,
    destinationBranch: preview.destinationBranch,
    packages: preview.packages,
    totalKg: preview.totalKg,
    totalVolumeCm3: preview.totalVolumeCm3,
    fields: preview.fields,
    recipient: ctx.recipient,
    warnings: preview.warnings,
    canCreate: reasons.length === 0,
    blockReason: reasons[0] ?? null
  };
}

export async function createForOrder(
  orderId: string,
  input: CreateShipmentInput,
  actorId: string | null
): Promise<Shipment> {
  const order = await loadOrder(orderId);
  if (!CREATABLE_ORDER_STATUSES.includes(order.status)) {
    throw new AppError(
      'SHIPMENT_ORDER_NOT_READY',
      'El pedido debe tener el pago confirmado para generar el envío',
      409
    );
  }
  await assertNoPendingBackorders(
    orderId,
    'El pedido tiene faltantes sin reponer. Marcá "Llegó" antes de generar el envío.'
  );
  const { adapter, name } = await assertCarrierActive(input.carrier);
  const { serviceType } = input;
  if (!adapter.capabilities.serviceTypes.includes(serviceType)) {
    throw new AppError(
      'SHIPMENT_SERVICE_UNSUPPORTED',
      `${name} no ofrece esta modalidad de entrega`,
      422
    );
  }
  const maxPackages = adapter.capabilities.maxPackages;
  if (maxPackages !== null && input.packages && input.packages.length > maxPackages) {
    throw new AppError(
      'SHIPMENT_TOO_MANY_PACKAGES',
      `${name} admite como máximo ${maxPackages} bulto(s) por envío`,
      422
    );
  }

  const ctx = await buildContext(order, input);
  const plan = await guardedCarrierCall(adapter, name, () => adapter.prepareCreate(ctx));

  // tx1: lock del pedido, fila 'requesting' y request_payload. Sin HTTP adentro.
  const shipment = await transaction(async (client) => {
    const locked = await client.query<{ status: string }>(
      'SELECT status FROM orders WHERE id = $1 FOR UPDATE',
      [orderId]
    );
    if (!locked.rows[0] || !CREATABLE_ORDER_STATUSES.includes(locked.rows[0].status)) {
      throw new AppError(
        'SHIPMENT_ORDER_NOT_READY',
        'El pedido ya no está en un estado válido para generar el envío',
        409
      );
    }
    const created = await shipmentRepository.insertRequesting(
      {
        orderId,
        carrierCode: adapter.code,
        serviceType,
        contract: plan.contract,
        channel: plan.channel,
        packages: plan.packages,
        destinationBranch: plan.destinationBranch,
        localidad: plan.localidad,
        quotedPrice: null,
        createdBy: actorId
      },
      client
    );
    return shipmentRepository.updateShipment(
      created.id,
      // Lease: si el proceso muere antes de la respuesta, el job decide (reenvío si el alta es
      // idempotente, 'error' si no).
      {
        request_payload: plan.buildRequest(created.id),
        next_poll_at: new Date(Date.now() + 5 * 60_000)
      },
      client
    );
  });

  // HTTP fuera de transacción
  let outcome;
  try {
    outcome = await adapter.createOrder(shipment.request_payload);
  } catch (e) {
    const failure = await handleCreateFailure(shipment, e);
    if (failure.error) throw failure.error;
    return failure.shipment;
  }
  return applyCreateResult(shipment.id, outcome);
}

export async function cancelShipment(shipmentId: string): Promise<Shipment> {
  const s = await shipmentRepository.findById(shipmentId);
  if (!s) throw new AppError('SHIPMENT_NOT_FOUND', 'Envío no encontrado', 404);
  if (!CANCELLABLE_STATUSES.includes(s.status) || !s.tracking_number) {
    throw new AppError(
      'SHIPMENT_NOT_CANCELLABLE',
      'El envío ya no se puede cancelar (fue admitido o ya está cerrado)',
      409
    );
  }
  const { adapter, name } = await assertCarrierOperable(s.carrier_code);

  let result: 'cancelled' | 'cancelling';
  try {
    result = await adapter.cancel(s);
  } catch (e) {
    if (e instanceof AppError) throw e;
    if (adapter.isCarrierError(e) && !adapter.isRetryable(e)) {
      throw new AppError('SHIPMENT_NOT_CANCELLABLE', adapter.describeCancelRejection(e), 409);
    }
    if (adapter.isCarrierError(e)) throw carrierUnavailableError(name, adapter.code, e);
    throw e;
  }

  if (result === 'cancelled') {
    return transaction(async (client) => {
      const fresh = await shipmentRepository.findById(s.id, client, true);
      if (!fresh) throw new AppError('SHIPMENT_NOT_FOUND', 'Envío no encontrado', 404);
      return markCancelled(client, fresh, name, null);
    });
  }

  return shipmentRepository.updateShipment(s.id, {
    status: 'cancelling',
    next_poll_at: new Date(Date.now() + 15 * 60_000),
    error_message: null
  });
}

/**
 * Descarta un envío trabado ('requesting' o 'cancelling') solo en la base local, sin llamar al
 * transportista. Libera el pedido para poder regenerar el envío.
 */
export async function discardShipment(shipmentId: string): Promise<Shipment> {
  return transaction(async (client) => {
    const s = await shipmentRepository.findById(shipmentId, client, true);
    if (!s) throw new AppError('SHIPMENT_NOT_FOUND', 'Envío no encontrado', 404);
    if (s.status !== 'requesting' && s.status !== 'cancelling') {
      throw new AppError(
        'SHIPMENT_NOT_DISCARDABLE',
        'Solo se pueden descartar envíos trabados en "solicitando" o "cancelando"',
        409
      );
    }
    const updated = await shipmentRepository.updateShipment(
      s.id,
      {
        status: s.status === 'requesting' ? 'error' : 'cancelled',
        cancelled_at: s.status === 'cancelling' ? new Date() : undefined,
        error_message: DISCARD_MESSAGE,
        next_poll_at: null
      },
      client
    );
    const name = await getCarrierName(s.carrier_code, client);
    await revertOrderToProcessing(
      client,
      s.order_id,
      `Envío ${name} descartado manualmente`,
      s.tracking_number
    );
    return updated;
  });
}

/** Respuesta admin de un envío: con eventos, nombre del transportista y tracking_url. */
export async function toAdminView(s: Shipment): Promise<AdminShipmentView> {
  const [events, carrierName] = await Promise.all([
    shipmentRepository.findEvents(s.id),
    getCarrierName(s.carrier_code)
  ]);
  return toAdminShipment({ ...s, events, carrier_name: carrierName });
}

/** Transportistas disponibles para crear envíos (activos por entorno y admin), sin secretos. */
export async function getIntegrationConfig(): Promise<{
  carriers: Pick<CarrierAvailability, 'code' | 'name' | 'envMode' | 'capabilities'>[];
}> {
  const carriers = await listCarriers({ active: true });
  return {
    carriers: carriers.map(({ code, name, envMode, capabilities }) => ({
      code,
      name,
      envMode,
      capabilities
    }))
  };
}

export async function getLabel(
  shipmentId: string
): Promise<{ contentType: string; data: Buffer; filename: string }> {
  const s = await shipmentRepository.findById(shipmentId);
  if (!s) throw new AppError('SHIPMENT_NOT_FOUND', 'Envío no encontrado', 404);
  if (NO_LABEL_STATUSES.includes(s.status) || !(s.group_number ?? s.tracking_number)) {
    throw new AppError(
      'SHIPMENT_LABEL_NOT_READY',
      'La etiqueta todavía no está disponible para este envío',
      409
    );
  }
  const { adapter, name } = await assertCarrierOperable(s.carrier_code);
  const getCarrierLabel = adapter.getLabel;
  if (!adapter.capabilities.labels || !getCarrierLabel) {
    throw new AppError('SHIPMENT_LABEL_UNSUPPORTED', `${name} no genera rótulos por API`, 409);
  }
  const order = await loadOrder(s.order_id);
  const label = await guardedCarrierCall(adapter, name, () => getCarrierLabel(s));
  return {
    contentType: label.contentType,
    data: label.data,
    filename: `etiqueta-${order.order_number}.pdf`
  };
}

export async function listPickupBranches(
  carrier: CarrierCode,
  postcode: string,
  limit: number
): Promise<BranchSnapshot[]> {
  const { adapter, name } = await assertCarrierActive(carrier);
  const find = adapter.findPickupBranches;
  if (!adapter.capabilities.pickupBranches || !find) {
    throw new AppError(
      'SHIPMENT_BRANCHES_UNSUPPORTED',
      `${name} no ofrece retiro en sucursal`,
      409
    );
  }
  return guardedCarrierCall(adapter, name, () => find({ postcode, limit }));
}
