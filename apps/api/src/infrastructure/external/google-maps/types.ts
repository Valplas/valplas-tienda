export interface GeocodeAddressParts {
  street: string;
  street_number: string;
  city: string;
  province: string;
  postcode: string;
}

export type GeocodeResult = { status: 'located'; placeId: string } | { status: 'not_found' };
