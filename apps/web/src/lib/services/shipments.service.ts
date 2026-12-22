// apps/web/src/lib/services/shipments.service.ts

import { get, post, patch, getBlob } from '../api';

export type ShipmentStatus =
  | 'requesting'
  | 'pending'
  | 'created'
  | 'rejected'
  | 'in_transit'
  | 'out_for_delivery'
  | 'ready_for_pickup'
  | 'delivery_failed'
  | 'delivered'
  | 'returning'
  | 'returned'
  | 'incident'
  | 'cancelling'
  | 'cancelled'
  | 'error'
  | 'expired';

export type ServiceType = 'home_delivery' | 'branch_pickup';

/** Código del transportista (shipping_carriers.code), ej. 'andreani'. */
export type CarrierCode = string;

/** Qué sabe hacer el transportista: la UI se arma con esto, nunca preguntando por el código. */
export interface CarrierCapabilities {
  serviceTypes: ServiceType[];
  maxPackages: number | null;
  idempotentCreate: boolean;
  asyncCancel: boolean;
  labels: boolean;
  tracking: boolean;
  pickupBranches: boolean;
  autoCreate: boolean;
  quote: boolean;
}

/** Campo propio del transportista (contrato, localidad, provincia...). */
export interface CarrierField {
  key: string;
  label: string;
  type: 'info' | 'text' | 'select';
  value: string | null;
  options?: { value: string; label: string }[];
  required?: boolean;
  error?: string | null;
}

export interface BranchSnapshot {
  id: string;
  number: string;
  code: string;
  name: string;
  address: string;
  postcode: string;
  city: string;
  province: string;
  hours: string | null;
}

export interface ShipmentPackage {
  kilos: number;
  volumeCm3: number;
  largoCm?: number;
  anchoCm?: number;
  altoCm?: number;
  declaredValue: number;
}

export interface ShipmentEvent {
  occurredAt: string;
  event: string;
  statusLabel: string | null;
  reason: string | null;
  branchName: string | null;
}

/** Envío tal como lo devuelve la API (admin: completo; cliente: subconjunto de campos). */
export interface Shipment {
  id: string;
  orderId?: string;
  carrierCode: CarrierCode;
  carrierName: string | null;
  /** Solo en la vista admin: acciones que ofrece el transportista. */
  carrierCapabilities?: CarrierCapabilities | null;
  serviceType: ServiceType;
  contract?: string | null;
  channel?: 'B2C' | 'B2B' | null;
  status: ShipmentStatus;
  trackingNumber: string | null;
  trackingUrl: string | null;
  groupNumber?: string | null;
  carrierState?: string | null;
  destinationBranch: BranchSnapshot | null;
  localidad?: string | null;
  packages?: ShipmentPackage[];
  quotedPrice?: number | null;
  labelUrl?: string | null;
  lastEvent?: string | null;
  lastEventAt: string | null;
  estimatedDeliveryAt: string | null;
  deliveredAt: string | null;
  cancelledAt?: string | null;
  errorMessage?: string | null;
  createdAt?: string;
  updatedAt?: string;
  events: ShipmentEvent[];
}

export interface ShipmentPreview {
  carrier: { code: CarrierCode; name: string; capabilities: CarrierCapabilities };
  serviceType: ServiceType;
  destinationBranch: BranchSnapshot | null;
  packages: ShipmentPackage[];
  totalKg: number;
  totalVolumeCm3: number;
  fields: CarrierField[];
  recipient: {
    fullName: string;
    email: string | null;
    phone: string | null;
    document: string | null;
  };
  warnings: string[];
  canCreate: boolean;
  blockReason: string | null;
}

export interface CreateShipmentBody {
  carrier: CarrierCode;
  service_type: ServiceType;
  branch_id?: string;
  carrier_fields?: Record<string, string>;
  packages?: {
    kilos: number;
    volume_cm3: number;
    largo_cm?: number;
    ancho_cm?: number;
    alto_cm?: number;
  }[];
}

