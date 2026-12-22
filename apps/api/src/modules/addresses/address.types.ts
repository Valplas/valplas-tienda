// apps/api/src/modules/addresses/address.types.ts

export type GeocodeStatus = 'pending' | 'located' | 'not_found' | 'pinned';

export interface UserAddress {
  id: string;
  user_id: string;
  alias: string;
  street: string;
  street_number: string;
  floor: string | null;
  apartment: string | null;
  city: string;
  province: string;
  postcode: string;
  latitude: number | null;
  longitude: number | null;
  place_id: string | null;
  geocode_status: GeocodeStatus;
  geocoded_at: Date | null;
  route_distance_m: number | null;
  route_origin_place_id: string | null;
  route_computed_at: Date | null;
  /** Lo que devolvió Google (respaldo para reconocer la zona de envío del bot). */
  geo_locality: string | null;
  geo_partido: string | null;
  geo_province: string | null;
  /** Ya se le preguntó a Google (aunque no haya devuelto localidad). */
  geo_components_at: Date | null;
  notes: string | null;
  is_default: boolean;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
}

/** Dirección con entregabilidad y distancia calculadas desde datos guardados (sin llamar a Google). */
export type UserAddressWithDelivery = UserAddress & {
  is_deliverable: boolean;
  distance_km: number | null;
  /** Zona de envío reconocida (solo con cobro por zona; null si no hay o se cobra por km). */
  zone_name: string | null;
};

export interface CreateAddressInput {
  alias: string;
  street: string;
  street_number: string;
  floor?: string;
  apartment?: string;
  city: string;
  province: string;
  postcode: string;
  notes?: string;
  is_default?: boolean;
}

export interface UpdateAddressInput {
  alias?: string;
  street?: string;
  street_number?: string;
  floor?: string;
  apartment?: string;
  city?: string;
  province?: string;
  postcode?: string;
  notes?: string;
  is_default?: boolean;
  is_active?: boolean;
}

export interface AddressFilters {
  user_id?: string;
  is_default?: boolean;
  is_active?: boolean;
  province?: string;
  city?: string;
  page?: number;
  limit?: number;
}
