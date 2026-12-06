import type { Brand } from '@valplas/shared/types';

export interface BrandWithCount extends Brand {
  productCount: number;
}

export interface CreateBrandData {
  name: string;
  slug: string;
  description?: string | null;
  logoUrl?: string | null;
  isActive?: boolean | null;
}

export interface UpdateBrandData {
  name?: string;
  slug?: string;
  /** null limpia el campo */
  description?: string | null;
  logoUrl?: string | null;
  /** null equivale a no enviarlo (columna NOT NULL) */
  isActive?: boolean | null;
}

export interface BrandFilters {
  search?: string;
  isActive?: boolean;
  /** Paginación clásica (OFFSET). Si se omite, se pagina por cursor. */
  page?: number;
  /** Cursor opaco de la página anterior. */
  cursor?: string;
  limit?: number;
}
