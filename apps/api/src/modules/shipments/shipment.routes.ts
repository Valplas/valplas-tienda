// apps/api/src/modules/shipments/shipment.routes.ts

import { Router } from 'express';
import * as shipmentController from './shipment.controller.js';
import { validate } from '../../shared/middleware/validation.middleware.js';
import { authMiddleware, requireRole } from '../../shared/middleware/auth.middleware.js';
import {
  branchesSearchSchema,
  createShipmentSchema,
  idParamSchema,
  integrationCodeParamSchema,
  integrationPatchSchema,
  integrationsQuerySchema,
  orderIdParamSchema,
  previewQuerySchema
} from './shipment.validators.js';

const router = Router();

// Todo el backoffice de envíos es solo para admin / owner
router.use(authMiddleware, requireRole(['admin', 'owner']));

/**
 * @swagger
 * /api/shipments/config:
 *   get:
 *     summary: Transportistas activos para crear envíos (entorno y admin encendidos), sin secretos
 *     tags: [Shipments]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: "{ carriers: [{ code, name, envMode, capabilities }] }"
 *       403:
 *         description: No es admin
 */
router.get('/config', shipmentController.config);

/**
 * @swagger
 * /api/shipments/integrations:
 *   get:
 *     summary: Integraciones de envío (transportistas con adapter) con su estado de entorno y admin
 *     description: >
 *       Jerarquía entorno > admin. active = entorno encendido (envMode != disabled) y switch del
 *       admin encendido. reason indica por qué está inactivo (env_disabled, admin_disabled).
 *     tags: [Shipments]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: active
 *         schema:
 *           type: string
 *           enum: ['true', 'false']
 *         description: Sin el parámetro devuelve todas
 *     responses:
 *       200:
 *         description: "[{ code, name, envKey, envMode, envEnabled, adminEnabled, active, reason, capabilities, activeShipments }]"
 *       403:
 *         description: No es admin
 */
router.get(
  '/integrations',
  validate(integrationsQuerySchema, 'query'),
  shipmentController.integrations
);

/**
 * @swagger
 * /api/shipments/integrations/{code}:
 *   patch:
 *     summary: Encender o apagar un transportista desde el admin
 *     description: >
 *       Apagado: no se crean envíos nuevos, pero los activos siguen con tracking, rótulo y
 *       cancelación. No se puede encender si el entorno lo apaga (409 CARRIER_ENV_DISABLED).
 *     tags: [Shipments]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: code
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [enabled]
 *             properties:
 *               enabled:
 *                 type: boolean
 *     responses:
 *       200:
 *         description: Estado actualizado del transportista
 *       404:
 *         description: CARRIER_NOT_INTEGRATED o CARRIER_NOT_FOUND
 *       409:
 *         description: CARRIER_ENV_DISABLED
 */
router.patch(
  '/integrations/:code',
  validate(integrationCodeParamSchema, 'params'),
  validate(integrationPatchSchema, 'body'),
  shipmentController.setIntegration
);

/**
 * @swagger
 * /api/shipments/branches/search:
 *   post:
 *     summary: Sucursales del transportista para retiro cerca de un código postal
 *     description: POST para que el código postal no viaje en la URL.
 *     tags: [Shipments]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [carrier, postcode]
 *             properties:
 *               carrier:
 *                 type: string
 *                 example: andreani
 *               postcode:
 *                 type: string
 *               limit:
 *                 type: integer
 *                 minimum: 1
 *                 maximum: 50
 *                 default: 20
 *     responses:
 *       200:
 *         description: Lista de sucursales
 *       400:
 *         description: Código postal inválido
 *       409:
 *         description: CARRIER_DISABLED o SHIPMENT_BRANCHES_UNSUPPORTED
 */
router.post(
  '/branches/search',
  validate(branchesSearchSchema, 'body'),
  shipmentController.branches
);

/**
 * @swagger
 * /api/shipments/orders/{orderId}/preview:
 *   get:
 *     summary: Vista previa del envío de un pedido con un transportista (bultos, campos propios, avisos)
 *     tags: [Shipments]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: orderId
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *       - in: query
 *         name: carrier
 *         required: true
 *         schema:
 *           type: string
 *       - in: query
 *         name: carrier_fields
 *         description: JSON con los campos editables del transportista (ej. {"localidad":"X"})
 *         schema:
 *           type: string
 *       - in: query
 *         name: service_type
 *         schema:
 *           type: string
 *           enum: [home_delivery, branch_pickup]
 *       - in: query
 *         name: branch_id
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Preview con canCreate y blockReason
 *       404:
 *         description: Pedido no encontrado o CARRIER_NOT_INTEGRATED
 *       409:
 *         description: CARRIER_DISABLED
 */
