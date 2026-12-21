// Teléfonos para los transportistas argentinos: piden el número nacional, no E.164.

import { parsePhoneNumberFromString } from 'libphonenumber-js';

/** Número nacional argentino (solo dígitos, sin el 9 de móvil) o null si no es un número AR válido. */
export function toArgentineNationalPhone(e164: string | null): string | null {
  if (!e164) return null;
  const parsed = parsePhoneNumberFromString(e164);
  if (!parsed || parsed.country !== 'AR') return null;
  let national = String(parsed.nationalNumber).replace(/\D/g, '');
  if (national.length === 11 && national.startsWith('9')) national = national.slice(1);
  return national.length > 0 && national.length <= 15 ? national : null;
}
