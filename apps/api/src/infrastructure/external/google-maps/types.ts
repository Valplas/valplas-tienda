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

export type GeocodeResult = { status: 'located'; placeId: string } | { status: 'not_found' };