router.get(
  '/orders/:orderId/preview',
  validate(orderIdParamSchema, 'params'),
  validate(previewQuerySchema, 'query'),
  shipmentController.preview
);

/**
 * @swagger
 * /api/shipments/orders/{orderId}:
 *   post:
 *     summary: Generar el envío de un pedido con un transportista (alta + etiqueta)
 *     tags: [Shipments]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: orderId
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [carrier, service_type]
 *             properties:
 *               carrier:
 *                 type: string
 *                 example: andreani
 *               service_type:
 *                 type: string
 *                 enum: [home_delivery, branch_pickup]
 *               branch_id:
 *                 type: string
 *               carrier_fields:
 *                 type: object
 *                 additionalProperties: { type: string }
 *                 description: Campos propios del transportista (ej. localidad de Andreani)
 *               packages:
 *                 type: array
 *                 items:
 *                   type: object
 *                   required: [kilos, volume_cm3]
 *                   properties:
 *                     kilos: { type: number }
 *                     volume_cm3: { type: number }
 *                     largo_cm: { type: number }
 *                     ancho_cm: { type: number }
 *                     alto_cm: { type: number }
 *     responses:
 *       201:
 *         description: Envío creado
 *       202:
 *         description: Alta enviada al transportista, pendiente de confirmación (status requesting)
 *       409:
 *         description: SHIPMENT_ORDER_NOT_READY, SHIPMENT_ALREADY_EXISTS o CARRIER_DISABLED
 *       422:
 *         description: ORDER_ADDRESS_REQUIRED, SHIPMENT_BRANCH_INVALID, rechazo del transportista (ej. ANDREANI_VALIDATION)
 *       502:
 *         description: CARRIER_UNAVAILABLE o CARRIER_CREATE_UNCONFIRMED (alta no idempotente sin confirmar)
 */
router.post(
  '/orders/:orderId',
  validate(orderIdParamSchema, 'params'),
  validate(createShipmentSchema, 'body'),
  shipmentController.create
);

/**
 * @swagger
 * /api/shipments/{id}/cancel:
 *   post:
 *     summary: Cancelar un envío (solo antes de la admisión física)
 *     tags: [Shipments]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     responses:
 *       200:
 *         description: Envío en cancelling (cancelación asíncrona) o cancelled (inmediata)
 *       409:
 *         description: SHIPMENT_NOT_CANCELLABLE
 */
router.post('/:id/cancel', validate(idParamSchema, 'params'), shipmentController.cancel);

/**
 * @swagger
 * /api/shipments/{id}/discard:
 *   post:
 *     summary: Descartar un envío trabado en requesting o cancelling (solo local, no llama al transportista)
 *     description: >
 *       Pasa el envío a error (requesting) o cancelled (cancelling) y devuelve el pedido a
 *       processing. El envío puede seguir existiendo en el portal del transportista: verificarlo ahí.
 *     tags: [Shipments]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     responses:
 *       200:
 *         description: Envío descartado
 *       404:
 *         description: Envío no encontrado
 *       409:
 *         description: SHIPMENT_NOT_DISCARDABLE (solo requesting o cancelling)
 */
router.post('/:id/discard', validate(idParamSchema, 'params'), shipmentController.discard);

/**
 * @swagger
 * /api/shipments/{id}/refresh:
 *   post:
 *     summary: Consultar al transportista el estado actual del envío
 *     tags: [Shipments]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     responses:
 *       200:
 *         description: Envío actualizado
 *       404:
 *         description: Envío no encontrado
 */
router.post('/:id/refresh', validate(idParamSchema, 'params'), shipmentController.refresh);

/**
 * @swagger
 * /api/shipments/{id}/label:
 *   get:
 *     summary: Descargar la etiqueta del envío (PDF)
 *     tags: [Shipments]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     responses:
 *       200:
 *         description: PDF de la etiqueta
 *         content:
 *           application/pdf:
 *             schema:
 *               type: string
 *               format: binary
 *       409:
 *         description: SHIPMENT_LABEL_NOT_READY
 */
router.get('/:id/label', validate(idParamSchema, 'params'), shipmentController.label);

export default router;
