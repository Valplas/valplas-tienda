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
import {
  channelParamsSchema,
  simulateShippingSchema,
  updateChannelSettingsSchema,
  updateDepotSchema
} from './shipping-settings.validators.js';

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
 *       SHIPPING_NOT_CONFIGURED, ADDRESS_NOT_FOUND, OUT_OF_RANGE, SHIPPING_UNAVAILABLE.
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
 *                           enum: [SHIPPING_NOT_CONFIGURED, ADDRESS_NOT_FOUND, OUT_OF_RANGE, SHIPPING_UNAVAILABLE]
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
 *     summary: Transportistas propios activos (público)
 *     description: >
 *       Solo transportistas activos, no externos y no borrados, con columnas públicas
 *       (id, name, code, logo_url). Los externos (Andreani, Correo Argentino) no se listan.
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
  shippingController.getPublicCarriers
);

// ============= SETTINGS (admin: depósito, canales y simulador) =============

const adminOnly = [authMiddleware, requireRole(['admin', 'owner'])];

/**
 * @swagger
 * /api/shipping/settings:
 *   get:
 *     summary: Configuración de envío por km (depósito y canales web/bot)
 *     tags: [Shipping]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: "{ depot: { address, placeId, located }, channels: { web, bot } }"
 *       401:
 *         description: No autenticado
 *       403:
 *         description: Sin permisos
 */
router.get('/settings', ...adminOnly, shippingController.getSettings);

/**
 * @swagger
 * /api/shipping/settings/depot:
 *   put:
 *     summary: Cambiar la dirección del depósito (se geocodifica con Google)
 *     tags: [Shipping]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [address]
 *             properties:
 *               address: { type: string, minLength: 5, maxLength: 200 }
 *     responses:
 *       200:
 *         description: Depósito guardado ({ address, placeId, located })
 *       400:
 *         description: VALIDATION_ERROR | DEPOT_NOT_LOCATED
 *       503:
 *         description: SHIPPING_UNAVAILABLE (Google no responde)
 */
router.put(
  '/settings/depot',
  ...adminOnly,
  validate(updateDepotSchema, 'body'),
  shippingController.updateDepot
);

/**
 * @swagger
 * /api/shipping/settings/simulate:
 *   post:
 *     summary: Simular una cotización con una dirección en texto libre
 *     description: Ignora is_active; exige carrier, precio por km y distancia máxima. No guarda direcciones ni usa la caché de rutas.
 *     tags: [Shipping]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [channel, address_text, subtotal]
 *             properties:
 *               channel: { type: string, enum: [web, bot] }
 *               address_text: { type: string, minLength: 5, maxLength: 300 }
 *               subtotal: { type: number, minimum: 0 }
 *     responses:
 *       200:
 *         description: "{ option, error } con error SHIPPING_NOT_CONFIGURED | ADDRESS_NOT_FOUND | OUT_OF_RANGE | SHIPPING_UNAVAILABLE"
 *       400:
 *         description: VALIDATION_ERROR
 */
router.post(
  '/settings/simulate',
  ...adminOnly,
  validate(simulateShippingSchema, 'body'),
  shippingController.simulateShipping
);

/**
 * @swagger
 * /api/shipping/settings/channels/{channel}:
 *   put:
 *     summary: Guardar la configuración de envío por km de un canal
 *     tags: [Shipping]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: channel
 *         required: true
 *         schema: { type: string, enum: [web, bot] }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [is_active, carrier_id, price_per_km, max_distance_km, free_shipping_bands, estimated_days_min, estimated_days_max]
 *             properties:
 *               is_active: { type: boolean }
 *               carrier_id: { type: string, format: uuid, nullable: true }
 *               price_per_km: { type: number, exclusiveMinimum: 0, maximum: 10000000, nullable: true }
 *               max_distance_km: { type: number, exclusiveMinimum: 0, maximum: 2000, nullable: true, description: Un decimal como máximo }
 *               free_shipping_bands:
 *                 type: array
 *                 maxItems: 20
 *                 description: max_km estrictamente creciente y <= max_distance_km
 *                 items:
 *                   type: object
 *                   properties:
 *                     max_km: { type: number, exclusiveMinimum: 0 }
 *                     min_amount: { type: number, exclusiveMinimum: 0 }
 *               estimated_days_min: { type: integer, minimum: 1, maximum: 60, nullable: true }
 *               estimated_days_max: { type: integer, minimum: 1, maximum: 60, nullable: true }
 *     responses:
 *       200:
 *         description: Configuración guardada
 *       400:
 *         description: VALIDATION_ERROR | INVALID_CARRIER
 */
router.put(
  '/settings/channels/:channel',
  ...adminOnly,
  validate(channelParamsSchema, 'params'),
  validate(updateChannelSettingsSchema, 'body'),
  shippingController.updateChannelSettings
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
