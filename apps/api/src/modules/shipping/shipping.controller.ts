// apps/api/src/modules/shipping/shipping.controller.ts

import type { Request, Response, NextFunction } from 'express';
import type { ShippingChannel } from './shipping-settings.types.js';
import * as shippingDomain from './shipping.domain.js';
import * as settingsDomain from './shipping-settings.domain.js';
import * as zonesDomain from './shipping-zones.domain.js';
import {
  matchZoneSchema,
  zoneBodySchema,
  type UpdateChannelSettingsBody
} from './shipping-settings.validators.js';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { ApiResponseBuilder as ApiResponse } from '../../shared/utils/api-response.js';

// ============= SHIPPING CARRIERS =============

export async function getAllCarriers(req: Request, res: Response, next: NextFunction) {
  try {
    const { page, limit, is_active } = req.query;

    const result = await shippingDomain.getAllCarriers({
      page: Number(page) || 1,
      limit: Number(limit) || 20,
      is_active: is_active === 'true' ? true : is_active === 'false' ? false : undefined
    });

    return res.json(
      ApiResponse.paginated(result.carriers, Number(page) || 1, Number(limit) || 20, result.total)
    );
  } catch (error) {
    next(error);
  }
}

/** Público: solo transportistas propios activos, columnas públicas (ignora is_active). */
export async function getPublicCarriers(req: Request, res: Response, next: NextFunction) {
  try {
    const page = Number(req.query.page) || 1;
    const limit = Number(req.query.limit) || 20;
    const result = await shippingDomain.getPublicCarriers({ page, limit });
    return res.json(ApiResponse.paginated(result.carriers, page, limit, result.total));
  } catch (error) {
    next(error);
  }
}

export async function getCarrierById(req: Request, res: Response, next: NextFunction) {
  try {
    const carrier = await shippingDomain.getCarrierById(req.params.id as string as string);
    return res.json(ApiResponse.success(carrier));
  } catch (error) {
    next(error);
  }
}

export async function createCarrier(req: Request, res: Response, next: NextFunction) {
  try {
    const carrier = await shippingDomain.createCarrier(req.body);
    return res.status(201).json(ApiResponse.success(carrier));
  } catch (error) {
    next(error);
  }
}

export async function updateCarrier(req: Request, res: Response, next: NextFunction) {
  try {
    const carrier = await shippingDomain.updateCarrier(req.params.id as string as string, req.body);
    return res.json(ApiResponse.success(carrier));
  } catch (error) {
    next(error);
  }
}

export async function deleteCarrier(req: Request, res: Response, next: NextFunction) {
  try {
    await shippingDomain.deleteCarrier(req.params.id as string as string);
    return res.json(ApiResponse.success({ message: 'Transportista eliminado correctamente' }));
  } catch (error) {
    next(error);
  }
}

// ============= SHIPPING QUOTE =============

export async function getShippingQuote(req: Request, res: Response, next: NextFunction) {
  try {
    const { address_id, cart_total, channel } = req.query;

    const result = await shippingDomain.getShippingQuote(req.user as AuthenticatedUser, {
      address_id: address_id as string,
      cart_total: Number(cart_total),
      channel: channel as ShippingChannel | undefined
    });

    return res.json(ApiResponse.success(result));
  } catch (error) {
    next(error);
  }
}

// ============= SHIPPING SETTINGS (admin) =============

export async function getSettings(_req: Request, res: Response, next: NextFunction) {
  try {
    return res.json(ApiResponse.success(await settingsDomain.getSettings()));
  } catch (error) {
    next(error);
  }
}

export async function updateDepot(req: Request, res: Response, next: NextFunction) {
  try {
    const user = req.user as AuthenticatedUser;
    const depot = await settingsDomain.updateDepot(String(req.body.address).trim(), user.userId);
    return res.json(ApiResponse.success(depot));
  } catch (error) {
    next(error);
  }
}

export async function updateChannelSettings(req: Request, res: Response, next: NextFunction) {
  try {
    const user = req.user as AuthenticatedUser;
    const body = req.body as UpdateChannelSettingsBody;
    const saved = await settingsDomain.updateChannel(
      req.params.channel as ShippingChannel,
      {
        is_active: body.is_active,
        pricing_mode: body.pricing_mode,
        carrier_id: body.carrier_id,
        price_per_km: body.price_per_km,
        max_distance_km: body.max_distance_km,
        free_shipping_bands: (body.free_shipping_bands ?? []).map((band) => ({
          max_km: band.max_km,
          min_amount: band.min_amount
        })),
        estimated_days_min: body.estimated_days_min,
        estimated_days_max: body.estimated_days_max
      },
      user.userId
    );
    return res.json(ApiResponse.success(saved));
  } catch (error) {
    next(error);
  }
}

export async function simulateShipping(req: Request, res: Response, next: NextFunction) {
  try {
    const { channel, address_text, subtotal } = req.body;
    const result = await settingsDomain.simulate({
      channel,
      address_text: String(address_text).trim(),
      subtotal
    });
    return res.json(ApiResponse.success(result));
  } catch (error) {
    next(error);
  }
}

// ============= ZONAS DE ENVÍO (admin, canal bot) =============

export async function listZones(_req: Request, res: Response, next: NextFunction) {
  try {
    return res.json(ApiResponse.success(await zonesDomain.listZones()));
  } catch (error) {
    next(error);
  }
}

export async function createZone(req: Request, res: Response, next: NextFunction) {
  try {
    const user = req.user as AuthenticatedUser;
    // validate() no reemplaza req.body: se parsea de nuevo para aplicar trim y defaults
    const zone = await zonesDomain.createZone(zoneBodySchema.parse(req.body), user.userId);
    return res.status(201).json(ApiResponse.success(zone));
  } catch (error) {
    next(error);
  }
}

export async function updateZone(req: Request, res: Response, next: NextFunction) {
  try {
    const user = req.user as AuthenticatedUser;
    const zone = await zonesDomain.updateZone(
      String(req.params.id),
      zoneBodySchema.parse(req.body),
      user.userId
    );
    return res.json(ApiResponse.success(zone));
  } catch (error) {
    next(error);
  }
}

export async function deleteZone(req: Request, res: Response, next: NextFunction) {
  try {
    const user = req.user as AuthenticatedUser;
    await zonesDomain.deleteZone(String(req.params.id), user.userId);
    return res.json(ApiResponse.success({ deleted: true }));
  } catch (error) {
    next(error);
  }
}

export async function matchZone(req: Request, res: Response, next: NextFunction) {
  try {
    const result = await zonesDomain.matchLocality(matchZoneSchema.parse(req.body));
    return res.json(ApiResponse.success(result));
  } catch (error) {
    next(error);
  }
}
