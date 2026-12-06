// apps/api/src/tests/categories/category.validator.test.ts
//
// Solo name y slug son obligatorios; el resto es opcional y acepta null.

import { describe, it, expect } from 'vitest';
import {
  createCategorySchema,
  updateCategorySchema
} from '../../modules/categories/category.validator.js';

describe('createCategorySchema', () => {
  it('acepta solo name y slug', () => {
    expect(createCategorySchema.safeParse({ name: 'Baldes', slug: 'baldes' }).success).toBe(true);
  });

  it('acepta null en todos los campos opcionales', () => {
    const result = createCategorySchema.safeParse({
      name: 'Baldes',
      slug: 'baldes',
      description: null,
      imageUrl: null,
      parentId: null,
      displayOrder: null,
      isActive: null,
      tags: null
    });
    expect(result.success).toBe(true);
  });

  it('exige name y slug', () => {
    const result = createCategorySchema.safeParse({ description: null });
    expect(result.success).toBe(false);
    const fields = result.error?.issues.map((i) => i.path.join('.'));
    expect(fields).toEqual(expect.arrayContaining(['name', 'slug']));
  });

  it('rechaza name o slug null', () => {
    expect(createCategorySchema.safeParse({ name: null, slug: 'baldes' }).success).toBe(false);
    expect(createCategorySchema.safeParse({ name: 'Baldes', slug: null }).success).toBe(false);
  });

  it('sigue validando el formato cuando el valor no es null', () => {
    expect(
      createCategorySchema.safeParse({ name: 'Baldes', slug: 'baldes', imageUrl: 'no-url' }).success
    ).toBe(false);
    expect(createCategorySchema.safeParse({ name: 'Baldes', slug: 'Baldes Grandes' }).success).toBe(
      false
    );
  });
});

describe('updateCategorySchema', () => {
  it('acepta null para limpiar campos opcionales', () => {
    const result = updateCategorySchema.safeParse({
      description: null,
      imageUrl: null,
      parentId: null
    });
    expect(result.success).toBe(true);
  });

  it('rechaza name o slug null', () => {
    expect(updateCategorySchema.safeParse({ name: null }).success).toBe(false);
    expect(updateCategorySchema.safeParse({ slug: null }).success).toBe(false);
  });
});
