// apps/web/src/lib/services/shipping.service.ts

import { get, post, put } from '../api';
import type { ApiResponse } from '../api';

// ─── Cotización por CP (legacy, la reemplaza Task 11) ────────────────────────

export interface ShippingQuoteRequest {
  postalCode: string;
  cartTotal: number;
}

// El backend devuelve un array plano de cotizaciones (una por tarifa/carrier).
export interface ShippingQuote {
  carrierId: string;
  carrierName: string;
  carrierLogo: string | null;
  price: number;
  estimatedDays: string;
  zoneName: string;
}

/**
 * Cotizar envío por código postal y monto
 * @deprecated Task 11 removes this
 */
export async function quoteShipping(
  request: ShippingQuoteRequest
): Promise<ApiResponse<ShippingQuote[]>> {
  const params = new URLSearchParams({
    postcode: request.postalCode,
    cart_total: String(request.cartTotal)
  });
  return get<ShippingQuote[]>(`/shipping/quote?${params.toString()}`);
}

// ─── Envío por km ─────────────────────────────────────────────────────────────
// Respuestas en camelCase (middleware del backend); bodies en snake_case.

export type ShippingChannel = 'web' | 'bot';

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
  pricingMode: string;
  pricePerKm: number | null;
  distanceKm: number | null;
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
