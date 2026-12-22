// apps/api/src/tests/addresses/address.domain.test.ts
//
// Las direcciones se guardan aunque queden fuera de rango o sin ubicar: el
// admin tiene que poder cargar la dirección del cliente y el cliente guardar
// la suya. La entregabilidad viaja en `is_deliverable` para que el front avise.
// Los errores del dominio llegan al front con su código y status.

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../modules/addresses/address.repository.js', () => ({
  findAddresses: vi.fn(),
  findAddressById: vi.fn(),
  findDefaultAddress: vi.fn(),
  countUserAddresses: vi.fn(),
  createAddress: vi.fn(),
  updateAddress: vi.fn(),
  deleteAddress: vi.fn(),
  saveGeocodeResult: vi.fn()
}));

import * as addressDomain from '../../modules/addresses/address.domain.js';
import * as addressRepository from '../../modules/addresses/address.repository.js';
import type { CreateAddressInput, UserAddress } from '../../modules/addresses/address.types.js';

const USER_ID = 'user-1';
const INPUT = {
  street: 'Av. Siempreviva',
  street_number: '742',
  city: 'CABA',
  province: 'CABA',
  postcode: '1414'
} as CreateAddressInput;

const ADDRESS = {
  id: 'addr-1',
  user_id: USER_ID,
  postcode: '1414',
  geocode_status: 'located',
  route_distance_m: null,
  route_origin_place_id: null,
  route_computed_at: null
} as UserAddress;
const NOT_FOUND = { ...ADDRESS, geocode_status: 'not_found' } as UserAddress;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(addressRepository.countUserAddresses).mockResolvedValue(0);
  vi.mocked(addressRepository.createAddress).mockResolvedValue(ADDRESS);
  vi.mocked(addressRepository.saveGeocodeResult).mockResolvedValue(ADDRESS);
});

describe('createAddress', () => {
  it('crea y geocodifica la dirección; is_deliverable = true si quedó ubicada', async () => {
    await expect(addressDomain.createAddress(USER_ID, INPUT)).resolves.toEqual({
      ...ADDRESS,
      is_deliverable: true,
      distance_km: null,
      zone_name: null
    });
    expect(addressRepository.createAddress).toHaveBeenCalledWith(
      USER_ID,
      expect.objectContaining({ is_default: true })
    );
    expect(addressRepository.saveGeocodeResult).toHaveBeenCalledTimes(1);
  });

  it('si Google no ubica la dirección la guarda igual con is_deliverable = false', async () => {
    vi.mocked(addressRepository.saveGeocodeResult).mockResolvedValue(NOT_FOUND);

    await expect(addressDomain.createAddress(USER_ID, INPUT)).resolves.toMatchObject({
      id: ADDRESS.id,
      is_deliverable: false
    });
    expect(addressRepository.createAddress).toHaveBeenCalled();
  });
});

describe('updateAddress', () => {
  it('cambia el CP, re-geocodifica y devuelve is_deliverable según el resultado', async () => {
    vi.mocked(addressRepository.findAddressById).mockResolvedValue(ADDRESS);
    vi.mocked(addressRepository.updateAddress).mockResolvedValue({ ...ADDRESS, postcode: '9999' });
    vi.mocked(addressRepository.saveGeocodeResult).mockResolvedValue({
      ...NOT_FOUND,
      postcode: '9999'
    });

    await expect(
      addressDomain.updateAddress(ADDRESS.id, USER_ID, { postcode: '9999' })
    ).resolves.toMatchObject({ postcode: '9999', is_deliverable: false });
    expect(addressRepository.updateAddress).toHaveBeenCalledWith(ADDRESS.id, USER_ID, {
      postcode: '9999'
    });
  });

  it('dirección inexistente → 404, ajena → 403', async () => {
    vi.mocked(addressRepository.findAddressById).mockResolvedValueOnce(null);
    await expect(addressDomain.updateAddress('x', USER_ID, {})).rejects.toMatchObject({
      code: 'ADDRESS_NOT_FOUND',
      statusCode: 404
    });

    vi.mocked(addressRepository.findAddressById).mockResolvedValueOnce({
      ...ADDRESS,
      user_id: 'otro'
    });
    await expect(addressDomain.updateAddress(ADDRESS.id, USER_ID, {})).rejects.toMatchObject({
      code: 'ADDRESS_FORBIDDEN',
      statusCode: 403
    });
  });
});

describe('getUserAddresses', () => {
  it('marca la entregabilidad de cada dirección del listado sin geocodificar', async () => {
    vi.mocked(addressRepository.findAddresses).mockResolvedValue({
      addresses: [ADDRESS, { ...NOT_FOUND, id: 'addr-2' }],
      total: 2
    });
    const result = await addressDomain.getUserAddresses(USER_ID, {});

    expect(result.total).toBe(2);
    expect(result.addresses.map((a) => a.is_deliverable)).toEqual([true, false]);
    expect(addressRepository.saveGeocodeResult).not.toHaveBeenCalled();
  });
});

describe('deleteAddress', () => {
  it('no deja borrar la única dirección activa → 400 LAST_ACTIVE_ADDRESS', async () => {
    vi.mocked(addressRepository.findAddressById).mockResolvedValue(ADDRESS);
    vi.mocked(addressRepository.countUserAddresses).mockResolvedValue(1);

    await expect(addressDomain.deleteAddress(ADDRESS.id, USER_ID)).rejects.toMatchObject({
      code: 'LAST_ACTIVE_ADDRESS',
      statusCode: 400
    });
  });
});
