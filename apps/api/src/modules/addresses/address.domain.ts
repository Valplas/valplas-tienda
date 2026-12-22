// apps/api/src/modules/addresses/address.domain.ts

import * as addressRepository from './address.repository.js';
import { AppError } from '../../shared/middleware/error.middleware.js';
import { logger } from '../../infrastructure/logger/index.js';
import {
  geocodeAddress,
  geocodePlaceComponents,
  GoogleMapsUnavailableError,
  reverseGeocode,
  type GeoComponents,
  type GeoPoint
} from '../../infrastructure/external/google-maps/index.js';
import { annotateDelivery } from '../shipping/address-delivery.js';
import type { ShippingChannel } from '../shipping/shipping-settings.types.js';
import type {
  UserAddress,
  UserAddressWithDelivery,
  CreateAddressInput,
  UpdateAddressInput,
  AddressFilters
} from './address.types.js';

const LOCATION_FIELDS = ['street', 'street_number', 'city', 'province', 'postcode'] as const;

const addressNotFound = () => new AppError('ADDRESS_NOT_FOUND', 'Dirección no encontrada', 404);

/**
 * Geocodifica y guarda el resultado. Si Google no está disponible la dirección queda en
 * `pending` (la primera cotización la ubica); cualquier otro error se propaga.
 */
export async function geocodeAndStore(address: UserAddress): Promise<UserAddress> {
  try {
    const snapshot = {
      street: address.street,
      street_number: address.street_number,
      city: address.city,
      province: address.province,
      postcode: address.postcode
    };
    const result = await geocodeAddress(snapshot);
    return await addressRepository.saveGeocodeResult(
      address.id,
      snapshot,
      result.status === 'located'
        ? { status: 'located', place_id: result.placeId, components: result.components }
        : { status: 'not_found', place_id: null }
    );
  } catch (error) {
    if (error instanceof GoogleMapsUnavailableError) {
      logger.warn('Geocodificación no disponible: la dirección queda pendiente', {
        addressId: address.id
      });
      return address;
    }
    throw error;
  }
}

/**
 * Completa la localidad/partido/provincia de Google de una dirección que todavía no los tiene
 * (direcciones previas a la migración 066, o pins cuya consulta falló). Best-effort: si Google no
 * responde devuelve la dirección tal cual y no la marca, así se reintenta en la próxima cotización.
 * Solo direcciones ubicadas (place_id), fijadas (punto) o pendientes (se geocodifican).
 */
export async function ensureGeoComponents(address: UserAddress): Promise<UserAddress> {
  if (address.geo_components_at) return address;
  try {
    if (address.geocode_status === 'pending') return await geocodeAndStore(address);

    let components: GeoComponents | null;
    let at: { place_id: string } | { point: GeoPoint };
    if (address.geocode_status === 'located' && address.place_id) {
      components = await geocodePlaceComponents(address.place_id);
      at = { place_id: address.place_id };
    } else if (
      address.geocode_status === 'pinned' &&
      address.latitude !== null &&
      address.longitude !== null
    ) {
      const point = { latitude: address.latitude, longitude: address.longitude };
      components = await reverseGeocode(point);
      at = { point };
    } else {
      return address;
    }
    return (await addressRepository.saveGeoComponents(address.id, components, at)) ?? address;
  } catch (error) {
    if (error instanceof GoogleMapsUnavailableError) {
      logger.warn('Google no disponible: la zona se reconoce solo por el texto', {
        addressId: address.id
      });
      return address;
    }
    throw error;
  }
}

/**
 * Las direcciones se guardan aunque queden fuera de rango (el cliente puede comprar más adelante
 * o el admin entregar por su cuenta). `is_deliverable` y `distance_km` salen de datos guardados:
 * los listados nunca llaman a Google.
 */
async function withDelivery(
  address: UserAddress,
  channel: ShippingChannel
): Promise<UserAddressWithDelivery> {
  const [annotated] = await annotateDelivery([address], channel);
  return annotated;
}

async function withDeliveryList(
  result: { addresses: UserAddress[]; total: number },
  channel: ShippingChannel
) {
  return { ...result, addresses: await annotateDelivery(result.addresses, channel) };
}

/**
 * Get user's addresses
 */
export async function getUserAddresses(
  userId: string,
  filters: Omit<AddressFilters, 'user_id'>,
  channel: ShippingChannel = 'web'
) {
  return withDeliveryList(
    await addressRepository.findAddresses({
      ...filters,
      user_id: userId
    }),
    channel
  );
}

/**
 * Get all addresses (admin only)
 */
export async function getAllAddresses(filters: AddressFilters, channel: ShippingChannel = 'web') {
  return withDeliveryList(await addressRepository.findAddresses(filters), channel);
}

/**
 * Get address by ID
 */
export async function getAddressById(
  id: string,
  userId: string,
  isAdmin: boolean = false,
  channel: ShippingChannel = 'web'
): Promise<UserAddressWithDelivery> {
  const address = await addressRepository.findAddressById(id);

  if (!address) {
    throw addressNotFound();
  }

  // Check ownership unless admin
  if (!isAdmin && address.user_id !== userId) {
    throw new AppError('ADDRESS_FORBIDDEN', 'No tienes permiso para ver esta dirección', 403);
  }

  return withDelivery(address, channel);
}

const ARGENTINA_BOUNDS = { latMin: -55.2, latMax: -21.7, lngMin: -73.6, lngMax: -53.5 };

/**
 * Fija el punto de ubicación que mandó el cliente para una dirección que Google no pudo ubicar
 * (o corrige uno ya fijado). Orden: límites → dirección del cliente y activa → estado.
 */
