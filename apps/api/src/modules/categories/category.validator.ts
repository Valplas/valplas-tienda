import { z } from 'zod';
import { tagsField } from '../products/product.validator.js';

/**
 * Schema para crear categoría
 */
export const createCategorySchema = z.object({
  name: z.string().min(1, 'Nombre es requerido').max(100, 'Nombre no puede exceder 100 caracteres'),

  slug: z
    .string()
    .min(1, 'Slug es requerido')
    .max(100, 'Slug no puede exceder 100 caracteres')
    .regex(/^[a-z0-9-]+$/, 'Slug solo puede contener minúsculas, números y guiones'),

  // Opcionales: aceptan null (o ausencia) además del valor
  description: z.string().max(1000, 'Descripción no puede exceder 1000 caracteres').nullish(),

  imageUrl: z.string().url('Debe ser una URL válida').max(500).nullish(),

  parentId: z.string().uuid('Parent ID debe ser UUID válido').nullish(),

  displayOrder: z.number().int().min(0).nullish(),

  isActive: z.boolean().nullish(),

  tags: tagsField.nullable()
});

/**
 * Schema para actualizar categoría
 */
export const updateCategorySchema = z
  .object({
    name: z.string().min(1).max(100).optional(),
    slug: z
      .string()
      .min(1)
      .max(100)
      .regex(/^[a-z0-9-]+$/)
      .optional(),
    // null limpia description/imageUrl/parentId; en el resto equivale a no enviarlo
    description: z.string().max(1000).nullish(),
    imageUrl: z.string().url().max(500).nullish(),
    parentId: z.string().uuid().nullish(),
    displayOrder: z.number().int().min(0).nullish(),
    isActive: z.boolean().nullish(),
    tags: tagsField.nullable()
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'Debe proporcionar al menos un campo para actualizar'
  });

/**
 * Schema para reordenar categorías
 */
export const reorderCategoriesSchema = z.object({
  categories: z
    .array(
      z.object({
        id: z.string().uuid(),
        displayOrder: z.number().int().min(0)
      })
    )
    .min(1, 'Debe proporcionar al menos una categoría para reordenar')
});

/**
 * Tipos inferidos
 */
export type CreateCategoryInput = z.infer<typeof createCategorySchema>;
export type UpdateCategoryInput = z.infer<typeof updateCategorySchema>;
export type ReorderCategoriesInput = z.infer<typeof reorderCategoriesSchema>;
