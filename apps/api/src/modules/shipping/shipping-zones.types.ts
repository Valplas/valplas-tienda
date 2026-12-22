// Tipos y error del repositorio de zonas. Módulo aparte para que el fake de tests (que reemplaza
// shipping-zones.repository.js) pueda importarlos sin importarse a sí mismo.

import type { ZoneLocality } from './zone-matching.js';

export interface ZoneWriteInput {
  name: string;
  free_shipping_from: number;
  price: number | null;
  is_active: boolean;
  sort_order: number;
  /** Ya normalizadas (normalizeLocality) y sin repetidos. */
  localities: ZoneLocality[];
}

export interface LocalityConflict {
  name: string;
  province: string;
  zone_name: string;
}

/** Violación de unicidad: nombre de zona o localidad en otra zona (carrera entre dos admins). */
export class ZoneUniqueViolation extends Error {
  constructor(readonly field: 'name' | 'locality') {
    super(`Unique violation on ${field}`);
    this.name = 'ZoneUniqueViolation';
  }
}
