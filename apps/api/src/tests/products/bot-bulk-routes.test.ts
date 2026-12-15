// Asignación masiva de listas del bot: POST /api/products/price-tiers/bot-bulk-preview y bot-bulk-confirm.
// Siempre con filter { categoryId } de una categoría de test, nunca `all`.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import productRoutes from '../../modules/products/product.routes.js';
import { errorHandler } from '../../shared/middleware/error.middleware.js';
import { camelCaseResponse } from '../../shared/middleware/camel-case.middleware.js';
import { generateAccessToken } from '../../modules/auth/auth.service.js';
import { query } from '../../infrastructure/database/client.js';
import { createTestProduct, createTestPriceList } from '../helpers.js';

const ID = '00000000-0000-0000-0000-000000000001';
let server: Server;
let base: string;
const token = generateAccessToken({ id: ID, email: 'a@vitest.local', role: 'admin' });
const auth = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use(camelCaseResponse);
  app.use('/api/products', productRoutes);
  app.use(errorHandler);
  await new Promise<void>((resolve) => {
    server = app.listen(0, resolve);
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/products/price-tiers`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

function post(path: string, body: unknown, headers: Record<string, string> = auth) {
  return fetch(`${base}/${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
}

async function dbTiers(productId: string) {
  const r = await query<{
    min_quantity: number;
    price_list_id: string;
    bot_price_list_id: string | null;
  }>(
    `SELECT min_quantity, price_list_id, bot_price_list_id FROM product_price_tiers
     WHERE product_id = $1 ORDER BY min_quantity`,
    [productId]
  );
  return r.rows.map((x) => ({
    minQuantity: Number(x.min_quantity),
    priceListId: x.price_list_id,
    botPriceListId: x.bot_price_list_id
  }));
}

describe('POST /products/price-tiers/bot-bulk-*', () => {
  it('preview informa toAssign, conflictos y salteados para cada opción', async () => {
    const [web1, web2, botX, botD] = await Promise.all([
      createTestPriceList({ margin: 10 }),
      createTestPriceList({ margin: 20 }),
      createTestPriceList({ margin: 30 }),
      createTestPriceList({ margin: 40 })
    ]);
    // p1: web1 sin bot (asigna), web2 con botX (conflicto)
    const p1 = await createTestProduct({
      tiers: [
        { minQuantity: 1, priceListId: web1.id, botPriceListId: null },
        { minQuantity: 10, priceListId: web2.id, botPriceListId: botX.id }
      ]
    });
    // p2: web1 y web2 sin bot, ambas a botD en el mismo producto -> choque
    const p2 = await createTestProduct({
      categoryId: p1.categoryId,
      tiers: [
        { minQuantity: 1, priceListId: web1.id, botPriceListId: null },
        { minQuantity: 10, priceListId: web2.id, botPriceListId: null }
      ]
    });

    const res = await post('bot-bulk-preview', {
      mappings: [
        { webPriceListId: web1.id, botPriceListId: botD.id },
        { webPriceListId: web2.id, botPriceListId: botD.id }
      ],
      filter: { categoryId: p1.categoryId }
    });
    expect(res.status).toBe(200);
    const { data } = await res.json();
    // p1: web1->botD y web2->botX->botD; con skip solo asigna web1
    expect(data.toAssign).toEqual({ skip: 1, overwrite: 0 });
    expect(data.conflicts).toEqual([
      {
        productId: p1.id,
        productName: p1.name,
        minQuantity: 10,
        currentBotPriceListName: botX.name,
        newBotPriceListName: botD.name
      }
    ]);
    expect(data.skippedProducts.skip).toEqual([
      { productId: p2.id, productName: p2.name, botPriceListName: botD.name }
    ]);
    // con overwrite p1 también choca (ambas a botD)
    expect(
      data.skippedProducts.overwrite.map((s: { productId: string }) => s.productId).sort()
    ).toEqual([p1.id, p2.id].sort());
  });

  it('confirm overwrite intercambia dos listas del bot en la DB (constraint diferible)', async () => {
    const [web1, web2, botX, botY] = await Promise.all([
      createTestPriceList({ margin: 10 }),
      createTestPriceList({ margin: 20 }),
      createTestPriceList({ margin: 30 }),
      createTestPriceList({ margin: 40 })
    ]);
    const p = await createTestProduct({
      tiers: [
        { minQuantity: 1, priceListId: web1.id, botPriceListId: botX.id },
        { minQuantity: 10, priceListId: web2.id, botPriceListId: botY.id }
      ]
    });
    const res = await post('bot-bulk-confirm', {
      mappings: [
        { webPriceListId: web1.id, botPriceListId: botY.id },
        { webPriceListId: web2.id, botPriceListId: botX.id }
      ],
      filter: { categoryId: p.categoryId },
      conflictResolution: 'overwrite'
    });
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({ assigned: 2, omitted: 0, skippedProducts: [] });
    const tiers = await dbTiers(p.id);
    expect(tiers.map((t) => t.botPriceListId)).toEqual([botY.id, botX.id]);
  });

  it('confirm skip respeta las existentes y devuelve omitted', async () => {
    const [web1, web2, botX, botD] = await Promise.all([
      createTestPriceList({ margin: 10 }),
      createTestPriceList({ margin: 20 }),
      createTestPriceList({ margin: 30 }),
      createTestPriceList({ margin: 40 })
    ]);
    const p = await createTestProduct({
      tiers: [
        { minQuantity: 1, priceListId: web1.id, botPriceListId: null },
        { minQuantity: 10, priceListId: web2.id, botPriceListId: botX.id }
      ]
    });
    const res = await post('bot-bulk-confirm', {
      mappings: [
        { webPriceListId: web1.id, botPriceListId: botD.id },
        { webPriceListId: web2.id, botPriceListId: botD.id }
      ],
      filter: { categoryId: p.categoryId },
      conflictResolution: 'skip'
    });
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({ assigned: 1, omitted: 1, skippedProducts: [] });
    expect((await dbTiers(p.id)).map((t) => t.botPriceListId)).toEqual([botD.id, botX.id]);
  });

  it('confirm saltea e informa el producto con choque, y no toca sus tiers', async () => {
    const [web1, web2, botD] = await Promise.all([
      createTestPriceList({ margin: 10 }),
      createTestPriceList({ margin: 20 }),
      createTestPriceList({ margin: 40 })
    ]);
    const clash = await createTestProduct({
      tiers: [
        { minQuantity: 1, priceListId: web1.id, botPriceListId: null },
        { minQuantity: 10, priceListId: web2.id, botPriceListId: null }
      ]
    });
    const ok = await createTestProduct({
      categoryId: clash.categoryId,
      tiers: [{ minQuantity: 1, priceListId: web1.id, botPriceListId: null }]
    });
    const res = await post('bot-bulk-confirm', {
      mappings: [
        { webPriceListId: web1.id, botPriceListId: botD.id },
        { webPriceListId: web2.id, botPriceListId: botD.id }
      ],
      filter: { categoryId: clash.categoryId },
      conflictResolution: 'overwrite'
    });
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({
      assigned: 1,
      omitted: 0,
      skippedProducts: [
        { productId: clash.id, productName: clash.name, botPriceListName: botD.name }
      ]
    });
    expect((await dbTiers(clash.id)).map((t) => t.botPriceListId)).toEqual([null, null]);
    expect((await dbTiers(ok.id)).map((t) => t.botPriceListId)).toEqual([botD.id]);
  });

  it('nunca crea presentaciones ni cambia price_list_id', async () => {
    const [web1, web2, botD] = await Promise.all([
      createTestPriceList({ margin: 10 }),
      createTestPriceList({ margin: 20 }),
      createTestPriceList({ margin: 40 })
    ]);
    const p = await createTestProduct({
      tiers: [{ minQuantity: 1, priceListId: web1.id, botPriceListId: null }]
    });
    const before = await dbTiers(p.id);
    const res = await post('bot-bulk-confirm', {
      mappings: [
        { webPriceListId: web1.id, botPriceListId: botD.id },
        { webPriceListId: web2.id, botPriceListId: botD.id }
      ],
      filter: { categoryId: p.categoryId },
      conflictResolution: 'overwrite'
    });
    expect(res.status).toBe(200);
    const after = await dbTiers(p.id);
    expect(after).toHaveLength(before.length);
    expect(after.map((t) => t.priceListId)).toEqual(before.map((t) => t.priceListId));
    expect(after[0].botPriceListId).toBe(botD.id);
  });

  it('sin sesión → 401; lista inactiva en mappings → 400 PRICE_LIST_NOT_FOUND', async () => {
    const [web1, inactive] = await Promise.all([
      createTestPriceList({ margin: 10 }),
      createTestPriceList({ margin: 20, isActive: false })
    ]);
    const p = await createTestProduct({
      tiers: [{ minQuantity: 1, priceListId: web1.id, botPriceListId: null }]
    });
    const body = {
      mappings: [{ webPriceListId: web1.id, botPriceListId: inactive.id }],
      filter: { categoryId: p.categoryId }
    };
    const anon = await post('bot-bulk-preview', body, { 'Content-Type': 'application/json' });
    expect(anon.status).toBe(401);
    const anonConfirm = await post(
      'bot-bulk-confirm',
      { ...body, conflictResolution: 'skip' },
      { 'Content-Type': 'application/json' }
    );
    expect(anonConfirm.status).toBe(401);

    for (const [path, extra] of [
      ['bot-bulk-preview', {}],
      ['bot-bulk-confirm', { conflictResolution: 'skip' }]
    ] as const) {
      const res = await post(path, { ...body, ...extra });
      expect(res.status).toBe(400);
      expect((await res.json()).error.code).toBe('PRICE_LIST_NOT_FOUND');
    }
    expect((await dbTiers(p.id))[0].botPriceListId).toBeNull();
  });

  it('rechaza mappings vacíos o con la misma lista web repetida', async () => {
    const web1 = await createTestPriceList({ margin: 10 });
    const botA = await createTestPriceList({ margin: 20 });
    const botB = await createTestPriceList({ margin: 30 });
    const p = await createTestProduct({ tiers: [{ minQuantity: 1, priceListId: web1.id }] });
    const empty = await post('bot-bulk-preview', {
      mappings: [],
      filter: { categoryId: p.categoryId }
    });
    expect(empty.status).toBe(400);
    const dup = await post('bot-bulk-preview', {
      mappings: [
        { webPriceListId: web1.id, botPriceListId: botA.id },
        { webPriceListId: web1.id, botPriceListId: botB.id }
      ],
      filter: { categoryId: p.categoryId }
    });
    expect(dup.status).toBe(400);
    expect(JSON.stringify(await dup.json())).toContain(
      'No puede haber dos filas con la misma lista web'
    );
  });
});
