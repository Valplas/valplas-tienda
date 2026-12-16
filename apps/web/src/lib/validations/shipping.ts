import { z } from 'zod';

export const carrierSchema = z.object({
  name: z.string().min(3, 'Mínimo 3 caracteres'),
  code: z
    .string()
    .min(2, 'Mínimo 2 caracteres')
    .regex(/^[a-z0-9_-]+$/, 'Solo minúsculas, números, guiones y guiones bajos'),
  logoUrl: z.union([z.string().url('URL inválida'), z.literal('')]).optional(),
  isActive: z.boolean(),
  isExternal: z.boolean()
});

export type CarrierFormData = z.infer<typeof carrierSchema>;

// ─── Envío por km (por canal) ────────────────────────────────────────────────
// Los números se editan como string y se convierten al enviar (ver toInput en channel-shipping-form).
// Mismas reglas que apps/api/src/modules/shipping/shipping-settings.validators.ts.

export const MAX_PRICE_PER_KM = 10_000_000;
export const MAX_DISTANCE_KM = 2000;
export const MAX_BANDS = 20;
export const MAX_DAYS = 60;

/** '' → null; acepta coma o punto decimal. NaN si no es un número. */
export function parseNumberInput(value: string): number | null {
  const v = value.trim().replace(',', '.');
  if (v === '') return null;
  return Number(v);
}

const bandSchema = z.object({
  maxKm: z.string(),
  minAmount: z.string()
});

export const channelShippingSchema = z
  .object({
    isActive: z.boolean(),
    carrierId: z.string(),
    pricePerKm: z.string(),
    maxDistanceKm: z.string(),
    estimatedDaysMin: z.string(),
    estimatedDaysMax: z.string(),
    bands: z.array(bandSchema).max(MAX_BANDS, `Máximo ${MAX_BANDS} tramos`)
  })
  .superRefine((value, ctx) => {
    const issue = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: 'custom', path, message });

    const price = parseNumberInput(value.pricePerKm);
    const maxKm = parseNumberInput(value.maxDistanceKm);
    const daysMin = parseNumberInput(value.estimatedDaysMin);
    const daysMax = parseNumberInput(value.estimatedDaysMax);

    if (value.isActive) {
      if (!value.carrierId) issue(['carrierId'], 'Requerido para activar');
      if (price === null) issue(['pricePerKm'], 'Requerido para activar');
      if (maxKm === null) issue(['maxDistanceKm'], 'Requerido para activar');
    }

    if (price !== null && (Number.isNaN(price) || price <= 0 || price > MAX_PRICE_PER_KM)) {
      issue(['pricePerKm'], `Ingresá un monto mayor a 0 y hasta ${MAX_PRICE_PER_KM}`);
    }

    if (maxKm !== null) {
      if (Number.isNaN(maxKm) || maxKm <= 0 || maxKm > MAX_DISTANCE_KM) {
        issue(['maxDistanceKm'], `Ingresá una distancia mayor a 0 y hasta ${MAX_DISTANCE_KM} km`);
      } else if (Math.round(maxKm * 10) / 10 !== maxKm) {
        issue(['maxDistanceKm'], 'Máximo un decimal');
      }
    }

    const dayError = (n: number | null) =>
      n !== null && (Number.isNaN(n) || !Number.isInteger(n) || n < 1 || n > MAX_DAYS);
    if (dayError(daysMin)) issue(['estimatedDaysMin'], `Entero entre 1 y ${MAX_DAYS}`);
    if (dayError(daysMax)) issue(['estimatedDaysMax'], `Entero entre 1 y ${MAX_DAYS}`);
    if (
      daysMin !== null &&
      daysMax !== null &&
      !dayError(daysMin) &&
      !dayError(daysMax) &&
      daysMin > daysMax
    ) {
      issue(['estimatedDaysMin'], 'El mínimo no puede superar al máximo');
    }

    let previousKm: number | null = null;
    value.bands.forEach((band, index) => {
      const km = parseNumberInput(band.maxKm);
      const amount = parseNumberInput(band.minAmount);

      if (km === null || Number.isNaN(km) || km <= 0) {
        issue(['bands', index, 'maxKm'], 'Ingresá los km (mayor a 0)');
      } else {
        if (previousKm !== null && km <= previousKm) {
          issue(['bands', index, 'maxKm'], 'Los tramos deben tener km estrictamente crecientes');
        }
        if (maxKm !== null && !Number.isNaN(maxKm) && km > maxKm) {
          issue(['bands', index, 'maxKm'], 'El tramo no puede superar la distancia máxima');
        }
        previousKm = km;
      }

      if (amount === null || Number.isNaN(amount) || amount <= 0) {
        issue(['bands', index, 'minAmount'], 'Ingresá un monto mayor a 0');
      }
    });
  });

export type ChannelShippingFormData = z.infer<typeof channelShippingSchema>;
