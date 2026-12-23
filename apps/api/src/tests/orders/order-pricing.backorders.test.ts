// apps/api/src/tests/orders/order-pricing.backorders.test.ts
//
// Faltantes confirmados (bot): un producto acepta hasta `backorderAllowance` unidades sin stock.
// La línea guarda lo que realmente falta (backorder_units), nunca más que lo autorizado.

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../modules/products/product.repository.js', () => ({
  findProductsByIds: vi.fn()
}));

vi.mock('../../modules/cart/cart.repository.js', () => ({
  getTiersForCartItems: vi.fn()
}));

import { priceOrderItems, pricingProblemToError } from '../../modules/orders/order-pricing.js';
import { findProductsByIds } from '../../modules/products/product.repository.js';
import { getTiersForCartItems } from '../../modules/cart/cart.repository.js';
import type { ProductWithDetails } from '../../modules/products/product.types.js';

function mockProduct(available: number) {
  vi.mocked(findProductsByIds).mockResolvedValue([
    {
      id: 'prod-1',
      name: 'Bolsa 40x50',
      sku: 'R12',
      isActive: true,
      stock: available + 7,
      reservedStock: 7,
      costPrice: 50
    } as unknown as ProductWithDetails
  ]);
}

const units = (quantity: number) => [{ product_id: 'prod-1', quantity, price_list_id: 'pl-unit' }];
const allowance = (value: number) => new Map([['prod-1', value]]);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getTiersForCartItems).mockResolvedValue(
    new Map([
      ['prod-1:pl-unit', { minQuantity: 1, unitPrice: 100 }],
      ['prod-1:pl-10', { minQuantity: 10, unitPrice: 80 }]
    ])
  );
});

describe('priceOrderItems: tabla del pedido del bot (300 en stock)', () => {
  it('500 sin faltante → INSUFFICIENT_STOCK con available 300', async () => {
    mockProduct(300);
    const result = await priceOrderItems(units(500), { priceChannel: 'bot' });
    expect(result.problems).toEqual([
      expect.objectContaining({ code: 'INSUFFICIENT_STOCK', available: 300, requested: 500 })
    ]);
    // El subtotal se informa igual: el bot muestra el precio
    expect(result.subtotal).toBe(50000);
  });

  it('500 con faltante 200 → se acepta y la línea guarda 200 a reponer', async () => {
    mockProduct(300);
    const result = await priceOrderItems(units(500), {
      priceChannel: 'bot',
      backorderAllowance: allowance(200)
    });
    expect(result.problems).toEqual([]);
    expect(result.lines[0]).toMatchObject({ real_quantity: 500, backorder_units: 200 });
  });

  it('500 con faltante 150 → INSUFFICIENT_STOCK con available 300', async () => {
    mockProduct(300);
    const result = await priceOrderItems(units(500), {
      priceChannel: 'bot',
      backorderAllowance: allowance(150)
    });
    expect(result.problems).toEqual([
      expect.objectContaining({ code: 'INSUFFICIENT_STOCK', available: 300, requested: 500 })
    ]);
  });

  it('300 sin faltante → se acepta sin unidades a reponer', async () => {
    mockProduct(300);
    const result = await priceOrderItems(units(300), { priceChannel: 'bot' });
    expect(result.problems).toEqual([]);
    expect(result.lines[0].backorder_units).toBe(0);
  });
});

describe('priceOrderItems: faltante efectivo', () => {
  it('stock 0 con faltante 500 → se acepta todo a reponer', async () => {
    mockProduct(0);
    const result = await priceOrderItems(units(500), {
      priceChannel: 'bot',
      backorderAllowance: allowance(500)
    });
    expect(result.problems).toEqual([]);
    expect(result.lines[0].backorder_units).toBe(500);
  });

  it('si el stock subió, guarda solo lo que realmente falta', async () => {
    mockProduct(450);
    const result = await priceOrderItems(units(500), {
      priceChannel: 'bot',
      backorderAllowance: allowance(200)
    });
    expect(result.problems).toEqual([]);
    expect(result.lines[0].backorder_units).toBe(50);
  });

  it('con stock suficiente el faltante autorizado no se usa', async () => {
    mockProduct(600);
    const result = await priceOrderItems(units(500), {
      priceChannel: 'bot',
      backorderAllowance: allowance(200)
    });
    expect(result.lines[0].backorder_units).toBe(0);
  });

  it('reparte el faltante entre las líneas del producto sin pasar las unidades de cada una', async () => {
    // 1 u. + 3 bultos x10 = 31 u.; 25 disponibles → faltan 6
    mockProduct(25);
    const result = await priceOrderItems(
      [
        { product_id: 'prod-1', quantity: 1, price_list_id: 'pl-unit' },
        { product_id: 'prod-1', quantity: 3, price_list_id: 'pl-10' }
      ],
      { priceChannel: 'bot', backorderAllowance: allowance(10) }
    );
    expect(result.problems).toEqual([]);
    const backorders = result.lines.map((line) => line.backorder_units);
    expect(backorders.reduce((sum, value) => sum + value, 0)).toBe(6);
    for (const line of result.lines) {
      expect(line.backorder_units).toBeLessThanOrEqual(line.real_quantity);
    }
  });

  it('sin backorderAllowance (web) todas las líneas quedan en 0', async () => {
    mockProduct(300);
    const result = await priceOrderItems(units(10));
    expect(result.lines[0].backorder_units).toBe(0);
  });
});

describe('pricingProblemToError: INSUFFICIENT_STOCK', () => {
  it('409 con details { product_id, available, requested }', () => {
    const error = pricingProblemToError({
      code: 'INSUFFICIENT_STOCK',
      product_id: 'prod-1',
      product_name: 'Bolsa 40x50',
      available: 300,
      requested: 500
    });
    expect(error).toMatchObject({ code: 'INSUFFICIENT_STOCK', statusCode: 409 });
    expect(error.details).toEqual({ product_id: 'prod-1', available: 300, requested: 500 });
  });
});
