// apps/web/src/lib/services/products.service.ts

import { get, post, put, del } from '../api';
import type { ApiResponse } from '../api';
import type { Product, ProductImage } from '@/types';

// Re-export Product type for convenience
export type { Product };

// Shape cruda de una imagen tal como la devuelve la API (camelCase)
interface RawProductImage {
  id: string;
  url: string;
  altText?: string | null;
  displayOrder: number;
  isPrimary: boolean;
  width?: number | null;
  height?: number | null;
}

function mapRawImage(img: RawProductImage): ProductImage {
  return {
    id: img.id,
    url: img.url,
    altText: img.altText ?? null,
    displayOrder: img.displayOrder,
    isPrimary: img.isPrimary,
    width: img.width ?? null,
    height: img.height ?? null
  };
}

/** Valor de atributo que se manda al crear/editar un producto (admin). */
export interface ProductAttributeInput {
  attributeId: string;
  value: string | number;
}

export interface ProductFilters {
  search?: string;
  categoryId?: string;
  brandId?: string;
  minPrice?: number;
  maxPrice?: number;
  inStock?: boolean;
  featured?: boolean;
  sort?: 'price_asc' | 'price_desc' | 'name_asc' | 'name_desc' | 'newest' | 'oldest';
  page?: number;
  limit?: number;
}

/**
 * Obtener lista de productos con filtros
 */
export async function getProducts(filters?: ProductFilters): Promise<ApiResponse<Product[]>> {
  const params = new URLSearchParams();

  if (filters) {
    Object.entries(filters).forEach(([key, value]) => {
      if (value !== undefined && value !== null) {
        params.append(key, value.toString());
      }
    });
  }

  const queryString = params.toString();
  const endpoint = `/products${queryString ? `?${queryString}` : ''}`;

  return get<Product[]>(endpoint);
}

// El backend envuelve el producto único en { product: {...} } (ApiResponse.success({ product })).
type SingleProductResponse = { product: DetailRawProduct };

// Shape crudo de un producto individual: campos planos de categoría/marca +
// imágenes como objetos. ProductDetail espera category/brand anidados,
// images como string[] y tiers (no priceTiers), así que adaptamos.
interface DetailRawProduct extends RawProduct {
  sku?: string;
  availableStock?: number;
  description?: string;
}

/**
 * Adapta el producto crudo de la API al shape que consume <ProductDetail>:
 * - images: string[] (extrae url de cada objeto)
 * - tiers: desde priceTiers
 * - category/brand: objetos { id, name } desde los campos planos
 */
function adaptProductDetail(raw: DetailRawProduct): Product {
  const images = Array.isArray(raw.images) ? raw.images.map(mapRawImage) : [];
  const price = getEffectivePrice(raw);

  return {
    ...raw,
    price,
    finalPrice: price,
    images,
    tiers: raw.priceTiers ?? [],
    category: raw.categoryId ? { id: raw.categoryId, name: raw.categoryName ?? '' } : null,
    brand: raw.brandId ? { id: raw.brandId, name: raw.brandName ?? '' } : null
  } as unknown as Product;
}

/**
 * Obtener producto por ID
 */
export async function getProductById(id: string): Promise<Product> {
  const response = await get<SingleProductResponse>(`/products/${id}`);

  if (response.success && response.data?.product) {
    return adaptProductDetail(response.data.product);
  }

  throw new Error(response.error?.message || 'Error al obtener producto');
}

/**
 * Obtener producto por slug
 */
export async function getProductBySlug(slug: string): Promise<Product> {
  const response = await get<SingleProductResponse>(`/products/slug/${slug}`);

  if (response.success && response.data?.product) {
    return adaptProductDetail(response.data.product);
  }

  throw new Error(response.error?.message || 'Error al obtener producto');
}

// ─── Admin helpers ────────────────────────────────────────────────────────────

// Raw shape returned by the API for a single product (all camelCase)
interface RawProduct {
  id: string;
  name: string;
  slug: string;
  description?: string;
  costPrice?: number; // pesos ARS — solo en endpoints admin
  price?: number; // precio de venta calculado por el server — solo en el detalle público
  isActive: boolean;
  categoryId?: string;
  categoryName?: string;
  brandId?: string;
  brandName?: string;
  availableStock?: number;
  images?: RawProductImage[];
  priceTiers?: Array<{
    priceListId: string;
    priceListName?: string; // solo endpoints admin: el detalle público no lo expone (margen)
    minQuantity: number;
    unitPrice: number;
    label?: string | null;
    contains?: string | null;
    description?: string;
    bundlePrice?: number;
    savingsPercent?: number;
  }>;
  [key: string]: unknown;
}

// Precio efectivo de venta: el que manda el server (detalle público, sin costo)
// o, en endpoints admin, tier de menor cantidad mínima / costo si no hay lista
function getEffectivePrice(raw: RawProduct): number {
  if (raw.price !== undefined) return raw.price;
  const tiers = [...(raw.priceTiers ?? [])].sort((a, b) => a.minQuantity - b.minQuantity);
  return tiers[0]?.unitPrice ?? raw.costPrice ?? 0;
}

/**
 * Maps API response fields to the frontend Product shape.
 * API returns camelCase after middleware conversion.
 */
