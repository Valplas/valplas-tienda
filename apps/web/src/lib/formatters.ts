import type { GeocodeStatus } from '@/types';

/**
 * Formatea un numero como precio en pesos argentinos
 * @param amount - Monto a formatear
 * @returns String formateado como $1.234,56
 */
export function formatPrice(amount: number | null | undefined): string {
  // Manejar valores inválidos
  if (amount == null || isNaN(amount)) {
    return '$0,00';
  }

  return new Intl.NumberFormat('es-AR', {
    style: 'currency',
    currency: 'ARS',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  }).format(amount);
}

/**
 * Formatea una fecha en formato argentino
 * @param date - Fecha a formatear
 * @param options - Opciones de formato
 * @returns String formateado como DD/MM/YYYY
 */
export function formatDate(
  date: string | Date,
  options: Intl.DateTimeFormatOptions = {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric'
  }
): string {
  return new Intl.DateTimeFormat('es-AR', options).format(new Date(date));
}

/**
 * Formatea una fecha con hora
 * @param date - Fecha a formatear
 * @returns String formateado como DD/MM/YYYY HH:mm
 */
export function formatDateTime(date: string | Date): string {
  return new Intl.DateTimeFormat('es-AR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).format(new Date(date));
}

/**
 * Formatea un numero de telefono argentino
 * @param phone - Telefono en formato E.164 (+5491122334455)
 * @returns String formateado como (11) 2233-4455
 */
export function formatPhone(phone: string): string {
  // Remover +54
  const cleaned = phone.replace(/^\+54/, '');

  // Formato: (AA) NNNN-NNNN
  const areaCode = cleaned.slice(0, cleaned.length === 10 ? 2 : cleaned.length === 11 ? 3 : 2);
  const first = cleaned.slice(areaCode.length, areaCode.length + 4);
  const second = cleaned.slice(areaCode.length + 4);

  return `(${areaCode}) ${first}-${second}`;
}

/**
 * Teléfono argentino en E.164 para mostrar: "+54 11 4123-4567" (fijo) o "+54 9 11 4123-4567"
 * (móvil). Si no se reconoce el formato devuelve el texto original.
 */
export function formatPhoneInternational(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  const match = digits.match(/^54(9?)(\d{2})(\d{4})(\d{4})$/);
  if (!match) return phone.trim();
  const [, mobile, area, first, second] = match;
  return `+54 ${mobile ? '9 ' : ''}${area} ${first}-${second}`;
}

/**
 * Parses an Argentine price string typed by an admin user into pesos ARS (float, 2 decimals).
 * Rules:
 *   "100"    → 100.00  (plain integer = pesos)
 *   "12,50"  → 12.50   (comma = decimal separator)
 *   "12.50"  → 12.50   (dot NOT followed by exactly 3 digits = decimal)
 *   "10.000" → 10000   (dot followed by exactly 3 digits = thousands separator)
 */
export function parsePriceInput(value: string): number {
  const str = value.trim().replace(/\s/g, '');
  if (!str) return 0;

  // Dot followed by exactly 3 digits = thousands separator → remove it
  // Otherwise dot = decimal separator → keep it
  const normalized = str
    .replace(/\.(\d{3})(?!\d)/g, '$1') // remove thousands dots
    .replace(',', '.'); // comma → decimal dot

  const pesos = parseFloat(normalized);
  if (isNaN(pesos)) return 0;
  return Math.round(pesos * 100) / 100;
}

/** Km con formato es-AR y hasta 1 decimal: 300 → "300", 18.1 → "18,1". */
export function formatKm(km: number): string {
  return new Intl.NumberFormat('es-AR', { maximumFractionDigits: 1 }).format(km);
}

/** Monto en ARS sin decimales cuando es entero: 2000 → "$2.000", 2000.5 → "$2.000,50". */
export function formatPriceCompact(amount: number): string {
  const whole = Number.isInteger(amount);
  return new Intl.NumberFormat('es-AR', {
    style: 'currency',
    currency: 'ARS',
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: whole ? 0 : 2
  }).format(amount);
}

/**
 * Regla de envío cobrada (omite lo que el pedido no tenga):
 * por km "18,1 km × $2.000/km · gratis desde $55.000";
 * por zona "Zona Oeste 1 (Moreno) · gratis desde $40.000".
 */
export function formatShippingBreakdown(order: {
  shippingDistanceKm?: number | null;
  shippingPricePerKm?: number | null;
  shippingFreeFrom?: number | null;
  shippingZoneName?: string | null;
  shippingZoneLocality?: string | null;
}): string {
  if (order.shippingZoneName) {
    let text = `Zona ${order.shippingZoneName}`;
    if (order.shippingZoneLocality) text += ` (${order.shippingZoneLocality})`;
    if (order.shippingFreeFrom != null) {
      text += ` · gratis desde ${formatPriceCompact(order.shippingFreeFrom)}`;
    }
    return text;
  }
  if (order.shippingDistanceKm == null) return '';
  let text = `${formatKm(order.shippingDistanceKm)} km`;
  if (order.shippingPricePerKm != null) {
    text += ` × ${formatPriceCompact(order.shippingPricePerKm)}/km`;
  }
  if (order.shippingFreeFrom != null) {
    text += ` · gratis desde ${formatPriceCompact(order.shippingFreeFrom)}`;
  }
  return text;
}

/**
 * Link de WhatsApp (wa.me) para un teléfono argentino guardado por el negocio.
 * Conservador: deja solo dígitos, exige 10 a 13 y antepone 54 si falta.
 * Devuelve null si el teléfono no sirve para armar el link.
 */
export function buildWhatsappLink(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 13) return null;
  const withCountry = digits.startsWith('54') ? digits : `54${digits}`;
  return `https://wa.me/${withCountry}`;
}

/** Texto de plazo de entrega: "llega en 1-3 días", "llega en 2 días", null si no hay datos. */
export function formatEstimatedDays(min: number | null, max: number | null): string | null {
  if (min == null && max == null) return null;
  if (min != null && max != null && min !== max) return `llega en ${min}-${max} días`;
  const days = (min ?? max) as number;
  return `llega en ${days} ${days === 1 ? 'día' : 'días'}`;
}

/** URL de Google Maps para abrir un punto exacto */
export function googleMapsPointUrl(latitude: number, longitude: number): string {
  return `https://www.google.com/maps?q=${latitude},${longitude}`;
}

/**
 * Aviso por ubicación de una dirección (solo con datos guardados, sin llamar a Google).
 * Devuelve null si no hay nada que avisar.
 */
export function getAddressLocationWarning(address: {
  geocodeStatus?: GeocodeStatus;
  isDeliverable?: boolean;
  distanceKm?: number | null;
}): string | null {
  if (address.geocodeStatus === 'not_found') return 'No pudimos ubicar esta dirección';
  if (address.isDeliverable === false && address.distanceKm != null) {
    return `Está a ${formatKm(address.distanceKm)} km, fuera de nuestra zona de reparto`;
  }
  return null;
}
