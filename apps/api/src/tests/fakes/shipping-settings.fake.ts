// Fake global del repositorio de configuración de envío (registrado en setup.ts): los tests
// nunca escriben las filas reales web/bot ni el depósito (la DB es compartida con staging).

import type {
  ChannelShippingSettings,
  ChannelShippingSettingsInput,
  ShippingChannel,
  ShippingDepot
} from '../../modules/shipping/shipping-settings.types.js';

function emptyChannel(channel: ShippingChannel): ChannelShippingSettings {
  return {
    channel,
    is_active: false,
    pricing_mode: 'per_km',
    carrier_id: null,
    carrier_name: null,
    carrier_active: false,
    price_per_km: null,
    max_distance_km: null,
    free_shipping_bands: [],
    estimated_days_min: null,
    estimated_days_max: null,
    updated_at: new Date()
  };
}

const defaultDepot = (): ShippingDepot => ({ address: 'vitest depot', place_id: 'fake-depot' });

let channels: Record<ShippingChannel, ChannelShippingSettings> = {
  web: emptyChannel('web'),
  bot: emptyChannel('bot')
};
let depot: ShippingDepot = defaultDepot();

export const shippingSettingsFake = {
  reset(): void {
    channels = { web: emptyChannel('web'), bot: emptyChannel('bot') };
    depot = defaultDepot();
    shippingSettingsFake.calls.findChannelSettings = 0;
    shippingSettingsFake.calls.findDepot = 0;
  },
  setChannel(channel: ShippingChannel, patch: Partial<ChannelShippingSettings>): void {
    const next = { ...channels[channel], ...patch };
    // Con transportista asignado se asume usable salvo que el test diga lo contrario
    if (patch.carrier_active === undefined && patch.carrier_id) next.carrier_active = true;
    channels[channel] = next;
  },
  setDepot(next: ShippingDepot): void {
    depot = { ...next };
  },
  calls: { findChannelSettings: 0, findDepot: 0 }
};

export async function findChannelSettings(
  channel: ShippingChannel
): Promise<ChannelShippingSettings> {
  shippingSettingsFake.calls.findChannelSettings++;
  return { ...channels[channel] };
}

export async function findAllChannelSettings(): Promise<ChannelShippingSettings[]> {
  return [{ ...channels.web }, { ...channels.bot }];
}

export async function updateChannelSettings(
  channel: ShippingChannel,
  input: ChannelShippingSettingsInput
): Promise<ChannelShippingSettings> {
  channels[channel] = {
    ...channels[channel],
    ...input,
    carrier_name: input.carrier_id ? (channels[channel].carrier_name ?? 'vitest carrier') : null,
    carrier_active: !!input.carrier_id,
    updated_at: new Date()
  };
  return { ...channels[channel] };
}

export async function findDepot(): Promise<ShippingDepot> {
  shippingSettingsFake.calls.findDepot++;
  return { ...depot };
}

export async function updateDepot(address: string, placeId: string): Promise<ShippingDepot> {
  depot = { address, place_id: placeId };
  return { ...depot };
}

export async function saveDepotPlaceId(placeId: string): Promise<void> {
  depot = { ...depot, place_id: placeId };
}
