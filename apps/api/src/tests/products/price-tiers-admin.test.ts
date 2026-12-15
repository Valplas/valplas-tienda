// API admin de presentaciones por producto: lista web + lista del bot (GET y PUT de price-tiers).

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import productRoutes from '../../modules/products/product.routes.js';
import { errorHandler } from '../../shared/middleware/error.middleware.js';
import { camelCaseResponse } from '../../shared/middleware/camel-case.middleware.js';
import { generateAccessToken } from '../../modules/auth/auth.service.js';
import { query } from '../../infrastructure/database/client.js';
import * as tierService from '../../modules/products/price-tiers/price-tier.service.js';
import * as tierRepository from '../../modules/products/price-tiers/price-tier.repository.js';
import { getCatalogState } from '../../modules/catalog/catalog-state.repository.js';
import { createTestProduct, createTestPriceList } from '../helpers.js';

const ID = '00000000-0000-0000-0000-000000000001';
let server: Server;
let base: string;
const token = generateAccessToken({ id: ID, email: 'a@vitest.local', role: 'admin' });

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use(camelCaseResponse);
  app.use('/api/products', productRoutes);
  app.use(errorHandler);
  await new Promise<void>((resolve) => {
    server = app.listen(0, resolve);
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/products`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

const auth = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

async function getTiers(productId: string) {
  const res = await fetch(`${base}/${productId}/price-tiers`, { headers: auth });
  expect(res.status).toBe(200);
  const body = await res.json();
  return body.data.tiers as Array<Record<string, unknown>>;
}

function putTiers(productId: string, tiers: unknown[]) {
  return fetch(`${base}/${productId}/price-tiers`, {
    method: 'PUT',
    headers: auth,
    body: JSON.stringify({ tiers })
  });
}

async function dbBotLists(productId: string) {
  const r = await query<{ min_quantity: number; bot_price_list_id: string | null }>(
    'SELECT min_quantity, bot_price_list_id FROM product_price_tiers WHERE product_id = $1 ORDER BY min_quantity',
    [productId]
  );
  return r.rows.map((x) => [Number(x.min_quantity), x.bot_price_list_id]);
}

describe('GET /api/products/:id/price-tiers', () => {
  it('sin sesión -> 401', async () => {
    const p = await createTestProduct();
    const res = await fetch(`${base}/${p.id}/price-tiers`);
    expect(res.status).toBe(401);
  });

  it('devuelve lista web y del bot con precios', async () => {
    const a = await createTestPriceList({ margin: 30 });
    const b = await createTestPriceList({ margin: 50 });
    const d = await createTestPriceList({ margin: 25 });
    const p = await createTestProduct({
      costPrice: 1000,
      tiers: [
        { minQuantity: 1, priceListId: a.id, botPriceListId: d.id },
        { minQuantity: 10, priceListId: b.id, botPriceListId: null }
      ]
    });
    const tiers = await getTiers(p.id);
    expect(tiers[0]).toMatchObject({
      priceListId: a.id,
      priceListActive: true,
      unitPrice: 1300,
      botPriceListId: d.id,
      botPriceListName: d.name,
      botPriceListActive: true,
      botUnitPrice: 1250
    });
    expect(tiers[1]).toMatchObject({
      botPriceListId: null,
      botPriceListName: null,
      botPriceListActive: null,
      botUnitPrice: null
    });
  });

  it('muestra presentaciones con lista web inactiva o del bot borrada, sin precio', async () => {
    const a = await createTestPriceList({ margin: 30, isActive: false });
    const d = await createTestPriceList({ margin: 25, deleted: true });
    const p = await createTestProduct({
      costPrice: 1000,
      tiers: [{ minQuantity: 1, priceListId: a.id, botPriceListId: d.id }]
    });
    const tiers = await getTiers(p.id);
    expect(tiers).toHaveLength(1);
    expect(tiers[0]).toMatchObject({
      priceListId: a.id,
      priceListActive: false,
      unitPrice: null,
      botPriceListId: d.id,
      botPriceListActive: false,
      botUnitPrice: null
    });
  });
});

describe('PUT /api/products/:id/price-tiers', () => {
  it('sin botPriceListId conserva la lista del bot de esa cantidad', async () => {
    const a = await createTestPriceList({ margin: 30 });
    const d = await createTestPriceList({ margin: 25 });
    const p = await createTestProduct({
      tiers: [{ minQuantity: 1, priceListId: a.id, botPriceListId: d.id }]
    });
    const res = await putTiers(p.id, [{ priceListId: a.id, minQuantity: 1, label: 'Unidad' }]);
    expect(res.status).toBe(200);
    expect(await dbBotLists(p.id)).toEqual([[1, d.id]]);
  });

  it('con botPriceListId null deja de venderla en el bot; con UUID la asigna', async () => {
    const a = await createTestPriceList({ margin: 30 });
    const b = await createTestPriceList({ margin: 40 });
    const d = await createTestPriceList({ margin: 25 });
    const p = await createTestProduct({
      tiers: [
        { minQuantity: 1, priceListId: a.id, botPriceListId: d.id },
        { minQuantity: 10, priceListId: b.id, botPriceListId: null }
      ]
    });
    const res = await putTiers(p.id, [
      { priceListId: a.id, minQuantity: 1, botPriceListId: null },
      { priceListId: b.id, minQuantity: 10, botPriceListId: d.id }
    ]);
    expect(res.status).toBe(200);
    expect(await dbBotLists(p.id)).toEqual([
      [1, null],
      [10, d.id]
    ]);
  });

  it('acepta una lista inactiva solo si esa presentación ya la tenía', async () => {
    const a = await createTestPriceList({ margin: 30, isActive: false });
    const x = await createTestPriceList({ margin: 40, isActive: false });
    const p = await createTestProduct({ tiers: [{ minQuantity: 1, priceListId: a.id }] });

    const ok = await putTiers(p.id, [{ priceListId: a.id, minQuantity: 1 }]);
    expect(ok.status).toBe(200);
    expect((await getTiers(p.id))[0]).toMatchObject({ priceListId: a.id });

    const bad = await putTiers(p.id, [{ priceListId: x.id, minQuantity: 1 }]);
    expect(bad.status).toBe(400);
    expect((await bad.json()).error.code).toBe('PRICE_LIST_NOT_FOUND');

    const badBot = await putTiers(p.id, [
      { priceListId: a.id, minQuantity: 1, botPriceListId: x.id }
    ]);
    expect(badBot.status).toBe(400);
    expect((await badBot.json()).error.code).toBe('PRICE_LIST_NOT_FOUND');
  });

  it('rechaza lista del bot repetida, también contra una conservada', async () => {
    const a = await createTestPriceList({ margin: 30 });
    const b = await createTestPriceList({ margin: 40 });
    const e = await createTestPriceList({ margin: 20 });
    const p = await createTestProduct({
      tiers: [
        { minQuantity: 1, priceListId: a.id, botPriceListId: null },
        { minQuantity: 10, priceListId: b.id, botPriceListId: e.id }
      ]
    });
    const res = await putTiers(p.id, [
      { priceListId: a.id, minQuantity: 1, botPriceListId: e.id },
      { priceListId: b.id, minQuantity: 10 }
    ]);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe('DUPLICATE_BOT_PRICE_LIST');
    expect(body.error.message).toBe('No puede haber dos presentaciones con la misma lista del bot');
    expect(await dbBotLists(p.id)).toEqual([
      [1, null],
      [10, e.id]
    ]);
  });

  it('acepta la misma lista como web de una presentación y bot de otra', async () => {
    const a = await createTestPriceList({ margin: 30 });
    const b = await createTestPriceList({ margin: 40 });
    const p = await createTestProduct({ tiers: [{ minQuantity: 1 }, { minQuantity: 10 }] });
    const res = await putTiers(p.id, [
      { priceListId: a.id, minQuantity: 1, botPriceListId: b.id },
      { priceListId: b.id, minQuantity: 10, botPriceListId: a.id }
    ]);
    expect(res.status).toBe(200);
    expect(await dbBotLists(p.id)).toEqual([
      [1, b.id],
      [10, a.id]
    ]);
  });

  it('cambiar el bulto 10 -> 12 mandando botPriceListId la conserva; sin el campo queda null', async () => {
    const a = await createTestPriceList({ margin: 30 });
    const b = await createTestPriceList({ margin: 40 });
    const e = await createTestPriceList({ margin: 20 });
    const p = await createTestProduct({
      tiers: [
        { minQuantity: 1, priceListId: a.id, botPriceListId: null },
        { minQuantity: 10, priceListId: b.id, botPriceListId: e.id }
      ]
    });
    const withField = await putTiers(p.id, [
      { priceListId: a.id, minQuantity: 1 },
      { priceListId: b.id, minQuantity: 12, botPriceListId: e.id }
    ]);
    expect(withField.status).toBe(200);
    expect(await dbBotLists(p.id)).toEqual([
      [1, null],
      [12, e.id]
    ]);

    const without = await putTiers(p.id, [
      { priceListId: a.id, minQuantity: 1 },
      { priceListId: b.id, minQuantity: 15 }
    ]);
    expect(without.status).toBe(200);
    expect(await dbBotLists(p.id)).toEqual([
      [1, null],
      [15, null]
    ]);
  });

  it('si falla el guardado quedan los precios anteriores', async () => {
    const a = await createTestPriceList({ margin: 30 });
    const d = await createTestPriceList({ margin: 25 });
    const p = await createTestProduct({
      tiers: [{ minQuantity: 1, priceListId: a.id, botPriceListId: d.id, label: 'Unidad' }]
    });
    await expect(
      tierService.replaceProductTiers(p.id, [
        { priceListId: a.id, minQuantity: 1, label: 'x'.repeat(41) }
      ])
    ).rejects.toThrow();
    const tiers = await tierRepository.findTiersByProductId(p.id);
    expect(tiers).toHaveLength(1);
    expect(tiers[0]).toMatchObject({ priceListId: a.id, botPriceListId: d.id, label: 'Unidad' });
  });

  it('cambiar solo una lista del bot sube catalogVersion', async () => {
    const a = await createTestPriceList({ margin: 30 });
    const d = await createTestPriceList({ margin: 25 });
    const e = await createTestPriceList({ margin: 20 });
    const p = await createTestProduct({
      tiers: [{ minQuantity: 1, priceListId: a.id, botPriceListId: d.id }]
    });
    const before = await getCatalogState();
    const res = await putTiers(p.id, [{ priceListId: a.id, minQuantity: 1, botPriceListId: e.id }]);
    expect(res.status).toBe(200);
    const after = await getCatalogState();
    expect(after.version).toBeGreaterThan(before.version);
  });

  it('la masiva web conserva las listas del bot', async () => {
    const a = await createTestPriceList({ margin: 30 });
    const b = await createTestPriceList({ margin: 40 });
    const d = await createTestPriceList({ margin: 25 });
    const p = await createTestProduct({
      tiers: [{ minQuantity: 1, priceListId: a.id, botPriceListId: d.id }]
    });
    const res = await fetch(`${base}/price-tiers/bulk-confirm`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({
        tiers: [{ priceListId: b.id, minQuantity: 1 }],
        filter: { categoryId: p.categoryId },
        conflictResolution: 'overwrite'
      })
    });
    expect(res.status).toBe(200);
    const tiers = await getTiers(p.id);
    expect(tiers[0]).toMatchObject({ priceListId: b.id, botPriceListId: d.id });
  });

  it('dos PUT concurrentes sin botPriceListId conservan las listas del bot', async () => {
    const a = await createTestPriceList({ margin: 30 });
    const b = await createTestPriceList({ margin: 40 });
    const d = await createTestPriceList({ margin: 25 });
    const e = await createTestPriceList({ margin: 20 });
    const p = await createTestProduct({
      tiers: [
        { minQuantity: 1, priceListId: a.id, botPriceListId: d.id },
        { minQuantity: 10, priceListId: b.id, botPriceListId: e.id }
      ]
    });
    const input = [
      { priceListId: a.id, minQuantity: 1 },
      { priceListId: b.id, minQuantity: 10 }
    ];
    await Promise.all([
      tierService.replaceProductTiers(p.id, input),
      tierService.replaceProductTiers(p.id, input)
    ]);
    expect(await dbBotLists(p.id)).toEqual([
      [1, d.id],
      [10, e.id]
    ]);
  });
});
