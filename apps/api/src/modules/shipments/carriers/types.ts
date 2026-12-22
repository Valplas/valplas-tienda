// Contrato de un transportista integrado por API. El módulo de envíos (domain, lifecycle, ingest,
// job, rutas) solo habla con esta interfaz: sumar un transportista = un adapter + su entrada en
// el registry + su fila en shipping_carriers. Ver docs/SHIPPING_CARRIERS.md.

import type { AppError } from '../../../shared/middleware/error.middleware.js';
import type { Order } from '../../orders/order.types.js';
import type { EventMapper, ShipmentEventInput } from '../event-mapping.js';
import type {
  BranchSnapshot,
  CarrierCode,
  PackageLine,
  ServiceType,
  Shipment,
  ShipmentChannel,
  ShipmentPackage
} from '../shipment.types.js';

/** Qué sabe hacer el transportista. La UI se arma con esto, nunca preguntando por el código. */
export interface CarrierCapabilities {
  serviceTypes: readonly ServiceType[];
  /** Máximo de bultos por envío (`null` = sin límite propio). */
  maxPackages: number | null;
  /** Reenviar el mismo alta no duplica el envío (permite reintentar un alta sin confirmar). */
  idempotentCreate: boolean;
  /** La cancelación queda pendiente y se confirma después (estado 'cancelling'). */
  asyncCancel: boolean;
  labels: boolean;
  tracking: boolean;
  pickupBranches: boolean;
  /** Puede generar el envío solo al confirmarse el pago. */
  autoCreate: boolean;
  /** Cotiza en tiempo real (reservado para el cotizador del checkout). */
  quote: boolean;
}

/** Campo propio del transportista que el diálogo del admin muestra sin conocerlo. */
export interface CarrierField {
  key: string;
  label: string;
  /** `info`: solo lectura; `text`/`select`: el admin puede corregirlo y vuelve en `fields`. */
  type: 'info' | 'text' | 'select';
  value: string | null;
  options?: { value: string; label: string }[];
  required?: boolean;
  error?: string | null;
}

export interface OrderAddress {
  street: string;
  number: string;
  floor: string | null;
  apartment: string | null;
  city: string;
  province: string | null;
  postcode: string;
}

export interface ShipmentRecipient {
  fullName: string;
  email: string | null;
  phone: string | null;
  document: string | null;
}

/** Lo que el domain ya resolvió del pedido (genérico) y le pasa al adapter. */
export interface CarrierOrderContext {
  order: Order;
  serviceType: ServiceType;
  address: OrderAddress | null;
  recipient: ShipmentRecipient;
  subtotal: number;
  lines: PackageLine[];
  /** Sucursal elegida (o la guardada en el pedido), sin validar contra el transportista. */
  branchId: string | null;
  /** Bultos editados por el admin (ya con valor declarado). */
  packages: ShipmentPackage[] | null;
  /** Valores de los `CarrierField` editables enviados por el admin. */
  fields: Record<string, string>;
}

export interface CarrierPreview {
  packages: ShipmentPackage[];
  totalKg: number;
  totalVolumeCm3: number;
  destinationBranch: BranchSnapshot | null;
  fields: CarrierField[];
  warnings: string[];
  /** Motivos que impiden crear el envío (el primero se muestra como blockReason). */
  errors: string[];
}

/** Alta validada y lista para persistir; lanza AppError si falta algo. */
export interface CarrierCreatePlan {
  contract: string | null;
  channel: ShipmentChannel | null;
  packages: ShipmentPackage[];
  destinationBranch: BranchSnapshot | null;
  localidad: string | null;
  /** Payload del alta (se guarda en request_payload). Recibe el id del envío recién insertado. */
  buildRequest(shipmentId: string): unknown;
}

/** Resultado normalizado de un alta (o de consultar un alta pendiente). */
export interface CreateOutcome {
  status: 'created' | 'pending' | 'rejected';
  trackingNumber: string | null;
  groupNumber?: string | null;
  labelUrl?: string | null;
  carrierState?: string | null;
  estimatedDeliveryAt?: Date;
  raw: unknown;
}

export interface CancellationAnswer {
  state: 'accepted' | 'rejected' | 'pending';
  carrierState: string | null;
  reason: string | null;
}

export interface CarrierLabel {
  contentType: string;
  data: Buffer;
}

/** Falla definitiva del alta: mensaje para el envío + error para el admin. */
export interface CreateRejection {
  detail: string;
  error: AppError;
}

export interface CarrierAdapter {
  /** = shipping_carriers.code. El nombre visible sale de shipping_carriers.name. */
  code: CarrierCode;
  /** Variable de entorno que lo enciende (se muestra en el admin). */
  envKey: string;
  envMode(): string;
  /** Encendido por entorno. Manda sobre el switch del admin. */
  envEnabled(): boolean;
  capabilities: CarrierCapabilities;

  preview(ctx: CarrierOrderContext): Promise<CarrierPreview>;
  prepareCreate(ctx: CarrierOrderContext): Promise<CarrierCreatePlan>;
  createOrder(payload: unknown): Promise<CreateOutcome>;
  /** Consulta un alta que quedó 'pending' (requerido si createOrder puede devolver pending). */
  getOrderStatus?(s: Shipment): Promise<CreateOutcome>;
  /** Historial completo de eventos (requerido si capabilities.tracking). */
  getEvents?(s: Shipment): Promise<ShipmentEventInput[]>;
  mapEvent: EventMapper;
  /** Pide la cancelación: 'cancelled' si es inmediata, 'cancelling' si se confirma después. */
  cancel(s: Shipment): Promise<'cancelled' | 'cancelling'>;
  getCancellation?(s: Shipment): Promise<CancellationAnswer>;
  getLabel?(s: Shipment): Promise<CarrierLabel>;
  findPickupBranches?(q: { postcode: string; limit: number }): Promise<BranchSnapshot[]>;

  /** El error viene del cliente del transportista (los demás se relanzan tal cual). */
  isCarrierError(e: unknown): boolean;
  /** Falla transitoria: vale la pena reintentar más tarde. */
  isRetryable(e: unknown): boolean;
  /** Traduce una falla definitiva del alta. */
  describeCreateRejection(e: unknown): CreateRejection;
  /** Traduce un rechazo definitivo de la cancelación (el envío ya fue admitido, etc.). */
  describeCancelRejection(e: unknown): string;

  trackingUrl(trackingNumber: string): string | null;
  /** Días tras los que un pre-envío (pending/created) sin avanzar vence; `null` = nunca. */
  expireAfterDays: number | null;
  /** Flag de entorno del auto-create (solo si capabilities.autoCreate). */
  autoCreateEnabled(): boolean;
  validateConfig(isProduction: boolean): { errors: string[]; warnings: string[] };
}
