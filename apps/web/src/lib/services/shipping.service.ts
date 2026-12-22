// apps/web/src/lib/services/shipping.service.ts

import { del, get, post, put } from '../api';

// ─── Envío por km ─────────────────────────────────────────────────────────────
// Respuestas en camelCase (middleware del backend); bodies en snake_case.

export type ShippingChannel = 'web' | 'bot';

/** Por km (web y bot) o por zona (solo bot). */
export type PricingMode = 'per_km' | 'per_zone';

export interface FreeShippingBand {
  maxKm: number;
  minAmount: number;
}

export interface DepotSettings {
  address: string | null;
  placeId: string | null;
  /** true si la dirección ya se ubicó en el mapa */
  located: boolean;
}

export interface ChannelShippingSettings {
  channel: ShippingChannel;
  isActive: boolean;
  pricingMode: PricingMode;
  carrierId: string | null;
  carrierName: string | null;
  pricePerKm: number | null;
  maxDistanceKm: number | null;
  freeShippingBands: FreeShippingBand[];
  estimatedDaysMin: number | null;
  estimatedDaysMax: number | null;
}

export interface ShippingSettings {
  depot: DepotSettings;
  channels: Record<ShippingChannel, ChannelShippingSettings>;
}

export interface ChannelShippingInput {
  is_active: boolean;
  pricing_mode: PricingMode;
  carrier_id: string | null;
  price_per_km: number | null;
  max_distance_km: number | null;
  free_shipping_bands: { max_km: number; min_amount: number }[];
  estimated_days_min: number | null;
  estimated_days_max: number | null;
}

export interface ShippingQuoteOption {
  carrierId: string;
  carrierName: string;
  pricingMode: PricingMode;
  /** Solo por km */
  pricePerKm?: number | null;
  distanceKm?: number | null;
  /** Solo por zona (bot): zona y localidad cobradas */
  zoneName?: string;
  locality?: string;
  freeShippingFrom: number | null;
  price: number;
  estimatedDaysMin: number | null;
  estimatedDaysMax: number | null;
}

export interface ShippingQuoteError {
  code: string;
  message: string;
}

export interface ShippingQuoteResult {
  options: ShippingQuoteOption[];
  error: ShippingQuoteError | null;
}

export interface ShippingSimulationResult {
  option: ShippingQuoteOption | null;
  error: ShippingQuoteError | null;
}

export async function getShippingSettings(): Promise<ShippingSettings> {
  const res = await get<ShippingSettings>('/shipping/settings');
  if (!res.success || !res.data) {
    throw new Error(res.error?.message ?? 'Error al cargar la configuración de envíos');
  }
  return res.data;
}

export async function updateDepot(address: string): Promise<DepotSettings> {
  const res = await put<DepotSettings>('/shipping/settings/depot', { address });
  if (!res.success || !res.data) {
    throw new Error(res.error?.message ?? 'Error al guardar el depósito');
  }
  return res.data;
}

export async function updateChannelShipping(
  channel: ShippingChannel,
  input: ChannelShippingInput
): Promise<ChannelShippingSettings> {
  const res = await put<ChannelShippingSettings>(`/shipping/settings/channels/${channel}`, input);
  if (!res.success || !res.data) {
    throw new Error(res.error?.message ?? 'Error al guardar la configuración del canal');
  }
  return res.data;
}

export async function simulateShipping(input: {
  channel: ShippingChannel;
  addressText: string;
  subtotal: number;
}): Promise<ShippingSimulationResult> {
  const res = await post<ShippingSimulationResult>('/shipping/settings/simulate', {
    channel: input.channel,
    address_text: input.addressText,
    subtotal: input.subtotal
  });
  if (!res.success || !res.data) {
    throw new Error(res.error?.message ?? 'Error al simular el envío');
  }
  return res.data;
}

export async function quoteShippingForAddress(input: {
  addressId: string;
  cartTotal: number;
  channel?: ShippingChannel;
}): Promise<ShippingQuoteResult> {
  const params = new URLSearchParams({
    address_id: input.addressId,
    cart_total: String(input.cartTotal)
  });
  if (input.channel) params.set('channel', input.channel);
  const res = await get<ShippingQuoteResult>(`/shipping/quote?${params.toString()}`);
  if (!res.success || !res.data) {
    throw new Error(res.error?.message ?? 'Error al cotizar el envío');
  }
  return res.data;
}

// ─── Zonas de envío (canal bot) ───────────────────────────────────────────────

export interface ZoneLocality {
  name: string;
  normalizedName: string;
  /** Uno de los 24 valores de provincia de la dirección ('CABA', 'Buenos Aires'...) */
  province: string;
}

export interface ShippingZone {
  id: string;
  name: string;
  freeShippingFrom: number;
  /** null = sin dato: por debajo de la compra mínima no se cotiza */
  price: number | null;
  isActive: boolean;
  sortOrder: number;
  localities: ZoneLocality[];
}

export interface ShippingZoneInput {
  name: string;
  free_shipping_from: number;
  price: number | null;
  is_active: boolean;
  sort_order?: number;
  localities: { name: string; province: string }[];
}

export interface ShippingZoneMatch {
  match: {
    zoneId: string;
    zoneName: string;
    locality: string;
    freeShippingFrom: number;
    price: number;
  } | null;
  error: ShippingQuoteError | null;
}

export async function getShippingZones(): Promise<ShippingZone[]> {
  const res = await get<ShippingZone[]>('/shipping/settings/zones');
  if (!res.success || !res.data) {
    throw new Error(res.error?.message ?? 'Error al cargar las zonas de envío');
  }
  return res.data;
}

/** Errores de la API (409 LOCALITY_IN_OTHER_ZONE, ZONE_NAME_TAKEN...) salen como ApiError. */
export async function createShippingZone(input: ShippingZoneInput): Promise<ShippingZone> {
  const res = await post<ShippingZone>('/shipping/settings/zones', input);
  if (!res.success || !res.data) {
    throw new Error(res.error?.message ?? 'Error al crear la zona');
  }
  return res.data;
}

export async function updateShippingZone(
  id: string,
  input: ShippingZoneInput
): Promise<ShippingZone> {
  const res = await put<ShippingZone>(`/shipping/settings/zones/${id}`, input);
  if (!res.success || !res.data) {
    throw new Error(res.error?.message ?? 'Error al guardar la zona');
  }
  return res.data;
}

export async function deleteShippingZone(id: string): Promise<void> {
  const res = await del<{ deleted: boolean }>(`/shipping/settings/zones/${id}`);
  if (!res.success) {
    throw new Error(res.error?.message ?? 'Error al borrar la zona');
  }
}

export async function matchShippingZone(input: {
  city: string;
  province: string;
  subtotal: number;
}): Promise<ShippingZoneMatch> {
  const res = await post<ShippingZoneMatch>('/shipping/settings/zones/match', input);
  if (!res.success || !res.data) {
    throw new Error(res.error?.message ?? 'Error al probar la localidad');
  }
  return res.data;
}
