import { z } from 'zod';
import { ARGENTINA_PROVINCES } from '../addresses/address.validators.js';

const channelEnum = z.enum(['web', 'bot']);

export const channelParamsSchema = z.object({ channel: channelEnum });

export const updateDepotSchema = z.object({
  address: z.string().trim().min(5).max(200)
});

export const simulateShippingSchema = z.object({
  channel: channelEnum,
  address_text: z.string().trim().min(5).max(300),
  subtotal: z.number().min(0)
});

const bandSchema = z.object({
  max_km: z.number().positive(),
  min_amount: z.number().positive()
});

const dayCount = z.number().int().min(1).max(60).nullable();

export const updateChannelSettingsSchema = z
  .object({
    is_active: z.boolean(),
    /** Sin el campo se conserva el modo actual (clientes viejos del panel no lo mandan). */
    pricing_mode: z.enum(['per_km', 'per_zone']).optional(),
    carrier_id: z.string().uuid().nullable(),
    price_per_km: z.number().positive().max(10_000_000).nullable(),
    max_distance_km: z
      .number()
      .positive()
      .max(2000)
      .refine((n) => Math.round(n * 10) / 10 === n, 'Máximo un decimal')
      .nullable(),
    free_shipping_bands: z.array(bandSchema).max(20),
    estimated_days_min: dayCount,
    estimated_days_max: dayCount
  })
  .superRefine((value, ctx) => {
    if (value.is_active) {
      if (!value.carrier_id) {
        ctx.addIssue({ code: 'custom', path: ['carrier_id'], message: 'Requerido para activar' });
      }
    }
    // Por zona no usa precio por km ni distancia máxima. Sin pricing_mode el modo es el actual,
    // que el schema no conoce: lo valida el dominio (updateChannel) con el modo resuelto.
    if (value.is_active && value.pricing_mode === 'per_km') {
      if (value.price_per_km === null) {
        ctx.addIssue({ code: 'custom', path: ['price_per_km'], message: 'Requerido para activar' });
      }
      if (value.max_distance_km === null) {
        ctx.addIssue({
          code: 'custom',
          path: ['max_distance_km'],
          message: 'Requerido para activar'
        });
      }
    }

    value.free_shipping_bands.forEach((band, index) => {
      if (index > 0 && band.max_km <= value.free_shipping_bands[index - 1].max_km) {
        ctx.addIssue({
          code: 'custom',
          path: ['free_shipping_bands', index, 'max_km'],
          message: 'Los tramos deben tener km estrictamente crecientes'
        });
      }
      if (value.max_distance_km !== null && band.max_km > value.max_distance_km) {
        ctx.addIssue({
          code: 'custom',
          path: ['free_shipping_bands', index, 'max_km'],
          message: 'El tramo no puede superar la distancia máxima'
        });
      }
    });

    const { estimated_days_min: min, estimated_days_max: max } = value;
    if (min !== null && max !== null && min > max) {
      ctx.addIssue({
        code: 'custom',
        path: ['estimated_days_min'],
        message: 'El mínimo no puede superar al máximo'
      });
    }
  });

export type UpdateChannelSettingsBody = z.infer<typeof updateChannelSettingsSchema>;

// ============= ZONAS (canal bot) =============

const money = z.number().min(0).max(100_000_000);

export const zoneParamsSchema = z.object({ id: z.string().uuid() });

export const zoneBodySchema = z.object({
  name: z.string().trim().min(1).max(100),
  free_shipping_from: money,
  /** null = sin dato: por debajo de la compra mínima no se cotiza. */
  price: money.positive().nullable(),
  is_active: z.boolean().default(true),
  sort_order: z.number().int().min(0).max(10_000).optional(),
  localities: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(100),
        province: z.enum(ARGENTINA_PROVINCES)
      })
    )
    .min(1, 'Cargá al menos una localidad')
    .max(200)
});

export type ZoneBody = z.infer<typeof zoneBodySchema>;

export const matchZoneSchema = z.object({
  city: z.string().trim().min(1).max(100),
  province: z.enum(ARGENTINA_PROVINCES),
  subtotal: z.number().min(0).default(0)
});
