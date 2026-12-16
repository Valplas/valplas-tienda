// apps/api/src/modules/shipping/shipping.routes.ts

import { Router } from 'express';
import * as shippingController from './shipping.controller.js';
import { validate } from '../../shared/middleware/validation.middleware.js';
import { authMiddleware, requireRole } from '../../shared/middleware/auth.middleware.js';
import {
  createShippingCarrierSchema,
  updateShippingCarrierSchema,
  getShippingQuoteSchema,
  listShippingCarriersSchema
} from './shipping.validators.js';

const router = Router();

// ============= QUOTE (authenticated) / PUBLIC ROUTES =============

/**
 * @swagger
 * /api/shipping/quote:
 *   get:
 *     summary: Cotizar el envío a una dirección (por km desde el depósito)
 *     description: >
 *       Un cliente solo puede cotizar sus propias direcciones activas y el canal es siempre `web`.
 *       `admin`/`owner` pueden cotizar cualquier dirección y elegir `channel`.
 *       Si no se puede cotizar responde 200 con `options: []` y `error` con uno de:
 *       SHIPPING_NOT_CONFIGURED, ADDRESS_NOT_LOCATED, OUT_OF_RANGE, SHIPPING_UNAVAILABLE.
 *     tags: [Shipping]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: address_id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *       - in: query
 *         name: cart_total
 *         required: true
 *         schema:
 *           type: number
 *           minimum: 0
 *       - in: query
 *         name: channel
 *         description: Solo admin/owner; para el resto se ignora (siempre web)
 *         schema:
 *           type: string
 *           enum: [web, bot]
 *     responses:
 *       200:
 *         description: Opción de envío (0 o 1) y error de cotización, si lo hay
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 data:
 *                   type: object
 *                   properties:
 *                     options:
 *                       type: array
 *                       items:
 *                         type: object
 *                         properties:
 *                           carrierId: { type: string, format: uuid }
 *                           carrierName: { type: string }
 *                           pricingMode: { type: string, enum: [per_km] }
 *                           pricePerKm: { type: number }
 *                           distanceKm: { type: number }
 *                           freeShippingFrom: { type: number, nullable: true }
 *                           price: { type: number }
 *                           estimatedDaysMin: { type: integer, nullable: true }
 *                           estimatedDaysMax: { type: integer, nullable: true }
 *                     error:
 *                       type: object
 *                       nullable: true
 *                       properties:
 *                         code:
 *                           type: string
 *                           enum: [SHIPPING_NOT_CONFIGURED, ADDRESS_NOT_LOCATED, OUT_OF_RANGE, SHIPPING_UNAVAILABLE]
 *                         message: { type: string }
 *       401:
 *         description: No autenticado
 *       404:
 *         description: ADDRESS_NOT_FOUND (inexistente, inactiva o ajena)
 */
router.get(
  '/quote',
  authMiddleware,
  validate(getShippingQuoteSchema, 'query'),
  shippingController.getShippingQuote
);

/**
 * @swagger
 * /api/shipping/carriers:
 *   get:
 *     summary: Get active carriers (public)
 *     tags: [Shipping]
 *     parameters:
 *       - in: query
 *         name: page
 *         schema:
 *           type: integer
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: List of active carriers
 */
router.get(
  '/carriers',
  validate(listShippingCarriersSchema, 'query'),
  shippingController.getAllCarriers
);

// ============= ADMIN ROUTES =============

// Shipping Carriers (Admin only)
router.get(
  '/admin/carriers',
  authMiddleware,
  requireRole(['admin', 'owner']),
  validate(listShippingCarriersSchema, 'query'),
  shippingController.getAllCarriers
);

router.get(
  '/admin/carriers/:id',
  authMiddleware,
  requireRole(['admin', 'owner']),
  shippingController.getCarrierById
);

router.post(
  '/admin/carriers',
  authMiddleware,
  requireRole(['admin', 'owner']),
  validate(createShippingCarrierSchema, 'body'),
  shippingController.createCarrier
);

router.patch(
  '/admin/carriers/:id',
  authMiddleware,
  requireRole(['admin', 'owner']),
  validate(updateShippingCarrierSchema, 'body'),
  shippingController.updateCarrier
);

router.delete(
  '/admin/carriers/:id',
  authMiddleware,
  requireRole(['admin', 'owner']),
  shippingController.deleteCarrier
);

export default router;
