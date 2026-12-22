import type { PriceChannel } from '../price-lists/price-channel.js';
import type { FreeShippingBand } from './distance-pricing.js';

export type ShippingChannel = PriceChannel;

/** Cómo se cobra el envío del canal: por km desde el depósito o por zona (solo bot). */
export type PricingMode = 'per_km' | 'per_zone';

export interface ChannelShippingSettings {
  channel: ShippingChannel;
  is_active: boolean;
  pricing_mode: PricingMode;
  carrier_id: string | null;
  carrier_name: string | null;
  /** El transportista asignado existe, está activo y no fue borrado (false si no hay). */
  carrier_active: boolean;
  price_per_km: number | null;
  max_distance_km: number | null;
  free_shipping_bands: FreeShippingBand[];
  estimated_days_min: number | null;
  estimated_days_max: number | null;
  updated_at: Date;
}

export type ChannelShippingSettingsInput = Omit<
  ChannelShippingSettings,
  'channel' | 'carrier_name' | 'carrier_active' | 'updated_at'
>;

export interface ShippingDepot {
  address: string | null;
  place_id: string | null;
}
