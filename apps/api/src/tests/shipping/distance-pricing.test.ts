import { describe, expect, it } from 'vitest';
import {
  chargedKm,
  formatKm,
  priceByDistance,
  type DistancePricingSettings
} from '../../modules/shipping/distance-pricing.js';

const settings: DistancePricingSettings = {
  price_per_km: 2000,
  max_distance_km: 300,
  free_shipping_bands: [
    { max_km: 10, min_amount: 40000 },
    { max_km: 20, min_amount: 55000 },
    { max_km: 30, min_amount: 80000 }
  ]
};

describe('priceByDistance', () => {
  it.each([
    [18040, 14400, { ok: true, distance_km: 18.1, free_shipping_from: 55000, price: 36200 }],
    [18040, 60000, { ok: true, distance_km: 18.1, free_shipping_from: 55000, price: 0 }],
    [10000, 40000, { ok: true, distance_km: 10, free_shipping_from: 40000, price: 0 }],
    [10001, 40000, { ok: true, distance_km: 10.1, free_shipping_from: 55000, price: 20200 }],
    [45000, 500000, { ok: true, distance_km: 45, free_shipping_from: null, price: 90000 }],
    [300050, 1000, { ok: false, code: 'OUT_OF_RANGE', distance_km: 300.1 }],
    [300000, 1000, { ok: true, distance_km: 300, free_shipping_from: null, price: 600000 }]
  ])('meters=%i subtotal=%i', (meters, subtotal, expected) => {
    expect(priceByDistance(settings, meters, subtotal)).toEqual(expected);
  });

  it('charges always when there are no bands', () => {
    const result = priceByDistance({ ...settings, free_shipping_bands: [] }, 5000, 1000000);
    expect(result).toMatchObject({ ok: true, price: 10000 });
  });

  it('picks the first matching band even if bands arrive unsorted', () => {
    const result = priceByDistance(
      {
        ...settings,
        free_shipping_bands: [
          { max_km: 30, min_amount: 80000 },
          { max_km: 10, min_amount: 40000 }
        ]
      },
      5000,
      0
    );
    expect(result).toMatchObject({ ok: true, free_shipping_from: 40000 });
  });
});

describe('chargedKm / formatKm', () => {
  it('rounds up to tenths of km', () => {
    expect(chargedKm(18040)).toBe(18.1);
  });
  it('formats km with comma', () => {
    expect(formatKm(18.1)).toBe('18,1');
    expect(formatKm(300)).toBe('300');
  });
});
