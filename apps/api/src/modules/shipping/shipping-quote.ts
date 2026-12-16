import { GoogleMapsUnavailableError } from '../../infrastructure/external/google-maps/index.js';
import { AppError } from '../../shared/middleware/error.middleware.js';
import type { UserAddress } from '../addresses/address.types.js';
import {
  AddressChangedError,
  resolveAddressDistance,
  resolveDepotPlaceId
} from './address-distance.js';
import { formatKm, priceByDistance } from './distance-pricing.js';
import * as settingsRepository from './shipping-settings.repository.js';
import type { ChannelShippingSettings, ShippingChannel } from './shipping-settings.types.js';

export interface DistanceShippingOption {
  carrier_id: string;
  carrier_name: string;
  pricing_mode: 'per_km';
  price_per_km: number;
  distance_km: number;
  free_shipping_from: number | null;
  price: number;
  estimated_days_min: number | null;
  estimated_days_max: number | null;
}

export type ShippingQuoteErrorCode =
  | 'SHIPPING_NOT_CONFIGURED'
  | 'ADDRESS_NOT_FOUND'
  | 'OUT_OF_RANGE'
  | 'SHIPPING_UNAVAILABLE';

export interface ShippingQuoteResult {
  option: DistanceShippingOption | null;
  error: { code: ShippingQuoteErrorCode; message: string } | null;
}

const MESSAGES = {
  SHIPPING_NOT_CONFIGURED: 'Por el momento no hacemos envíos a domicilio.',
  ADDRESS_NOT_FOUND: 'No pudimos ubicar tu dirección. Revisá calle, altura y localidad.',
  SHIPPING_UNAVAILABLE: 'No pudimos calcular el envío. Probá de nuevo en unos minutos.'
} as const;

function failure(code: Exclude<ShippingQuoteErrorCode, 'OUT_OF_RANGE'>): ShippingQuoteResult {
  return { option: null, error: { code, message: MESSAGES[code] } };
}

/** Configuración mínima para cotizar: canal con carrier, precio por km y distancia máxima. */
export type ConfiguredChannelSettings = ChannelShippingSettings & {
  carrier_id: string;
  price_per_km: number;
  max_distance_km: number;
};

export function isConfigured(
  settings: ChannelShippingSettings
): settings is ConfiguredChannelSettings {
  return (
    !!settings.carrier_id &&
    settings.carrier_active &&
    settings.price_per_km !== null &&
    settings.max_distance_km !== null
  );
}

/** Arma la opción de envío (o el error OUT_OF_RANGE) para una distancia ya conocida. */
export function priceQuote(
  settings: ConfiguredChannelSettings,
  meters: number,
  subtotal: number
): ShippingQuoteResult {
  const priced = priceByDistance(
    {
      price_per_km: settings.price_per_km,
      max_distance_km: settings.max_distance_km,
      free_shipping_bands: settings.free_shipping_bands
    },
    meters,
    subtotal
  );
  if (!priced.ok) {
    return {
      option: null,
      error: {
        code: 'OUT_OF_RANGE',
        message: `Tu dirección está a ${formatKm(priced.distance_km)} km del depósito. Enviamos hasta ${formatKm(settings.max_distance_km)} km.`
      }
    };
  }

  return {
    option: {
      carrier_id: settings.carrier_id,
      carrier_name: settings.carrier_name ?? '',
      pricing_mode: 'per_km',
      price_per_km: settings.price_per_km,
      distance_km: priced.distance_km,
      free_shipping_from: priced.free_shipping_from,
      price: priced.price,
      estimated_days_min: settings.estimated_days_min,
      estimated_days_max: settings.estimated_days_max
    },
    error: null
  };
}

export function quoteFailure(
  code: Exclude<ShippingQuoteErrorCode, 'OUT_OF_RANGE'>
): ShippingQuoteResult {
  return failure(code);
}

export async function quoteShipping(input: {
  channel: ShippingChannel;
  address: UserAddress;
  subtotal: number;
}): Promise<ShippingQuoteResult> {
  const settings = await settingsRepository.findChannelSettings(input.channel);
  if (!settings.is_active || !isConfigured(settings)) {
    return failure('SHIPPING_NOT_CONFIGURED');
  }

  try {
    const depotPlaceId = await resolveDepotPlaceId();
    if (!depotPlaceId) return failure('SHIPPING_NOT_CONFIGURED');

    const distance = await resolveAddressDistance(input.address, depotPlaceId);
    if (!distance.ok) return failure('ADDRESS_NOT_FOUND');

    return priceQuote(settings, distance.meters, input.subtotal);
  } catch (error) {
    if (error instanceof GoogleMapsUnavailableError || error instanceof AddressChangedError) {
      return failure('SHIPPING_UNAVAILABLE');
    }
    throw error;
  }
}

/** ADDRESS_NOT_FOUND ya es el 404 de "dirección inexistente": se expone como ADDRESS_NOT_LOCATED. */
export function quoteErrorToAppError(error: NonNullable<ShippingQuoteResult['error']>): AppError {
  const code = error.code === 'ADDRESS_NOT_FOUND' ? 'ADDRESS_NOT_LOCATED' : error.code;
  return new AppError(code, error.message, 400);
}
