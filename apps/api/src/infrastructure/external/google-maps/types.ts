export interface GeocodeAddressParts {
  street: string;
  street_number: string;
  city: string;
  province: string;
  postcode: string;
}

export interface GeoPoint {
  latitude: number;
  longitude: number;
}

/** Partes de la dirección según Google (respaldo para reconocer la zona de envío). */
export interface GeoComponents {
  /** `locality` (o `sublocality` si no hay). */
  locality: string | null;
  /** `administrative_area_level_2` (partido), ej. "Moreno Partido". */
  partido: string | null;
  /** `administrative_area_level_1`, ej. "Provincia de Buenos Aires". */
  province: string | null;
}

export type GeocodeResult =
  | { status: 'located'; placeId: string; components: GeoComponents }
  | { status: 'not_found' };