export async function getShipmentPreview(
  orderId: string,
  opts: {
    carrier: CarrierCode;
    serviceType?: ServiceType;
    branchId?: string;
    fields?: Record<string, string>;
  }
): Promise<ShipmentPreview> {
  const query = new URLSearchParams({ carrier: opts.carrier });
  if (opts.serviceType) query.set('service_type', opts.serviceType);
  if (opts.branchId) query.set('branch_id', opts.branchId);
  if (opts.fields && Object.keys(opts.fields).length > 0) {
    query.set('carrier_fields', JSON.stringify(opts.fields));
  }
  const res = await get<ShipmentPreview>(`/shipments/orders/${orderId}/preview?${query}`);
  if (!res.success || !res.data) {
    throw new Error(res.error?.message ?? 'Error al obtener la vista previa del envío');
  }
  return res.data;
}

export async function createShipment(orderId: string, body: CreateShipmentBody): Promise<Shipment> {
  const res = await post<Shipment>(`/shipments/orders/${orderId}`, body);
  if (!res.success || !res.data) throw new Error(res.error?.message ?? 'Error al generar el envío');
  return res.data;
}

export async function cancelShipment(id: string): Promise<Shipment> {
  const res = await post<Shipment>(`/shipments/${id}/cancel`);
  if (!res.success || !res.data) {
    throw new Error(res.error?.message ?? 'Error al cancelar el envío');
  }
  return res.data;
}

/** Descarta un envío trabado en requesting/cancelling (solo local; no llama al transportista). */
export async function discardShipment(id: string): Promise<Shipment> {
  const res = await post<Shipment>(`/shipments/${id}/discard`);
  if (!res.success || !res.data) {
    throw new Error(res.error?.message ?? 'Error al descartar el envío');
  }
  return res.data;
}

/** Transportista activo (entorno y admin encendidos) para crear envíos. */
export interface ActiveCarrier {
  code: CarrierCode;
  name: string;
  envMode: string | null;
  capabilities: CarrierCapabilities;
}

export interface ShipmentsConfig {
  carriers: ActiveCarrier[];
}

export type CarrierInactiveReason = 'not_integrated' | 'env_disabled' | 'admin_disabled';

/** Integración de envío para el admin. Jerarquía: entorno > switch del admin. */
export interface ShipmentIntegration {
  code: CarrierCode;
  name: string;
  integrated: boolean;
  envKey: string | null;
  envMode: string | null;
  envEnabled: boolean;
  adminEnabled: boolean;
  active: boolean;
  reason: CarrierInactiveReason | null;
  capabilities: CarrierCapabilities | null;
  activeShipments: number;
}

export async function getShipmentIntegrations(): Promise<ShipmentIntegration[]> {
  const res = await get<ShipmentIntegration[]>('/shipments/integrations');
  if (!res.success || !res.data) {
    throw new Error(res.error?.message ?? 'Error al obtener las integraciones de envío');
  }
  return res.data;
}

export async function setShipmentIntegrationEnabled(
  code: CarrierCode,
  enabled: boolean
): Promise<ShipmentIntegration> {
  const res = await patch<ShipmentIntegration>(
    `/shipments/integrations/${encodeURIComponent(code)}`,
    { enabled }
  );
  if (!res.success || !res.data) {
    throw new Error(res.error?.message ?? 'Error al cambiar la integración');
  }
  return res.data;
}

export async function getShipmentsConfig(): Promise<ShipmentsConfig> {
  const res = await get<ShipmentsConfig>('/shipments/config');
  if (!res.success || !res.data) {
    throw new Error(res.error?.message ?? 'Error al obtener la configuración de envíos');
  }
  return res.data;
}

export async function refreshShipment(id: string): Promise<Shipment> {
  const res = await post<Shipment>(`/shipments/${id}/refresh`);
  if (!res.success || !res.data) {
    throw new Error(res.error?.message ?? 'Error al actualizar el envío');
  }
  return res.data;
}

export function downloadShipmentLabel(id: string): Promise<Blob> {
  return getBlob(`/shipments/${id}/label`);
}

export async function getAdminPickupBranches(
  carrier: CarrierCode,
  postcode: string,
  limit?: number
): Promise<BranchSnapshot[]> {
  // POST: el código postal no viaja en la URL
  const res = await post<BranchSnapshot[]>('/shipments/branches/search', {
    carrier,
    postcode,
    ...(limit ? { limit } : {})
  });
  if (!res.success || !res.data) {
    throw new Error(res.error?.message ?? 'Error al obtener las sucursales');
  }
  return res.data;
}
