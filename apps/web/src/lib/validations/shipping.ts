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

/**
 * Montos en pesos, formato es-AR estricto: el punto separa miles y la coma los decimales.
 * '' → null; formato inválido → NaN (nunca un número equivocado).
 *   "55.000" → 55000    "2.000,50" → 2000.5    "55000" → 55000    "12,5" → 12.5
 *   "55.00.0" → NaN     "1.5" → NaN            "abc" → NaN
 */
export function parseMoneyInput(value: string): number | null {
  const v = value.trim();
  if (v === '') return null;
  if (!/^(\d{1,3}(\.\d{3})+|\d+)(,\d+)?$/.test(v)) return Number.NaN;
  return Number(v.replace(/\./g, '').replace(',', '.'));
}

/**
 * Kilómetros: la coma o el punto son decimales; un número como "2.000" (grupos de 3 dígitos
 * tras el punto) es miles. '' → null; formato inválido → NaN.
 *   "18,5" → 18.5    "18.5" → 18.5    "2.000" → 2000    "300" → 300    "1.5.2" → NaN
 */
export function parseKmInput(value: string): number | null {
  const v = value.trim();
  if (v === '') return null;
  if (/^\d{1,3}(\.\d{3})+$/.test(v)) return Number(v.replace(/\./g, ''));
  if (!/^\d+([.,]\d+)?$/.test(v)) return Number.NaN;
  return Number(v.replace(',', '.'));
}

/** Enteros (días). '' → null; cualquier otra cosa que no sea dígitos → NaN. */
export function parseIntInput(value: string): number | null {
  const v = value.trim();
  if (v === '') return null;
  return /^\d+$/.test(v) ? Number(v) : Number.NaN;
}

/** Número → texto de input que los parsers de arriba aceptan: 18.5 → "18,5", 55000 → "55000". */
export function formatNumberInput(n: number | null | undefined): string {
  return n == null ? '' : String(n).replace('.', ',');
}

const bandSchema = z.object({
  maxKm: z.string(),
  minAmount: z.string()
});

export const channelShippingSchema = z
  .object({
    isActive: z.boolean(),
    /** 'per_zone' solo en el bot: no usa precio por km, distancia máxima ni tramos */
    pricingMode: z.enum(['per_km', 'per_zone']),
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

    const price = parseMoneyInput(value.pricePerKm);
    const maxKm = parseKmInput(value.maxDistanceKm);
    const daysMin = parseIntInput(value.estimatedDaysMin);
    const daysMax = parseIntInput(value.estimatedDaysMax);

    if (value.isActive) {
      if (!value.carrierId) issue(['carrierId'], 'Requerido para activar');
      if (value.pricingMode === 'per_km') {
        if (price === null) issue(['pricePerKm'], 'Requerido para activar');
        if (maxKm === null) issue(['maxDistanceKm'], 'Requerido para activar');
      }
    }

    if (price !== null && (Number.isNaN(price) || price <= 0 || price > MAX_PRICE_PER_KM)) {
      issue(['pricePerKm'], 'Monto inválido (ej: 2.000 o 2.000,50), mayor a 0');
    }

    if (maxKm !== null) {
      if (Number.isNaN(maxKm) || maxKm <= 0 || maxKm > MAX_DISTANCE_KM) {
        issue(['maxDistanceKm'], `Distancia inválida: mayor a 0 y hasta ${MAX_DISTANCE_KM} km`);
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
      const km = parseKmInput(band.maxKm);
      const amount = parseMoneyInput(band.minAmount);

      if (km === null || Number.isNaN(km) || km <= 0) {
        issue(['bands', index, 'maxKm'], 'Ingresá los km (mayor a 0, ej: 18,5)');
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
        issue(['bands', index, 'minAmount'], 'Monto inválido (ej: 55.000), mayor a 0');
      }
    });
  });

export type ChannelShippingFormData = z.infer<typeof channelShippingSchema>;

// ─── Zonas de envío (canal bot) ──────────────────────────────────────────────
// Mismas reglas que zoneBodySchema en apps/api/src/modules/shipping/shipping-settings.validators.ts.

export const MAX_ZONE_LOCALITIES = 200;

export const zoneFormSchema = z
  .object({
    name: z.string().trim().min(1, 'Requerido').max(100, 'Máximo 100 caracteres'),
    freeShippingFrom: z.string(),
    price: z.string(),
    isActive: z.boolean(),
    localities: z
      .array(z.object({ name: z.string(), province: z.string() }))
      .min(1, 'Agregá al menos una localidad')
      .max(MAX_ZONE_LOCALITIES, `Máximo ${MAX_ZONE_LOCALITIES} localidades`)
  })
  .superRefine((value, ctx) => {
    const minimum = parseMoneyInput(value.freeShippingFrom);
    if (minimum === null || Number.isNaN(minimum) || minimum < 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['freeShippingFrom'],
        message: 'Monto inválido (ej: 40.000); 0 = siempre gratis'
      });
    }
    const price = parseMoneyInput(value.price);
    if (price !== null && (Number.isNaN(price) || price <= 0)) {
      ctx.addIssue({
        code: 'custom',
        path: ['price'],
        message: 'Monto inválido (ej: 5.000), mayor a 0. Vacío = sin dato'
      });
    }
  });

export type ZoneFormData = z.infer<typeof zoneFormSchema>;
