// Zonas de envío por localidad (canal bot): alta, edición, baja y "Probar localidad" del panel.

import { logger } from '../../infrastructure/logger/index.js';
import { AppError } from '../../shared/middleware/error.middleware.js';
import { invalidateStoreInfoCache } from '../settings/settings.service.js';
import * as zonesRepository from './shipping-zones.repository.js';
import { ZoneUniqueViolation, type ZoneWriteInput } from './shipping-zones.types.js';
import type { ZoneBody } from './shipping-settings.validators.js';
import {
  matchZone,
  normalizeLocality,
  priceZone,
  type PriceZone,
  type ZoneLocality
} from './zone-matching.js';

const zoneNotFound = () => new AppError('ZONE_NOT_FOUND', 'Zona no encontrada', 404);

/** Normaliza y valida las localidades del body: un nombre repetido (misma clave) es un error. */
function toWriteInput(body: ZoneBody, fallbackSortOrder: number): ZoneWriteInput {
  const localities: ZoneLocality[] = [];
  const seen = new Map<string, string>();
  body.localities.forEach((item, index) => {
    const normalized = normalizeLocality(item.name);
    if (!normalized) {
      throw new AppError('VALIDATION_ERROR', 'Errores de validación', 400, [
        { field: `localities.${index}.name`, message: 'Nombre de localidad inválido' }
      ]);
    }
    const key = `${normalized}|${item.province}`;
    const previous = seen.get(key);
    if (previous) {
      throw new AppError('VALIDATION_ERROR', 'Errores de validación', 400, [
        {
          field: `localities.${index}.name`,
          message: `"${item.name}" es la misma localidad que "${previous}"`
        }
      ]);
    }
    seen.set(key, item.name);
    localities.push({ name: item.name, normalized_name: normalized, province: item.province });
  });
  return {
    name: body.name,
    free_shipping_from: body.free_shipping_from,
    price: body.price,
    is_active: body.is_active,
    sort_order: body.sort_order ?? fallbackSortOrder,
    localities
  };
}

async function assertNoConflicts(input: ZoneWriteInput, zoneId: string | null) {
  const conflicts = await zonesRepository.findLocalityConflicts(input.localities, zoneId);
  if (conflicts.length > 0) {
    const first = conflicts[0];
    throw new AppError(
      'LOCALITY_IN_OTHER_ZONE',
      first.province === 'CABA'
        ? `CABA ya está en la zona "${first.zone_name}": toda dirección de CABA cae en una sola zona`
        : `"${first.name}" ya está en la zona "${first.zone_name}"`,
      409,
      conflicts
    );
  }
}

function translateUnique(error: unknown): never {
  if (error instanceof ZoneUniqueViolation) {
    throw error.field === 'name'
      ? new AppError('ZONE_NAME_TAKEN', 'Ya existe una zona con ese nombre', 409)
      : new AppError('LOCALITY_IN_OTHER_ZONE', 'Una de las localidades ya está en otra zona', 409);
  }
  throw error;
}

export async function listZones(): Promise<PriceZone[]> {
  return zonesRepository.findAllZones();
}

export async function createZone(body: ZoneBody, userId: string): Promise<PriceZone> {
  const existing = await zonesRepository.findAllZones();
  const input = toWriteInput(body, existing.length);
  if (existing.some((zone) => zone.name.toLowerCase() === input.name.toLowerCase())) {
    throw new AppError('ZONE_NAME_TAKEN', 'Ya existe una zona con ese nombre', 409);
  }
  await assertNoConflicts(input, null);
  try {
    const zone = await zonesRepository.createZone(input, userId);
    invalidateStoreInfoCache();
    logger.info('Zona de envío creada', { zoneId: zone.id, name: zone.name, userId });
    return zone;
  } catch (error) {
    translateUnique(error);
  }
}

export async function updateZone(id: string, body: ZoneBody, userId: string): Promise<PriceZone> {
  const all = await zonesRepository.findAllZones();
  const current = all.find((zone) => zone.id === id);
  if (!current) throw zoneNotFound();
  const input = toWriteInput(body, current.sort_order);
  if (all.some((zone) => zone.id !== id && zone.name.toLowerCase() === input.name.toLowerCase())) {
    throw new AppError('ZONE_NAME_TAKEN', 'Ya existe una zona con ese nombre', 409);
  }
  await assertNoConflicts(input, id);
  try {
    const zone = await zonesRepository.updateZone(id, input, userId);
    if (!zone) throw zoneNotFound();
    invalidateStoreInfoCache();
    logger.info('Zona de envío actualizada', { zoneId: id, name: zone.name, userId });
    return zone;
  } catch (error) {
    translateUnique(error);
  }
}

export async function deleteZone(id: string, userId: string): Promise<void> {
  const deleted = await zonesRepository.deleteZone(id);
  if (!deleted) throw zoneNotFound();
  invalidateStoreInfoCache();
  logger.info('Zona de envío borrada', { zoneId: id, userId });
}

export interface ZoneMatchResult {
  match: {
    zone_id: string;
    zone_name: string;
    locality: string;
    free_shipping_from: number;
    price: number;
  } | null;
  error: { code: 'LOCALITY_NOT_COVERED' | 'SHIPPING_NOT_CONFIGURED'; message: string } | null;
}

/** "Probar localidad" del panel: mismo reconocimiento y precio que la cotización (solo texto). */
export async function matchLocality(input: {
  city: string;
  province: string;
  subtotal: number;
}): Promise<ZoneMatchResult> {
  const zones = await zonesRepository.findActiveZones();
  const match = matchZone({ city: input.city, province: input.province }, zones);
  if (!match) {
    return {
      match: null,
      error: {
        code: 'LOCALITY_NOT_COVERED',
        message: `Ninguna zona activa incluye ${input.city} (${input.province}).`
      }
    };
  }
  const priced = priceZone(match.zone, input.subtotal);
  if (!priced.ok) {
    return {
      match: null,
      error: {
        code: 'SHIPPING_NOT_CONFIGURED',
        message: `La zona "${match.zone.name}" no tiene costo cargado para compras por debajo del mínimo.`
      }
    };
  }
  return {
    match: {
      zone_id: match.zone.id,
      zone_name: match.zone.name,
      locality: match.locality.name,
      free_shipping_from: priced.free_shipping_from,
      price: priced.price
    },
    error: null
  };
}
