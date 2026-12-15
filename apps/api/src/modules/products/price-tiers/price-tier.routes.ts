import { Router } from 'express';
import * as controller from './price-tier.controller.js';
import { validate } from '../../../shared/middleware/validation.middleware.js';
import { authMiddleware, requireRole } from '../../../shared/middleware/auth.middleware.js';
import { apiRateLimiter } from '../../../shared/middleware/rate-limit.middleware.js';
import { bulkPreviewSchema, bulkConfirmSchema } from './price-tier.validator.js';

/**
 * Bulk price-tier operations router.
 * Mounted at /api/products/price-tiers (before /:id routes to avoid conflicts).
 */
const bulkRouter = Router();
bulkRouter.use(apiRateLimiter);

bulkRouter.post(
  '/bulk-preview',
  authMiddleware,
  requireRole(['admin', 'owner']),
  validate(bulkPreviewSchema),
  controller.bulkPreview
);

bulkRouter.post(
  '/bulk-confirm',
  authMiddleware,
  requireRole(['admin', 'owner']),
  validate(bulkConfirmSchema),
  controller.bulkConfirm
);

export { bulkRouter };

/**
 * Per-product price-tier router.
 * Mounted at /api/products/:id/price-tiers with mergeParams so :id is accessible.
 */
import { replaceProductTiersSchema } from './price-tier.validator.js';

const productTierRouter = Router({ mergeParams: true });
productTierRouter.use(apiRateLimiter);

/**
 * @swagger
 * /api/products/{id}/price-tiers:
 *   get:
 *     summary: Presentaciones del producto con lista web y lista del bot (admin)
 *     tags: [Products]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: "{ tiers: [{ id, productId, priceListId, priceListName, priceListActive, minQuantity, label, unitPrice | null, botPriceListId | null, botPriceListName | null, botPriceListActive | null, botUnitPrice | null, isActive, createdAt, updatedAt }] } — precio null si la lista de esa columna no está activa"
 *       401:
 *         description: Sin sesión
 *       403:
 *         description: Rol sin permiso (solo admin y owner)
 *       404:
 *         description: PRODUCT_NOT_FOUND
 */
productTierRouter.get(
  '/',
  authMiddleware,
  requireRole(['admin', 'owner']),
  controller.getProductTiers
);

/**
 * @swagger
 * /api/products/{id}/price-tiers:
 *   put:
 *     summary: Reemplaza todas las presentaciones del producto (lista web y lista del bot)
 *     tags: [Products]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [tiers]
 *             properties:
 *               tiers:
 *                 type: array
 *                 items:
 *                   type: object
 *                   required: [priceListId, minQuantity]
 *                   properties:
 *                     priceListId: { type: string, format: uuid }
 *                     botPriceListId:
 *                       type: string
 *                       format: uuid
 *                       nullable: true
 *                       description: UUID = asigna, null = el bot no la vende, ausente = conserva la de esa minQuantity
 *                     minQuantity: { type: integer, minimum: 1 }
 *                     label: { type: string, maxLength: 40, nullable: true }
 *     responses:
 *       200:
 *         description: "{ tiers } con la forma del GET"
 *       400:
 *         description: VALIDATION_ERROR, PRICE_LIST_NOT_FOUND (lista nueva inactiva o borrada) o DUPLICATE_BOT_PRICE_LIST
 *       401:
 *         description: Sin sesión
 *       403:
 *         description: Rol sin permiso
 *       404:
 *         description: PRODUCT_NOT_FOUND
 */
productTierRouter.put(
  '/',
  authMiddleware,
  requireRole(['admin', 'owner']),
  validate(replaceProductTiersSchema),
  controller.replaceProductTiers
);

export { productTierRouter };
export default bulkRouter;
