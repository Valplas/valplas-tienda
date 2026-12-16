// apps/api/src/modules/shipping/shipping.validators.ts

import { z } from 'zod';

// Shipping Carrier validators
export const createShippingCarrierSchema = z.object({
  name: z.string().min(2).max(100),
  code: z
    .string()
    .min(2)
    .max(50)
    .regex(
      /^[a-z0-9_-]+$/,
      'Code must contain only lowercase letters, numbers, hyphens and underscores'
    ),
  logo_url: z.string().url().optional(),
  is_active: z.boolean().optional().default(true),
  is_external: z.boolean().optional().default(false),
  config: z.record(z.string(), z.any()).optional()
});

export const updateShippingCarrierSchema = z.object({
  name: z.string().min(2).max(100).optional(),
  code: z
    .string()
    .min(2)
    .max(50)
    .regex(
      /^[a-z0-9_-]+$/,
      'Code must contain only lowercase letters, numbers, hyphens and underscores'
    )
    .optional(),
  logo_url: z.string().url().optional(),
  is_active: z.boolean().optional(),
  is_external: z.boolean().optional(),
  config: z.record(z.string(), z.any()).optional()
});

// Query validators
export const listShippingCarriersSchema = z.object({
  page: z.coerce.number().int().min(1).optional().default(1),
  limit: z.coerce.number().int().min(1).max(100).optional().default(20),
  is_active: z.enum(['true', 'false']).optional()
});

// Cotización web por dirección (query params → coerce desde string)
export const getShippingQuoteSchema = z.object({
  address_id: z.string().uuid(),
  cart_total: z.coerce.number().min(0),
  channel: z.enum(['web', 'bot']).optional()
});
