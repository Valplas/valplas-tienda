// apps/web/src/lib/services/categories.service.ts

import { get, post, put, del } from '../api';
import type { Category } from '@/types';

type CategoryNode = Category & { children?: CategoryNode[] };

/** Recorre el árbol en preorden: cada padre seguido de sus subcategorías. */
function flattenCategoryTree(nodes: CategoryNode[]): Category[] {
  return nodes.flatMap(({ children, ...category }) => [
    category,
    ...flattenCategoryTree(children ?? [])
  ]);
}

/**
 * Obtener todas las categorías como lista plana (cada una con su parentId).
 * La API devuelve el árbol (raíces con `children` anidados); se aplana acá para que
 * las subcategorías no se pierdan en los consumidores, que trabajan con la lista.
 */
export async function getCategories(options?: {
  /** Incluir inactivas: la API solo lo respeta para admin/owner. */
  includeInactive?: boolean;
}): Promise<Category[]> {
  const query = options?.includeInactive ? '?include_inactive=true' : '';
  const response = await get<{ categories: CategoryNode[] }>(`/categories${query}`);

  if (response.success && response.data) {
    return flattenCategoryTree(response.data.categories ?? []);
  }

  throw new Error(response.error?.message || 'Error al obtener categorías');
}

/**
 * Obtener categoría por ID
 */
export async function getCategoryById(id: string): Promise<Category> {
  const response = await get<Category>(`/categories/${id}`);

  if (response.success && response.data) {
    return response.data;
  }

  throw new Error(response.error?.message || 'Error al obtener categoría');
}

// ─── Admin CRUD ───────────────────────────────────────────────────────────────

export async function createCategory(data: {
  name: string;
  slug: string;
  parentId?: string | null;
  isActive?: boolean;
  displayOrder?: number;
  description?: string | null;
  imageUrl?: string | null;
  tags?: string[];
}) {
  const res = await post<{ category: Category }>('/categories', data);
  if (!res.success || !res.data) throw new Error(res.error?.message ?? 'Error al crear categoría');
  return res.data.category;
}

export async function updateCategory(
  id: string,
  data: Partial<{
    name: string;
    slug: string;
    parentId: string | null;
    isActive: boolean;
    displayOrder: number;
    description: string | null;
    imageUrl: string | null;
    tags: string[];
  }>
) {
  const res = await put<{ category: Category }>(`/categories/${id}`, data);
  if (!res.success || !res.data)
    throw new Error(res.error?.message ?? 'Error al actualizar categoría');
  return res.data.category;
}

export async function deleteCategory(id: string) {
  const res = await del(`/categories/${id}`);
  if (!res.success) throw new Error(res.error?.message ?? 'Error al eliminar categoría');
}
