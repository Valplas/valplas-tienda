'use client';

import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { categorySchema, type CategoryFormData } from '@/lib/validations/category';
import { Category } from '@/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select';
import { TagsInput } from '@/components/admin/tags-input';
import { generateSlug } from '@/lib/utils';
import { getDescendantIds } from '@/lib/utils/tree';
import { useEffect, useRef } from 'react';

interface CategoryFormProps {
  category?: Category;
  allCategories: Category[];
  onSubmit: (data: CategoryFormData) => Promise<void>;
  onCancel: () => void;
  isLoading?: boolean;
}

export function CategoryForm({
  category,
  allCategories,
  onSubmit,
  onCancel,
  isLoading
}: CategoryFormProps) {
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitted },
    control,
    setValue,
    watch
  } = useForm<CategoryFormData>({
    resolver: zodResolver(categorySchema),
    defaultValues: category
      ? {
          name: category.name,
          slug: category.slug,
          parentId: category.parentId,
          displayOrder: category.displayOrder,
          description: category.description ?? '',
          isActive: category.isActive,
          imageUrl: category.imageUrl ?? '',
          tags: category.tags ?? []
        }
      : {
          name: '',
          slug: '',
          parentId: null,
          displayOrder: 0,
          description: '',
          isActive: true,
          imageUrl: '',
          tags: []
        }
  });

  // Los tags solo llegan con sesión admin vigente: sin ellos no se puede editar sin pisarlos
  const tagsUnavailable = !!category && category.tags === undefined;

  const name = useWatch({ control, name: 'name' });

  // Al crear, el slug sigue al nombre hasta que el usuario lo edite a mano (vaciarlo lo
  // vuelve a enganchar). Al editar no se toca: cambiarlo rompe URLs existentes.
  const slugEditedManually = useRef(false);
  useEffect(() => {
    if (category || slugEditedManually.current) return;
    setValue('slug', generateSlug(name ?? ''), { shouldValidate: isSubmitted });
  }, [name, category, setValue, isSubmitted]);

  // Get available parent categories (exclude self and descendants)
  const availableParents = allCategories.filter((c) => {
    if (!category) return true; // All available when creating

    // Exclude self
    if (c.id === category.id) return false;

    // Exclude descendants
    const descendants = getDescendantIds(allCategories, category.id);
    return !descendants.includes(c.id);
  });

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-6">
      {/* Name */}
      <div className="space-y-2 relative pb-5">
        <Label htmlFor="name">
          Nombre <span className="text-red-500">*</span>
        </Label>
        <Input
          id="name"
          {...register('name')}
          placeholder="Ej: Artículos Plásticos"
          disabled={isLoading}
        />
        {errors.name && (
          <p className="text-sm text-red-500 absolute bottom-0">{errors.name.message}</p>
        )}
      </div>

      {/* Slug */}
      <div className="space-y-2 relative pb-5">
        <Label htmlFor="slug">
          Slug <span className="text-red-500">*</span>
        </Label>
        <Input
          id="slug"
          {...register('slug', {
            onChange: (e) => {
              slugEditedManually.current = e.target.value !== '';
            }
          })}
          placeholder="articulos-plasticos"
          disabled={isLoading}
        />
        {errors.slug && (
          <p className="text-sm text-red-500 absolute bottom-0">{errors.slug.message}</p>
        )}
        <p className="text-xs text-muted-foreground">
          Se genera automáticamente. Solo minúsculas, números y guiones.
        </p>
      </div>

      {/* Parent Category */}
      <div className="space-y-2 relative pb-5">
        <Label htmlFor="parentId">Categoría Padre</Label>
        <Select
          value={watch('parentId') ?? 'none'}
          onValueChange={(value) => setValue('parentId', value === 'none' ? null : value)}
          disabled={isLoading}
        >
          <SelectTrigger>
            <SelectValue placeholder="Sin categoría padre (raíz)" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="none">Sin categoría padre (raíz)</SelectItem>
            {availableParents.map((c) => (
              <SelectItem key={c.id} value={c.id}>
                {c.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {errors.parentId && (
          <p className="text-sm text-red-500 absolute bottom-0">{errors.parentId.message}</p>
        )}
      </div>

      {/* Display Order */}
      <div className="space-y-2 relative pb-5">
        <Label htmlFor="displayOrder">Orden de Visualización</Label>
        <Input
          id="displayOrder"
          type="number"
          {...register('displayOrder', { valueAsNumber: true })}
          placeholder="0"
          disabled={isLoading}
          min={0}
        />
        {errors.displayOrder && (
          <p className="text-sm text-red-500 absolute bottom-0">{errors.displayOrder.message}</p>
        )}
        <p className="text-xs text-muted-foreground">
          Número menor aparece primero. Por defecto: 0
        </p>
      </div>

      {/* Image URL */}
      <div className="space-y-2 relative pb-5">
        <Label htmlFor="imageUrl">URL de la Imagen</Label>
        <Input
          id="imageUrl"
          {...register('imageUrl')}
          placeholder="https://ejemplo.com/imagen.jpg"
          disabled={isLoading}
        />
        {errors.imageUrl && (
          <p className="text-sm text-red-500 absolute bottom-0">{errors.imageUrl.message}</p>
        )}
      </div>

      {/* Description */}
      <div className="space-y-2 relative pb-5">
        <Label htmlFor="description">Descripción</Label>
        <Textarea
          id="description"
          {...register('description')}
          placeholder="Descripción opcional de la categoría"
          rows={3}
          disabled={isLoading}
        />
        {errors.description && (
          <p className="text-sm text-red-500 absolute bottom-0">{errors.description.message}</p>
        )}
      </div>

      {/* Tags */}
      <div className="space-y-2 pb-2">
        <Label htmlFor="tags">Tags de búsqueda</Label>
        <TagsInput
          id="tags"
          aria-label="Tags de búsqueda"
          value={watch('tags')}
          onChange={(tags) => setValue('tags', tags, { shouldDirty: true })}
          disabled={isLoading || tagsUnavailable}
        />
        {tagsUnavailable && (
          <p className="text-xs text-destructive">
            No se pudieron cargar los tags; volvé a iniciar sesión.
          </p>
        )}
        <p className="text-xs text-muted-foreground">
          Sinónimos con los que los clientes buscan esta categoría.
        </p>
      </div>

      {/* Is Active */}
      <div className="flex items-center space-x-2">
        <Checkbox
          id="isActive"
          checked={watch('isActive')}
          onCheckedChange={(checked) => setValue('isActive', !!checked)}
          disabled={isLoading}
        />
        <Label htmlFor="isActive" className="cursor-pointer">
          Categoría activa
        </Label>
      </div>

      {/* Actions */}
      <div className="flex justify-end gap-2 pt-4">
        <Button type="button" variant="outline" onClick={onCancel} disabled={isLoading}>
          Cancelar
        </Button>
        <Button type="submit" disabled={isLoading}>
          {isLoading ? 'Guardando...' : category ? 'Actualizar' : 'Crear'}
        </Button>
      </div>
    </form>
  );
}
