import { describe, expect, it } from 'vitest';
import {
  matchZone,
  normalizeLocality,
  priceZone,
  toAddressProvince,
  type PriceZone
} from '../../modules/shipping/zone-matching.js';

function zone(
  name: string,
  localities: Array<[string, string]>,
  patch: Partial<PriceZone> = {}
): PriceZone {
  return {
    id: `id-${name}`,
    name,
    free_shipping_from: 40000,
    price: 5000,
    is_active: true,
    sort_order: 0,
    localities: localities.map(([locality, province]) => ({
      name: locality,
      normalized_name: normalizeLocality(locality),
      province
    })),
    ...patch
  };
}

const ZONES: PriceZone[] = [
  zone('Oeste 1', [
    ['General Rodríguez', 'Buenos Aires'],
    ['Moreno', 'Buenos Aires']
  ]),
  zone('Oeste 2', [
    ['Morón', 'Buenos Aires'],
    ['Castelar', 'Buenos Aires']
  ]),
  zone('Oeste 3', [['Palomar', 'Buenos Aires']]),
  zone('Capital Federal', [
    ['Capital Federal', 'CABA'],
    ['CABA', 'CABA']
  ]),
  zone('Inactiva', [['Pilar', 'Buenos Aires']], { is_active: false })
];

describe('normalizeLocality', () => {
  it('ignora tildes, mayúsculas, puntuación y espacios', () => {
    expect(normalizeLocality('  MORÓN ')).toBe('moron');
    expect(normalizeLocality('Villa   Luzuriaga')).toBe('villa luzuriaga');
    expect(normalizeLocality('Ituzaingó.')).toBe('ituzaingo');
  });

  it('expande abreviaturas y saca el artículo inicial', () => {
    expect(normalizeLocality('Gral. Rodríguez')).toBe(normalizeLocality('General Rodríguez'));
    expect(normalizeLocality('El Palomar')).toBe('palomar');
    expect(normalizeLocality('Pte. Derqui')).toBe('presidente derqui');
    expect(normalizeLocality('Sta. Teresita')).toBe('santa teresita');
  });

  it('no deja vacío un nombre que es solo un artículo', () => {
    expect(normalizeLocality('La')).toBe('la');
  });
});

describe('toAddressProvince', () => {
  it('mapea lo que devuelve Google a los valores de la dirección', () => {
    expect(toAddressProvince('Ciudad Autónoma de Buenos Aires')).toBe('CABA');
    expect(toAddressProvince('Provincia de Buenos Aires')).toBe('Buenos Aires');
    expect(toAddressProvince('Buenos Aires')).toBe('Buenos Aires');
    expect(toAddressProvince('Córdoba')).toBe('Córdoba');
    expect(toAddressProvince('Atlántida')).toBeNull();
    expect(toAddressProvince(null)).toBeNull();
  });
});

describe('matchZone', () => {
  it('reconoce la localidad por el texto, sin tildes ni mayúsculas', () => {
    const m = matchZone({ city: 'moreno', province: 'Buenos Aires' }, ZONES);
    expect(m?.zone.name).toBe('Oeste 1');
    expect(m?.locality.name).toBe('Moreno');
    expect(m?.source).toBe('city');
  });

  it('acepta abreviaturas y artículos', () => {
    expect(matchZone({ city: 'Gral. Rodriguez', province: 'Buenos Aires' }, ZONES)?.zone.name).toBe(
      'Oeste 1'
    );
    expect(matchZone({ city: 'El Palomar', province: 'Buenos Aires' }, ZONES)?.zone.name).toBe(
      'Oeste 3'
    );
  });

  it('cualquier dirección de CABA cae en la zona con la localidad de CABA', () => {
    const m = matchZone({ city: 'Palermo', province: 'CABA' }, ZONES);
    expect(m?.zone.name).toBe('Capital Federal');
    expect(m?.source).toBe('province');
  });

  it('la misma localidad en otra provincia no matchea', () => {
    expect(matchZone({ city: 'Moreno', province: 'Santiago del Estero' }, ZONES)).toBeNull();
  });

  it('ignora las zonas inactivas', () => {
    expect(matchZone({ city: 'Pilar', province: 'Buenos Aires' }, ZONES)).toBeNull();
  });

  it('usa la localidad de Google si el texto no matchea', () => {
    const m = matchZone(
      {
        city: 'Moreon',
        province: 'Buenos Aires',
        geo_locality: 'Moreno',
        geo_partido: 'Moreno Partido',
        geo_province: 'Buenos Aires'
      },
      ZONES
    );
    expect(m?.zone.name).toBe('Oeste 1');
    expect(m?.source).toBe('geo_locality');
  });

  it('usa el partido de Google como último recurso ("Partido de X" / "X Partido")', () => {
    const m = matchZone(
      {
        city: 'Paso del Rey',
        province: 'Buenos Aires',
        geo_locality: 'Paso del Rey',
        geo_partido: 'Partido de Moreno',
        geo_province: 'Buenos Aires'
      },
      ZONES
    );
    expect(m?.zone.name).toBe('Oeste 1');
    expect(m?.source).toBe('geo_partido');
    expect(
      matchZone({ city: 'Haedo', province: 'Buenos Aires', geo_partido: 'Morón Partido' }, ZONES)
        ?.zone.name
    ).toBe('Oeste 2');
  });

  it('el texto gana sobre Google', () => {
    const m = matchZone(
      {
        city: 'El Palomar',
        province: 'Buenos Aires',
        geo_locality: 'Morón',
        geo_partido: 'Morón',
        geo_province: 'Buenos Aires'
      },
      ZONES
    );
    expect(m?.zone.name).toBe('Oeste 3');
  });

  it('Google en CABA cae en la zona de CABA aunque la dirección diga otra provincia', () => {
    const m = matchZone(
      {
        city: 'Villa Crespo',
        province: 'Buenos Aires',
        geo_locality: 'Buenos Aires',
        geo_province: 'Ciudad Autónoma de Buenos Aires'
      },
      ZONES
    );
    expect(m?.zone.name).toBe('Capital Federal');
    expect(m?.source).toBe('geo_locality');
  });

  it('un partido que no está cargado no matchea (La Matanza)', () => {
    expect(
      matchZone(
        {
          city: 'Gregorio de Laferrere',
          province: 'Buenos Aires',
          geo_locality: 'Gregorio de Laferrere',
          geo_partido: 'La Matanza Partido',
          geo_province: 'Buenos Aires'
        },
        ZONES
      )
    ).toBeNull();
  });
});

describe('priceZone', () => {
  const moreno = zone('Oeste 1', [['Moreno', 'Buenos Aires']], {
    free_shipping_from: 40000,
    price: 5000
  });

  it.each([
    [30000, 5000],
    [40000, 0],
    [39999, 5000]
  ])('subtotal %d → envío %d', (subtotal, price) => {
    expect(priceZone(moreno, subtotal)).toEqual({
      ok: true,
      price,
      free_shipping_from: 40000
    });
  });

  it('sin costo cargado y por debajo del mínimo → SHIPPING_NOT_CONFIGURED', () => {
    const noPrice = { ...moreno, price: null };
    expect(priceZone(noPrice, 1000)).toEqual({ ok: false, code: 'SHIPPING_NOT_CONFIGURED' });
    expect(priceZone(noPrice, 40000)).toEqual({ ok: true, price: 0, free_shipping_from: 40000 });
  });
});
