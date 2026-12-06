'use client';

import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { brandSchema, type BrandFormData } from '@/lib/validations/brand';
import { Brand } from '@/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { generateSlug } from '@/lib/utils';
import { useEffect, useRef } from 'react';

interface BrandFormProps {
  brand?: Brand;
  onSubmit: (data: BrandFormData) => Promise<void>;
  onCancel: () => void;
  isLoading?: boolean;
}

export function BrandForm({ brand, onSubmit, onCancel, isLoading }: BrandFormProps) {
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitted },
    control,
    setValue,
    watch
  } = useForm<BrandFormData>({
    resolver: zodResolver(brandSchema),
    defaultValues: brand
      ? {
          name: brand.name,
          slug: brand.slug,
          logoUrl: brand.logoUrl ?? '',
          description: brand.description ?? '',
          isActive: brand.isActive
        }
      : {
          name: '',
          slug: '',
          logoUrl: '',
          description: '',
          isActive: true
        }
  });

  const name = useWatch({ control, name: 'name' });

  // Al crear, el slug sigue al nombre hasta que el usuario lo edite a mano (vaciarlo lo
  // vuelve a enganchar). Al editar no se toca: cambiarlo rompe URLs existentes.
  const slugEditedManually = useRef(false);
  useEffect(() => {
    if (brand || slugEditedManually.current) return;
    setValue('slug', generateSlug(name ?? ''), { shouldValidate: isSubmitted });
  }, [name, brand, setValue, isSubmitted]);

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-6">
      {/* Name */}
      <div className="space-y-2 relative pb-5">
        <Label htmlFor="name">
          Nombre <span className="text-red-500">*</span>
        </Label>
        <Input id="name" {...register('name')} placeholder="Ej: Philips" disabled={isLoading} />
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
          placeholder="philips"
          disabled={isLoading}
        />
        {errors.slug && (
          <p className="text-sm text-red-500 absolute bottom-0">{errors.slug.message}</p>
        )}
        <p className="text-xs text-muted-foreground">
          Se genera automáticamente. Solo minúsculas, números y guiones.
        </p>
      </div>

      {/* Logo URL */}
      <div className="space-y-2 relative pb-5">
        <Label htmlFor="logoUrl">URL del Logo</Label>
        <Input
          id="logoUrl"
          {...register('logoUrl')}
          placeholder="https://ejemplo.com/logo.png"
          disabled={isLoading}
        />
        {errors.logoUrl && (
          <p className="text-sm text-red-500 absolute bottom-0">{errors.logoUrl.message}</p>
        )}
      </div>

      {/* Description */}
      <div className="space-y-2 relative pb-5">
        <Label htmlFor="description">Descripción</Label>
        <Textarea
          id="description"
          {...register('description')}
          placeholder="Descripción opcional de la marca"
          rows={3}
          disabled={isLoading}
        />
        {errors.description && (
          <p className="text-sm text-red-500 absolute bottom-0">{errors.description.message}</p>
        )}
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
          Marca activa
        </Label>
      </div>

      {/* Actions */}
      <div className="flex justify-end gap-2 pt-4">
        <Button type="button" variant="outline" onClick={onCancel} disabled={isLoading}>
          Cancelar
        </Button>
        <Button type="submit" disabled={isLoading}>
          {isLoading ? 'Guardando...' : brand ? 'Actualizar' : 'Crear'}
        </Button>
      </div>
    </form>
  );
}
