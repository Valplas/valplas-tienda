import { AppError } from '../../shared/middleware/error.middleware.js';
import { transaction } from '../../infrastructure/database/client.js';
import { describePresentations, toPublicUnit } from '../catalog/presentation.js';
import { normalizeTags } from '../../shared/utils/tags.js';
import * as productRepository from './product.repository.js';
import * as attributeRepository from '../attributes/attribute.repository.js';
import * as attributeService from '../attributes/attribute.service.js';
import type { ProductAttributeView } from '../attributes/attribute.types.js';
import * as productImageService from './images/product-image.service.js';
import type {
  ProductFilters,
  ProductWithDetails,
  PublicProduct,
  CreateProductData,
  UpdateProductData
} from './product.types.js';

/**
 * Resuelve el filtro de visibilidad según rol. Solo admin y owner pueden
 * ver productos inactivos (o "todos"); cualquier otro rol —o anónimo—
 * queda forzado a solo activos aunque mande is_active en el query.
 */
export function resolveIsActiveFilter(
  role: string | undefined,
  requested: boolean | undefined
): boolean | undefined {
  const canSeeInactive = role === 'admin' || role === 'owner';
  return canSeeInactive ? requested : true;
}

/**
 * Quita el costo y agrega el precio de venta efectivo. Misma regla que
 * EFFECTIVE_PRICE_SQL del catálogo: tier de menor min_quantity. Un producto
 * sin tiers de lista web activa no se vende ni se muestra: lanza PRODUCT_NOT_FOUND.
 * Los tiers vienen ordenados por nombre de lista, por eso se busca el mínimo explícitamente.
 */
export function toPublicProduct(
  product: ProductWithDetails,
  attributes: ProductAttributeView[] = []
): PublicProduct {
  // `attributes` del detalle admin trae ids internos: se reemplaza por la vista pública
  const {
    costPrice: _costPrice,
    priceTiers,
    attributes: _adminAttributes,
    tags: _tags,
    ...rest
  } = product;
  const salesUnit = {
    label: product.unitLabel ?? null,
    contentQuantity:
      product.unitContentQuantity != null ? Number(product.unitContentQuantity) : null,
    contentLabel: product.unitContentLabel ?? null
  };
  // describePresentations ordena por minQuantity y NO incluye el nombre de la lista (margen)
  const publicTiers = describePresentations(
    salesUnit,
    priceTiers.map(({ priceListId, minQuantity, unitPrice, label }) => ({
      priceListId,
      minQuantity,
      unitPrice,
      label: label ?? null
    }))
  ).map((view) => ({
    priceListId: view.priceListId,
    minQuantity: view.bundleSize,
    unitPrice: view.unitPrice,
    bundlePrice: view.bundlePrice,
    label: view.label,
    contains: view.contains,
    savingsPercent: view.savingsPercent,
    description: view.description
  }));

  // Sin tier web activo el producto no se vende por la web: no existe para el publico
  if (publicTiers.length === 0) {
    throw new AppError('PRODUCT_NOT_FOUND', 'Producto no encontrado', 404);
  }

  return {
    ...rest,
    unit: toPublicUnit(salesUnit),
    attributes,
    priceTiers: publicTiers,
    price: publicTiers[0].unitPrice
  };
}

/**
 * Listar productos con filtros y paginación
 */
export async function listProducts(filters: ProductFilters) {
  const result = await productRepository.findProducts(filters);
  const limit = filters.limit || 24;

  // Por cursor: { limit, hasMore, cursor, total solo en la primera página }
  if (result.keyset) {
    return {
      products: result.products,
      pagination: {
        limit,
        hasMore: result.hasMore,
        cursor: result.nextCursor ?? undefined,
        total: result.total ?? undefined
      }
    };
  }

  const page = filters.page || 1;
  const total = result.total ?? 0;
  const totalPages = Math.ceil(total / limit);

  return {
    products: result.products,
    pagination: {
      page,
      limit,
      total,
      totalPages,
      hasMore: page < totalPages
    }
  };
}

/**
 * Obtener producto por ID
 */
