// apps/api/src/modules/shipping/shipping.domain.ts

import * as shippingRepository from './shipping.repository.js';
import * as settingsRepository from './shipping-settings.repository.js';
import * as addressRepository from '../addresses/address.repository.js';
import { AppError } from '../../shared/middleware/error.middleware.js';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { quoteShipping, type ShippingQuoteResult } from './shipping-quote.js';
import type { ShippingChannel } from './shipping-settings.types.js';
import type {
  ShippingCarrier,
  CreateShippingCarrierInput,
  UpdateShippingCarrierInput
} from './shipping.types.js';

// ============= SHIPPING CARRIERS =============

export async function getAllCarriers(params: { page: number; limit: number; is_active?: boolean }) {
  return shippingRepository.findAllCarriers(params);
}

export async function getPublicCarriers(params: { page: number; limit: number }) {
  return shippingRepository.findPublicCarriers(params);
}

export async function getCarrierById(id: string): Promise<ShippingCarrier> {
  const carrier = await shippingRepository.findCarrierById(id);
  if (!carrier) {
    throw new Error('Transportista no encontrado');
  }
  return carrier;
}

export async function createCarrier(data: CreateShippingCarrierInput): Promise<ShippingCarrier> {
  // Check if code already exists
  const existing = await shippingRepository.findCarrierByCode(data.code);
  if (existing) {
    throw new Error('Ya existe un transportista con ese código');
  }

  return shippingRepository.createCarrier(data);
}

async function assertCarrierNotInUse(id: string): Promise<void> {
  const channels = await settingsRepository.findAllChannelSettings();
  if (channels.some((channel) => channel.carrier_id === id)) {
    throw new AppError(
      'CARRIER_IN_USE',
      'El transportista está asignado a un canal de envío. Cambialo en Envíos antes de desactivarlo.',
      400
    );
  }
}

export async function updateCarrier(
  id: string,
  data: UpdateShippingCarrierInput
): Promise<ShippingCarrier> {
  // If updating code, check it doesn't exist
  if (data.code) {
    const existing = await shippingRepository.findCarrierByCode(data.code);
    if (existing && existing.id !== id) {
      throw new Error('Ya existe un transportista con ese código');
    }
  }

  if (data.is_active === false) await assertCarrierNotInUse(id);
  const carrier = await shippingRepository.updateCarrier(id, data);
  if (!carrier) {
    throw new Error('Transportista no encontrado');
  }
  return carrier;
}

export async function deleteCarrier(id: string): Promise<void> {
  await assertCarrierNotInUse(id);
  const deleted = await shippingRepository.deleteCarrier(id);
  if (!deleted) {
    throw new Error('Transportista no encontrado');
  }
}

// ============= SHIPPING QUOTE =============

/**
 * Cotiza el envío a una dirección. Admin/owner: cualquier dirección y canal elegible (default web).
 * Resto: solo sus direcciones activas y siempre canal web. Cualquier otro caso → 404.
 */
export async function getShippingQuote(
  user: AuthenticatedUser,
  params: { address_id: string; cart_total: number; channel?: ShippingChannel }
): Promise<{
  options: NonNullable<ShippingQuoteResult['option']>[];
  error: ShippingQuoteResult['error'];
}> {
  const isStaff = user.role === 'admin' || user.role === 'owner';

  const address = await addressRepository.findAddressById(params.address_id);
  if (!address || (!isStaff && (address.user_id !== user.userId || !address.is_active))) {
    throw new AppError('ADDRESS_NOT_FOUND', 'Dirección no encontrada', 404);
  }

  const { option, error } = await quoteShipping({
    channel: isStaff ? (params.channel ?? 'web') : 'web',
    address,
    subtotal: params.cart_total
  });

  return { options: option ? [option] : [], error };
}
