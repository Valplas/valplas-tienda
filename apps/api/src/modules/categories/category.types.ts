import type { Category } from '@valplas/shared/types';

/**
 * Categoría con subcategorías anidadas
 */
export interface CategoryWithChildren extends Category {
  children: CategoryWithChildren[];
}

/**
 * Categoría con conteo de productos
 */
export interface CategoryWithCount extends Category {
  productCount: number;
  children?: CategoryWithCount[];
}

/**
 * Datos para crear categoría
 */
export interface CreateCategoryData {
  name: string;
  slug: string;
  description?: string | null;
  imageUrl?: string | null;
  parentId?: string | null;
  displayOrder?: number | null;
  isActive?: boolean | null;
  /** Sin normalizar; el service los normaliza. */
  tags?: string[] | null;
}

/**
 * Datos para actualizar categoría
 */
export interface UpdateCategoryData {
  name?: string;
  slug?: string;
  /** null limpia el campo */
  description?: string | null;
  imageUrl?: string | null;
  parentId?: string | null;
  /** null equivale a no enviarlo (columnas NOT NULL) */
  displayOrder?: number | null;
  isActive?: boolean | null;
  tags?: string[] | null;
}

/**
 * Datos para reordenar categorías
 */
export interface ReorderCategoryData {
  id: string;
  displayOrder: number;
}