export async function pinAddress(
  userId: string,
  addressId: string,
  point: GeoPoint,
  channel: ShippingChannel
): Promise<UserAddressWithDelivery> {
  const { latitude, longitude } = point;
  if (
    latitude < ARGENTINA_BOUNDS.latMin ||
    latitude > ARGENTINA_BOUNDS.latMax ||
    longitude < ARGENTINA_BOUNDS.lngMin ||
    longitude > ARGENTINA_BOUNDS.lngMax
  ) {
    throw new AppError('INVALID_LOCATION', 'La ubicación tiene que estar en Argentina.', 400);
  }

  const notNeeded = () =>
    new AppError('LOCATION_NOT_NEEDED', 'Esta dirección ya está ubicada.', 400);

  const address = await addressRepository.findAddressById(addressId);
  if (!address || address.user_id !== userId || !address.is_active) {
    throw new AppError('INVALID_SHIPPING_ADDRESS', 'Dirección de envío inválida', 400);
  }
  if (address.geocode_status !== 'not_found' && address.geocode_status !== 'pinned') {
    throw notNeeded();
  }

  const pinned = await addressRepository.saveAddressPin(addressId, userId, point);
  if (!pinned) throw notNeeded();
  logger.info('Dirección ubicada con punto de WhatsApp', { addressId, userId });
  // Localidad del punto (respaldo de la zona de envío); si Google no responde se completa después
  return withDelivery(await ensureGeoComponents(pinned), channel);
}

/**
 * Get user's default address
 */
export async function getDefaultAddress(
  userId: string,
  channel: ShippingChannel = 'web'
): Promise<UserAddressWithDelivery | null> {
  const address = await addressRepository.findDefaultAddress(userId);
  return address ? withDelivery(address, channel) : null;
}

/**
 * Create address
 */
export async function createAddress(
  userId: string,
  data: CreateAddressInput,
  channel: ShippingChannel = 'web'
): Promise<UserAddressWithDelivery> {
  // If this is the first address, make it default
  const existingCount = await addressRepository.countUserAddresses(userId);
  const shouldBeDefault = existingCount === 0 ? true : data.is_default;

  const address = await addressRepository.createAddress(userId, {
    ...data,
    is_default: shouldBeDefault
  });
  return withDelivery(await geocodeAndStore(address), channel);
}

/**
 * Update address
 */
export async function updateAddress(
  id: string,
  userId: string,
  data: UpdateAddressInput,
  isAdmin: boolean = false,
  channel: ShippingChannel = 'web'
): Promise<UserAddressWithDelivery> {
  const address = await addressRepository.findAddressById(id);

  if (!address) {
    throw addressNotFound();
  }

  // Check ownership unless admin
  if (!isAdmin && address.user_id !== userId) {
    throw new AppError('ADDRESS_FORBIDDEN', 'No tienes permiso para modificar esta dirección', 403);
  }

  const updated = await addressRepository.updateAddress(id, address.user_id, data);

  if (!updated) {
    throw new AppError('ADDRESS_UPDATE_FAILED', 'Error al actualizar dirección', 500);
  }

  // Solo un cambio real de ubicación (el repositorio ya reseteó place_id y la caché) vuelve a Google
  const locationChanged = LOCATION_FIELDS.some(
    (field) => data[field] !== undefined && data[field] !== address[field]
  );
  const geocoded = locationChanged ? await geocodeAndStore(updated) : updated;
  return withDelivery(geocoded, channel);
}

/**
 * Delete address
 */
export async function deleteAddress(
  id: string,
  userId: string,
  isAdmin: boolean = false
): Promise<void> {
  const address = await addressRepository.findAddressById(id);

  if (!address) {
    throw addressNotFound();
  }

  // Check ownership unless admin
  if (!isAdmin && address.user_id !== userId) {
    throw new AppError('ADDRESS_FORBIDDEN', 'No tienes permiso para eliminar esta dirección', 403);
  }

  // Don't allow deleting the only active address
  const activeCount = await addressRepository.countUserAddresses(address.user_id);
  if (activeCount === 1) {
    throw new AppError('LAST_ACTIVE_ADDRESS', 'No puedes eliminar tu única dirección activa', 400);
  }

  const deleted = await addressRepository.deleteAddress(id, address.user_id);

  if (!deleted) {
    throw new AppError('ADDRESS_DELETE_FAILED', 'Error al eliminar dirección', 500);
  }

  // If deleted address was default, set another as default
  if (address.is_default) {
    const addresses = await addressRepository.findAddresses({
      user_id: address.user_id,
      is_active: true,
      limit: 1
    });

    if (addresses.addresses.length > 0) {
      await addressRepository.updateAddress(addresses.addresses[0].id, address.user_id, {
        is_default: true
      });
    }
  }
}

/**
 * Set address as default
 */
export async function setDefaultAddress(
  id: string,
  userId: string,
  isAdmin: boolean = false,
  channel: ShippingChannel = 'web'
): Promise<UserAddressWithDelivery> {
  const address = await addressRepository.findAddressById(id);

  if (!address) {
    throw addressNotFound();
  }

  // Check ownership unless admin
  if (!isAdmin && address.user_id !== userId) {
    throw new AppError('ADDRESS_FORBIDDEN', 'No tienes permiso para modificar esta dirección', 403);
  }

  const updated = await addressRepository.updateAddress(id, address.user_id, {
    is_default: true,
    is_active: true
  });

  if (!updated) {
    throw new AppError('ADDRESS_UPDATE_FAILED', 'Error al establecer dirección por defecto', 500);
  }

  return withDelivery(updated, channel);
}
