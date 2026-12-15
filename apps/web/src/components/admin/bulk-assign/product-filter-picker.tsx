'use client';

import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select';
import type { BulkPreviewFilter } from '@/services';
import type { Category, Brand } from '@/types';

export type FilterType = 'all' | 'category' | 'brand';

export interface ProductFilterValue {
  filterType: FilterType;
  categoryId: string;
  brandId: string;
}

export const INITIAL_PRODUCT_FILTER: ProductFilterValue = {
  filterType: 'all',
  categoryId: '',
  brandId: ''
};

export function buildProductFilter({
  filterType,
  categoryId,
  brandId
}: ProductFilterValue): BulkPreviewFilter {
  if (filterType === 'category' && categoryId) return { categoryId };
  if (filterType === 'brand' && brandId) return { brandId };
  return { all: true };
}

/** Devuelve un mensaje de error si el filtro elegido está incompleto. */
export function validateProductFilter({
  filterType,
  categoryId,
  brandId
}: ProductFilterValue): string | null {
  if (filterType === 'category' && !categoryId) return 'Seleccioná una categoría';
  if (filterType === 'brand' && !brandId) return 'Seleccioná una marca';
  return null;
}

interface ProductFilterPickerProps {
  value: ProductFilterValue;
  onChange: (value: ProductFilterValue) => void;
  categories: Category[];
  brands: Brand[];
}

export function ProductFilterPicker({
  value,
  onChange,
  categories,
  brands
}: ProductFilterPickerProps) {
  const { filterType, categoryId, brandId } = value;

  return (
    <div className="space-y-3">
      <h2 className="text-base font-semibold">¿A qué productos aplicar?</h2>
      <div className="flex flex-wrap gap-2">
        {(['all', 'category', 'brand'] as FilterType[]).map((t) => (
          <Button
            key={t}
            type="button"
            variant={filterType === t ? 'default' : 'outline'}
            size="sm"
            onClick={() => onChange({ ...value, filterType: t })}
          >
            {t === 'all' ? 'Todos los productos' : t === 'category' ? 'Por categoría' : 'Por marca'}
          </Button>
        ))}
      </div>

      {filterType === 'category' && (
        <Select value={categoryId} onValueChange={(v) => onChange({ ...value, categoryId: v })}>
          <SelectTrigger className="w-64">
            <SelectValue placeholder="Seleccionar categoría..." />
          </SelectTrigger>
          <SelectContent>
            {categories.map((c) => (
              <SelectItem key={c.id} value={c.id}>
                {c.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}

      {filterType === 'brand' && (
        <Select value={brandId} onValueChange={(v) => onChange({ ...value, brandId: v })}>
          <SelectTrigger className="w-64">
            <SelectValue placeholder="Seleccionar marca..." />
          </SelectTrigger>
          <SelectContent>
            {brands.map((b) => (
              <SelectItem key={b.id} value={b.id}>
                {b.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </div>
  );
}
