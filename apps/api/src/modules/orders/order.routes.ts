// apps/api/src/modules/orders/order.routes.ts

import { Router } from 'express';
import * as orderController from './order.controller.js';
import { validate } from '../../shared/middleware/validation.middleware.js';
import { authMiddleware, requireRole } from '../../shared/middleware/auth.middleware.js';
import {
  createOrderSchema,
  createAdminOrderSchema,
  updateAdminOrderSchema,
  updateOrderStatusSchema,
  listOrdersSchema,
  adminListOrdersSchema
} from './order.validators.js';

const router = Router();

// All order routes require authentication
router.use(authMiddleware);

// ============= USER ROUTES =============

/**
 * @swagger
 * /api/orders/me:
 *   get:
 *     summary: Get current user's orders
 *     tags: [Orders]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: page
 *         schema:
 *           type: integer
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *       - in: query
 *         name: status
 *         schema:
 *           type: string
 *       - in: query
 *         name: from_date
 *         schema:
 *           type: string
 *           format: date-time
 *       - in: query
 *         name: to_date
 *         schema:
 *           type: string
 *           format: date-time
 *     responses:
 *       200:
 *         description: User's orders
 */
router.get('/me', validate(listOrdersSchema, 'query'), orderController.getMyOrders);

/**
 * @swagger
 * /api/orders/me/summary:
 *   get:
 *     summary: Get user order summary statistics
 *     tags: [Orders]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Order summary
 */
router.get('/me/summary', orderController.getOrderSummary);

/**
 * @swagger
 * /api/orders:
 *   post:
 *     summary: Create new order
 *     tags: [Orders]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               items:
 *                 type: array
 *                 items:
 *                   type: object
 *                   properties:
 *                     product_id: { type: string, format: uuid }
 *                     quantity: { type: integer, minimum: 1 }
 *                     price_list_id:
 *                       type: string
 *                       format: uuid
 *                       description: "Lista web de la presentación elegida (requerida en la práctica: sin ella el pedido se rechaza)."
 *     responses:
 *       201:
 *         description: Order created
 *       400:
 *         description: "PRICE_TIER_NOT_FOUND: el producto no tiene un tier activo en la lista web indicada."
 */
router.post('/', validate(createOrderSchema, 'body'), orderController.createOrder);

/**
 * @swagger
 * /api/orders/number/{orderNumber}:
 *   get:
 *     summary: Get order by order number
 *     tags: [Orders]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: orderNumber
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Order details
 */
router.get('/number/:orderNumber', orderController.getOrderByNumber);

/**
 * @swagger
 * /api/orders/{id}:
 *   get:
 *     summary: Get order by ID
 *     tags: [Orders]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Order details
 */
router.get('/:id', orderController.getOrderById);

/**
 * @swagger
 * /api/orders/{id}/status:
 *   patch:
 *     summary: Update order status
 *     tags: [Orders]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *     responses:
 *       200:
 *         description: Order status updated
 *       403:
 *         description: El usuario no es admin/owner
 *       409:
 *         description: ORDER_STATUS_CONFLICT (el estado cambió mientras se procesaba) o SHIPMENT_ACTIVE (el pedido tiene un envío activo con un transportista)
 */
router.patch(
  '/:id/status',
  requireRole(['admin', 'owner']),
  validate(updateOrderStatusSchema, 'body'),
  orderController.updateOrderStatus
);

/**
 * @swagger
 * /api/orders/{id}/cancel:
 *   post:
 *     summary: Cancel order
 *     tags: [Orders]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               notes:
 *                 type: string
 *     responses:
 *       200:
 *         description: Order cancelled
 */
router.post('/:id/cancel', orderController.cancelOrder);

// ============= ADMIN ROUTES =============

/**
 * @swagger
 * /api/orders/admin/all:
 *   get:
 *     summary: Get all orders (admin only)
 *     tags: [Orders]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: user_id
 *         schema:
 *           type: string
 *       - in: query
 *         name: page
 *         schema:
 *           type: integer
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *       - in: query
 *         name: status
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: All orders
 */
router.get(
  '/admin/all',
  requireRole(['admin', 'owner']),
  validate(adminListOrdersSchema, 'query'),
  orderController.getAllOrders
);

/**
 * @swagger
 * /api/orders/admin/create:
 *   post:
 *     summary: Create order as admin for a specific user
 *     tags: [Orders]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [user_id, shipping_address_id, items]
 *             properties:
 *               user_id:
 *                 type: string
 *               shipping_address_id:
 *                 type: string
 *               items:
 *                 type: array
 *                 items:
 *                   type: object
 *                   required: [product_id, quantity, unit_price]
 *               notes:
 *                 type: string
 *               payment_method:
 *                 type: string
 *     responses:
 *       201:
 *         description: Order created by admin
 */
router.post(
  '/admin/create',
  requireRole(['admin', 'owner']),
  validate(createAdminOrderSchema, 'body'),
  orderController.createAdminOrder
);

/**
 * @swagger
 * /api/orders/admin/{id}:
 *   patch:
 *     summary: Update order items and address (admin only, processing status only)
 *     tags: [Orders]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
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
 *             required: [items]
 *             properties:
 *               shipping_address_id:
 *                 type: string
 *                 format: uuid
 *                 description: Nueva dirección del cliente. Si se omite se conserva la actual. No se valida cobertura de zona.
 *               shipping_cost_mode:
 *                 type: string
 *                 enum: [keep, recalculate]
 *                 default: keep
 *                 description: keep mantiene el costo de envío cobrado; recalculate cotiza el carrier del pedido para la nueva dirección
 *               items:
 *                 type: array
 *                 items:
 *                   type: object
 *                   properties:
 *                     product_id: { type: string, format: uuid }
 *                     price_list_id: { type: string, format: uuid }
 *                     quantity: { type: integer, minimum: 0 }
 *     responses:
 *       200:
 *         description: Pedido actualizado (total = subtotal + costo de envío)
 *       400:
 *         description: ORDER_NOT_EDITABLE, INVALID_SHIPPING_ADDRESS, SHIPPING_ADDRESS_LOCKED (carrier externo), SHIPPING_COST_NOT_RECALCULABLE, y errores de cotización por distancia (SHIPPING_NOT_CONFIGURED, OUT_OF_RANGE, ADDRESS_NOT_LOCATED, SHIPPING_UNAVAILABLE)
 */
router.patch(
  '/admin/:id',
  requireRole(['admin', 'owner']),
  validate(updateAdminOrderSchema, 'body'),
  orderController.updateAdminOrder
);

export default router;
