import { z } from 'zod';

// '' (input en blanco) se guarda como null
const tierLabelSchema = z
  .string()
  .max(40, 'label no puede exceder 40 caracteres')
  .nullable()
  .optional()
  .transform((v) => (v === '' ? null : v));

const tierInputSchema = z.object({
  priceListId: z.string().uuid('priceListId debe ser un UUID válido'),
  minQuantity: z
    .number({ error: 'minQuantity debe ser un número' })
    .int('minQuantity debe ser un entero')
    .min(1, 'minQuantity debe ser mayor o igual a 1'),
  label: tierLabelSchema
});

// Dos presentaciones con la misma lista de precios hacen ambigua la búsqueda por (producto, lista)
const tiersSchema = z
  .array(tierInputSchema)
  .min(1, 'Debe especificar al menos un tier')
  .refine((tiers) => new Set(tiers.map((t) => t.priceListId)).size === tiers.length, {
    message: 'No puede haber dos presentaciones con la misma lista de precios'
  });

const filterSchema = z
  .object({
    all: z.boolean().optional(),
    categoryId: z.string().uuid().optional(),
    brandId: z.string().uuid().optional()
  })
  .refine((f) => f.all === true || f.categoryId !== undefined || f.brandId !== undefined, {
    message: 'Debe especificar un filtro: all, categoryId o brandId'
  });

// PUT por producto: suma la lista del bot (ausente = conservar, null = sin lista)
const replaceTierInputSchema = tierInputSchema.extend({
  botPriceListId: z.string().uuid('botPriceListId debe ser un UUID válido').nullable().optional()
});

const replaceTiersSchema = z
  .array(replaceTierInputSchema)
  .min(1, 'Debe especificar al menos un tier')
  .refine((tiers) => new Set(tiers.map((t) => t.priceListId)).size === tiers.length, {
    message: 'No puede haber dos presentaciones con la misma lista de precios'
  })
  .refine(
    (tiers) => {
      const bot = tiers.map((t) => t.botPriceListId).filter((id): id is string => !!id);
      return new Set(bot).size === bot.length;
    },
    { message: 'No puede haber dos presentaciones con la misma lista del bot' }
  );

export const replaceProductTiersSchema = z.object({
  tiers: replaceTiersSchema
});

export const bulkPreviewSchema = z.object({
  tiers: tiersSchema,
  filter: filterSchema
});

export const bulkConfirmSchema = z.object({
  tiers: tiersSchema,
  filter: filterSchema,
  conflictResolution: z.enum(['skip', 'overwrite'])
});

const botMappingsSchema = z
  .array(
    z.object({
      webPriceListId: z.string().uuid('webPriceListId debe ser un UUID válido'),
      botPriceListId: z.string().uuid('botPriceListId debe ser un UUID válido')
    })
  )
  .min(1, 'Debe especificar al menos una fila')
  .refine((rows) => new Set(rows.map((r) => r.webPriceListId)).size === rows.length, {
    message: 'No puede haber dos filas con la misma lista web'
  });

export const botBulkPreviewSchema = z.object({
  mappings: botMappingsSchema,
  filter: filterSchema
});

export const botBulkConfirmSchema = z.object({
  mappings: botMappingsSchema,
  filter: filterSchema,
  conflictResolution: z.enum(['skip', 'overwrite'])
});