export async function getProductById(id: string): Promise<ProductWithDetails> {
  const product = await productRepository.findProductById(id);

  if (!product) {
    throw new AppError('PRODUCT_NOT_FOUND', 'Producto no encontrado', 404);
  }

  return { ...product, attributes: await attributeRepository.findAdminValuesByProductId(id) };
}

/**
 * Obtener producto por slug (público: sin costo)
 */
export async function getProductBySlug(slug: string): Promise<PublicProduct> {
  const product = await productRepository.findProductBySlug(slug);

  if (!product) {
    throw new AppError('PRODUCT_NOT_FOUND', 'Producto no encontrado', 404);
  }

  const attributes = await attributeRepository.findValuesByProductIds([product.id]);
  return toPublicProduct(product, attributes.get(product.id) ?? []);
}

/**
 * Crear producto
 */
export async function createProduct(data: CreateProductData): Promise<ProductWithDetails> {
  // Verificar que SKU no exista
  const skuExists = await productRepository.skuExists(data.sku);
  if (skuExists) {
    throw new AppError('SKU_ALREADY_EXISTS', 'El SKU ya existe', 400);
  }

  // Verificar que slug no exista
  const slugExists = await productRepository.slugExists(data.slug);
  if (slugExists) {
    throw new AppError('SLUG_ALREADY_EXISTS', 'El slug ya existe', 400);
  }

  const attributeValues = data.attributes
    ? await attributeService.resolveProductValues(data.attributes)
    : null;

  // Crear producto y, si viene tempId, finalizar las imágenes en staging
  // (mover de temp/{tempId}/ a products/{id}/ + insertar filas) en la misma
  // transacción — ver product-image.service.ts#finalizeStagedImages.
  const product = await transaction(async (client) => {
    const created = await productRepository.createProduct(
      { ...data, tags: data.tags ? normalizeTags(data.tags) : undefined },
      client
    );
    if (data.tempId) {
      await productImageService.finalizeStagedImages(
        client,
        data.tempId,
        created.id,
        data.tempImageOrder
      );
    }
    if (attributeValues) {
      await attributeRepository.replaceProductValues(client, created.id, attributeValues);
    }
    return created;
  });

  // Retornar producto con detalles
  return getProductById(product.id);
}

/**
 * Actualizar producto
 */
export async function updateProduct(
  id: string,
  data: UpdateProductData
): Promise<ProductWithDetails> {
  // Verificar que el producto existe
  await getProductById(id);

  // Si se actualiza el slug, verificar que no exista
  if (data.slug) {
    const slugExists = await productRepository.slugExists(data.slug, id);
    if (slugExists) {
      throw new AppError('SLUG_ALREADY_EXISTS', 'El slug ya existe', 400);
    }
  }

  // `validate` no reasigna req.body: los tags se normalizan acá
  const { attributes, tags: rawTags, ...rest } = data;
  const fields = { ...rest, tags: rawTags ? normalizeTags(rawTags) : undefined };
  const attributeValues = attributes
    ? await attributeService.resolveProductValues(attributes)
    : null;
  const hasFields = Object.values(fields).some((value) => value !== undefined);

  // Producto y valores de atributos en la misma transacción
  await transaction(async (client) => {
    if (hasFields) {
      const updated = await productRepository.updateProduct(id, fields, client);
      if (!updated) {
        throw new AppError('PRODUCT_UPDATE_FAILED', 'No se pudo actualizar el producto', 500);
      }
    } else {
      // Solo cambian los atributos: igual cuenta como modificación del producto
      await client.query('UPDATE products SET updated_at = NOW() WHERE id = $1', [id]);
    }
    if (attributeValues) {
      await attributeRepository.replaceProductValues(client, id, attributeValues);
    }
  });

  // Retornar producto actualizado con detalles
  return getProductById(id);
}

/**
 * Eliminar producto (soft delete)
 */
export async function deleteProduct(id: string): Promise<void> {
  // Verificar que el producto existe
  await getProductById(id);

  // Soft delete
  const deleted = await productRepository.deleteProduct(id);

  if (!deleted) {
    throw new AppError('PRODUCT_DELETE_FAILED', 'No se pudo eliminar el producto', 500);
  }
}
