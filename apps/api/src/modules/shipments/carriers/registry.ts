// Transportistas integrados por API. Sumar uno = agregar su adapter a ADAPTERS (y su fila en
// shipping_carriers por migración). Un carrier sin adapter (ej. flete_valplas) puede figurar en
// shipments.carrier_code, pero no tiene alta/tracking automáticos.

import { AppError } from '../../../shared/middleware/error.middleware.js';
import { andreaniAdapter } from './andreani/adapter.js';
import type { CarrierAdapter } from './types.js';

const ADAPTERS: CarrierAdapter[] = [andreaniAdapter];

export function listCarrierAdapters(): readonly CarrierAdapter[] {
  return ADAPTERS;
}

export function findCarrierAdapter(code: string): CarrierAdapter | null {
  return ADAPTERS.find((a) => a.code === code) ?? null;
}

export function getCarrierAdapter(code: string): CarrierAdapter {
  const adapter = findCarrierAdapter(code);
  if (!adapter) {
    throw new AppError(
      'CARRIER_NOT_INTEGRATED',
      `El transportista "${code}" no tiene integración de envíos`,
      404
    );
  }
  return adapter;
}

/** Problemas de configuración de todos los adapters (al arrancar el servidor). */
export function validateAllCarrierConfigs(isProduction: boolean): {
  errors: string[];
  warnings: string[];
} {
  const errors: string[] = [];
  const warnings: string[] = [];
  for (const adapter of ADAPTERS) {
    const r = adapter.validateConfig(isProduction);
    errors.push(...r.errors.map((m) => `[${adapter.code}] ${m}`));
    warnings.push(...r.warnings.map((m) => `[${adapter.code}] ${m}`));
  }
  return { errors, warnings };
}

/** Solo tests: registra un adapter extra y devuelve la función que lo quita. */
export function registerCarrierAdapterForTests(adapter: CarrierAdapter): () => void {
  ADAPTERS.push(adapter);
  return () => {
    const i = ADAPTERS.indexOf(adapter);
    if (i >= 0) ADAPTERS.splice(i, 1);
  };
}
