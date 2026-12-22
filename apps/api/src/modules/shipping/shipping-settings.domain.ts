import {
  drivingDistanceMeters,
  geocodeText,
  GoogleMapsUnavailableError
} from '../../infrastructure/external/google-maps/index.js';
import { AppError } from '../../shared/middleware/error.middleware.js';
import { invalidateStoreInfoCache } from '../settings/settings.service.js';
import { resolveDepotPlaceId } from './address-distance.js';
import * as shippingRepository from './shipping.repository.js';
import {
  isConfigured,
  priceQuote,
  quoteFailure,
  type ShippingQuoteResult
} from './shipping-quote.js';
import * as settingsRepository from './shipping-settings.repository.js';
import type {
  ChannelShippingSettings,
  ChannelShippingSettingsInput,
  ShippingChannel,
  ShippingDepot
} from './shipping-settings.types.js';

export interface ShippingSettingsOverview {
  depot: ShippingDepot & { located: boolean };
  channels: Record<ShippingChannel, ChannelShippingSettings>;
}

export async function getSettings(): Promise<ShippingSettingsOverview> {
  const [depot, all] = await Promise.all([
    settingsRepository.findDepot(),
    settingsRepository.findAllChannelSettings()
  ]);
  const byChannel = (channel: ShippingChannel) => all.find((s) => s.channel === channel)!;
  return {
    depot: { ...depot, located: depot.place_id !== null },
    channels: { web: byChannel('web'), bot: byChannel('bot') }
  };
}

export async function updateChannel(
  channel: ShippingChannel,
  input: Omit<ChannelShippingSettingsInput, 'pricing_mode'> & {
    pricing_mode?: ChannelShippingSettingsInput['pricing_mode'];
  },
  updatedBy: string
): Promise<ChannelShippingSettings> {
  // Sin modo en el body se conserva el actual; por zona solo en el bot (la web sigue por km)
  const pricingMode =
    input.pricing_mode ?? (await settingsRepository.findChannelSettings(channel)).pricing_mode;
  if (pricingMode === 'per_zone' && channel !== 'bot') {
    throw new AppError('VALIDATION_ERROR', 'Errores de validación', 400, [
      { field: 'pricing_mode', message: 'El cobro por zona solo está disponible para el bot' }
    ]);
  }
  if (
    input.is_active &&
    pricingMode === 'per_km' &&
    (input.price_per_km === null || input.max_distance_km === null)
  ) {
    throw new AppError('VALIDATION_ERROR', 'Errores de validación', 400, [
      ...(input.price_per_km === null
        ? [{ field: 'price_per_km', message: 'Requerido para activar' }]
        : []),
      ...(input.max_distance_km === null
        ? [{ field: 'max_distance_km', message: 'Requerido para activar' }]
        : [])
    ]);
  }
  if (input.carrier_id) {
    const carrier = await shippingRepository.findCarrierById(input.carrier_id);
    if (!carrier || !carrier.is_active || carrier.is_external) {
      throw new AppError('INVALID_CARRIER', 'Transportista inválido', 400);
    }
  }
  const saved = await settingsRepository.updateChannelSettings(
    channel,
    { ...input, pricing_mode: pricingMode },
    updatedBy
  );
  if (channel === 'bot') invalidateStoreInfoCache();
  return saved;
}

export async function updateDepot(
  address: string,
  updatedBy: string
): Promise<ShippingDepot & { located: true }> {
  try {
    const result = await geocodeText(address);
    if (result.status !== 'located') {
      throw new AppError('DEPOT_NOT_LOCATED', 'No pudimos ubicar la dirección del depósito.', 400);
    }
    const depot = await settingsRepository.updateDepot(address, result.placeId, updatedBy);
    return { ...depot, located: true };
  } catch (error) {
    if (error instanceof GoogleMapsUnavailableError) {
      throw new AppError(
        'SHIPPING_UNAVAILABLE',
        quoteFailure('SHIPPING_UNAVAILABLE').error!.message,
        503
      );
    }
    throw error;
  }
}

/** Simula una cotización con texto libre: comparte priceQuote con quoteShipping y no toca user_addresses ni la caché. */
export async function simulate(input: {
  channel: ShippingChannel;
  address_text: string;
  subtotal: number;
}): Promise<ShippingQuoteResult> {
  const settings = await settingsRepository.findChannelSettings(input.channel);
  if (!isConfigured(settings)) return quoteFailure('SHIPPING_NOT_CONFIGURED');

  try {
    const depotPlaceId = await resolveDepotPlaceId();
    if (!depotPlaceId) return quoteFailure('SHIPPING_NOT_CONFIGURED');

    const located = await geocodeText(input.address_text);
    if (located.status !== 'located') return quoteFailure('ADDRESS_NOT_FOUND');

    const meters = await drivingDistanceMeters(depotPlaceId, located.placeId);
    if (meters === null) return quoteFailure('ADDRESS_NOT_FOUND');

    return priceQuote(settings, meters, input.subtotal);
  } catch (error) {
    if (error instanceof GoogleMapsUnavailableError) return quoteFailure('SHIPPING_UNAVAILABLE');
    throw error;
  }
}
