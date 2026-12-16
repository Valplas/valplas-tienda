// apps/api/src/modules/shipping/shipping.controller.ts

import type { Request, Response, NextFunction } from 'express';
import type { ShippingChannel } from './shipping-settings.types.js';
import * as shippingDomain from './shipping.domain.js';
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