export function normalizeProduct(raw: RawProduct): Product {
  const costPrice = raw.costPrice ?? 0;
  const price = getEffectivePrice(raw);
  return {
    id: raw.id,
    name: raw.name,
    slug: raw.slug,
    description: raw.description ?? '',
    costPrice,
    price,
    finalPrice: price,
    isActive: raw.isActive,
    categoryId: raw.categoryId ?? '',
    brandId: raw.brandId ?? '',
    // La API manda categoría/marca como campos planos; la UI los lee anidados
    category: raw.categoryId ? { id: raw.categoryId, name: raw.categoryName ?? '' } : null,
    brand: raw.brandId ? { id: raw.brandId, name: raw.brandName ?? '' } : null,
    availableStock: raw.availableStock ?? 0,
    imageUrl: raw.images?.[0]?.url ?? '',
    images: Array.isArray(raw.images) ? raw.images.map(mapRawImage) : [],
    sku: (raw.sku as string) ?? '',
    stock: (raw.stock as number) ?? 0,
    weight: (raw.weight as number | null) ?? null,
    width: (raw.width as number | null) ?? null,
    length: (raw.length as number | null) ?? null,
    height: (raw.height as number | null) ?? null,
    origin: (raw.origin as string | null) ?? null,
    isFeatured: (raw.isFeatured as boolean) ?? false,
    unitLabel: (raw.unitLabel as string | null) ?? null,
    unitContentQuantity: (raw.unitContentQuantity as number | null) ?? null,
    unitContentLabel: (raw.unitContentLabel as string | null) ?? null,
    tiers: raw.priceTiers ?? [],
    attributes: (raw.attributes as Product['attributes']) ?? [],
    tags: (raw.tags as string[] | undefined) ?? []
  } as unknown as Product;
}

// ─── Admin CRUD ───────────────────────────────────────────────────────────────

export type AdminProductSort =
  | 'name_asc'
  | 'name_desc'
  | 'price_asc'
  | 'price_desc'
  | 'stock_asc'
  | 'stock_desc'
  | 'updated_desc'
  | 'updated_asc';

export async function getAdminProducts(params?: {
  /** Sin page se pagina por cursor; con page, OFFSET clásico. */
  page?: number;
  cursor?: string;
  limit?: number;
  search?: string;
  categoryId?: string;
  brandId?: string;
  isActive?: boolean;
  sort?: AdminProductSort;
}) {
  const query = new URLSearchParams();
  if (params?.page) query.set('page', String(params.page));
  if (params?.cursor) query.set('cursor', params.cursor);
  if (params?.limit) query.set('limit', String(params.limit));
  if (params?.search) query.set('search', params.search);
  if (params?.categoryId) query.set('category_id', params.categoryId);
  if (params?.brandId) query.set('brand_id', params.brandId);
  if (params?.isActive !== undefined) query.set('is_active', String(params.isActive));
  if (params?.sort) query.set('sort', params.sort);

  const qs = query.toString();
  // API returns paginated shape: { success, data: RawProduct[], pagination: { total, totalPages, ... } }
  const res = await get<RawProduct[]>(`/products${qs ? `?${qs}` : ''}`);
  if (!res.success || !res.data) {
    return { products: [], total: 0, totalPages: 0, hasMore: false, nextCursor: null };
  }
  const pagination = res.pagination;
  return {
    products: res.data.map(normalizeProduct),
    total: pagination?.total ?? 0,
    totalPages: pagination?.totalPages ?? 0,
    hasMore: pagination?.hasMore ?? false,
    nextCursor: pagination?.cursor ?? null
  };
}

export async function createProduct(data: {
  name: string;
  slug: string;
  description?: string;
  costPrice: number; // pesos ARS
  categoryId: string;
  brandId?: string;
  sku: string; // required by backend
  stock?: number;
  weight?: number;
  width?: number;
  length?: number;
  height?: number;
  origin?: string;
  unitLabel?: string | null;
  unitContentQuantity?: number | null;
  unitContentLabel?: string | null;
  isFeatured?: boolean;
  isActive?: boolean;
  tempId?: string;
  tempImageOrder?: string[];
  attributes?: ProductAttributeInput[];
  tags?: string[];
}) {
  const res = await post<{ product: RawProduct }>('/products', data);
  if (!res.success || !res.data) throw new Error(res.error?.message ?? 'Error al crear producto');
  return normalizeProduct(res.data.product);
}

export async function updateProduct(
  id: string,
  data: Partial<{
    name: string;
    slug: string;
    description: string;
    costPrice: number; // pesos ARS
    categoryId: string;
    brandId: string;
    sku: string;
    stock: number;
    weight: number;
    width: number;
    length: number;
    height: number;
    origin: string;
    unitLabel: string | null;
    unitContentQuantity: number | null;
    unitContentLabel: string | null;
    isFeatured: boolean;
    isActive: boolean;
    attributes: ProductAttributeInput[];
    tags: string[];
  }>
) {
  const res = await put<{ product: RawProduct }>(`/products/${id}`, data);
  if (!res.success || !res.data)
    throw new Error(res.error?.message ?? 'Error al actualizar producto');
  return normalizeProduct(res.data.product);
}

export async function deleteProduct(id: string) {
  const res = await del(`/products/${id}`);
  if (!res.success) throw new Error(res.error?.message ?? 'Error al eliminar producto');
}
