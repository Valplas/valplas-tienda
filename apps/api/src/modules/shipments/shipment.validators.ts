// apps/api/src/modules/shipments/shipment.validators.ts

import { z } from 'zod';

const positive = z.number().positive();

/** Código de shipping_carriers (el registry valida que tenga integración). */
const carrierCode = z
  .string()
  .trim()
  .regex(/^[a-z0-9_-]{1,50}$/, 'Transportista inválido');

/** Campos propios del transportista (preview.fields editables), ej. { localidad: '...' }. */
const carrierFields = z
  .record(z.string().regex(/^[a-z_]{1,40}$/), z.string().max(200))
  .refine((r) => Object.keys(r).length <= 20, 'Demasiados campos');

export const shipmentPackageSchema = z.object({
  kilos: positive,
  volume_cm3: positive,
  largo_cm: positive.optional(),
  ancho_cm: positive.optional(),
  alto_cm: positive.optional()
});

export const createShipmentSchema = z.object({
  carrier: carrierCode,
  service_type: z.enum(['home_delivery', 'branch_pickup']),
  branch_id: z.string().min(1).max(50).optional(),
  packages: z.array(shipmentPackageSchema).min(1).max(300).optional(),
  carrier_fields: carrierFields.optional()
});

// Va en el body (POST /branches/search): el código postal no viaja en la URL ni en los logs de acceso.
export const branchesSearchSchema = z.object({
  carrier: carrierCode,
  postcode: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9]{4,8}$/, 'Código postal inválido'),
  limit: z.coerce.number().int().min(1).max(50).optional()
});

export const previewQuerySchema = z.object({
  carrier: carrierCode,
  service_type: z.enum(['home_delivery', 'branch_pickup']).optional(),
  branch_id: z.string().min(1).max(50).optional(),
  // Valores editados de los campos del transportista, como JSON (ej. {"localidad":"X"}).
  carrier_fields: z
    .string()
    .max(2000)
    .optional()
    .refine((v) => {
      if (v === undefined) return true;
      try {
        return carrierFields.safeParse(JSON.parse(v)).success;
      } catch {
        return false;
      }
    }, 'carrier_fields inválido')
});

export const integrationsQuerySchema = z.object({
  active: z.enum(['true', 'false']).optional()
});

export const integrationCodeParamSchema = z.object({ code: carrierCode });

export const integrationPatchSchema = z.object({ enabled: z.boolean() });

export const idParamSchema = z.object({ id: z.string().uuid() });
export const orderIdParamSchema = z.object({ orderId: z.string().uuid() });

export type CreateShipmentBody = z.infer<typeof createShipmentSchema>;
