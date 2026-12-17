// apps/api/src/tests/bot/bot.channel-catalog.test.ts
//
// Catálogo del bot con listas propias: presentaciones, precio y orden salen de bot_price_list_id;
// la web sigue leyendo price_list_id.

import { describe, it, expect, beforeEach } from 'vitest';
import * as botDomain from '../../modules/bot/bot.domain.js';
import * as catalogRepository from '../../modules/catalog/catalog.repository.js';
import type { CatalogProductsQuery } from '../../modules/bot/bot.validators.js';
import { createTestPriceList, createTestProduct, type TestCatalogProduct } from '../helpers.js';

let A: string; // web 30%
let B: string; // web 17%
let D: string; // bot 25%
let E: string; // 5%
let p: TestCatalogProduct;

beforeEach(async () => {
  A = (await createTestPriceList({ margin: 30 })).id;
  B = (await createTestPriceList({ margin: 17 })).id;
  D = (await createTestPriceList({ margin: 25 })).id;
  E = (await createTestPriceList({ margin: 5 })).id;
  p = await createTestProduct({
    costPrice: 1000,
    tiers: [
      { minQuantity: 1, priceListId: A, botPriceListId: D },
      { minQuantity: 10, priceListId: B, botPriceListId: null }
    ]
  });
});

describe('catálogo del bot por canal', () => {
  it('el bot ve solo presentaciones con lista del bot, a precio del bot', async () => {
    const bot = await botDomain.getProduct(p.id);
    expect(bot.presentations.map((x) => [x.price_list_id, x.bundle_size, x.unit_price])).toEqual([
      [D, 1, 1250]
    ]);
    const [web] = await catalogRepository.findPublicProductsByIds([p.id]);
    expect(web.tiers.map((t) => [t.price_list_id, t.unit_price])).toEqual([
      [A, 1300],
      [B, 1170]
    ]);
  });

  it('sin ninguna lista del bot: presentations [], summary null, purchasable false', async () => {
    const none = await createTestProduct({
      costPrice: 1000,
      stock: 50,
      tiers: [{ minQuantity: 1, priceListId: A, botPriceListId: null }]
    });
    const bot = await botDomain.getProduct(none.id);
    expect(bot.presentations).toEqual([]);
    expect(bot.summary).toBeNull();
    expect(bot.purchasable).toBe(false);
  });

  it('lista del bot inactiva o borrada: esa presentación no se ofrece', async () => {
    const inactive = (await createTestPriceList({ margin: 10, isActive: false })).id;
    const deleted = (await createTestPriceList({ margin: 10, deleted: true })).id;
    const q = await createTestProduct({
      costPrice: 1000,
      tiers: [
        { minQuantity: 1, priceListId: A, botPriceListId: inactive },
        { minQuantity: 5, priceListId: B, botPriceListId: deleted },
        { minQuantity: 10, priceListId: E, botPriceListId: D }
      ]
    });
    const bot = await botDomain.getProduct(q.id);
    expect(bot.presentations.map((x) => x.bundle_size)).toEqual([10]);
  });

  it('lista web inactiva: el bot la sigue vendiendo con la suya', async () => {
    const webInactive = (await createTestPriceList({ margin: 30, isActive: false })).id;
    const q = await createTestProduct({
      costPrice: 1000,
      tiers: [{ minQuantity: 1, priceListId: webInactive, botPriceListId: D }]
    });
    const bot = await botDomain.getProduct(q.id);
    expect(bot.presentations.map((x) => [x.price_list_id, x.unit_price])).toEqual([[D, 1250]]);
    // Sin lista web activa el producto no se muestra en la web
    expect(await catalogRepository.findPublicProductsByIds([q.id])).toEqual([]);
  });

  it('sort por precio usa el precio del bot y deja al final los sin precio, en los dos sentidos', async () => {
    const first = await createTestProduct({
      costPrice: 1000,
      tiers: [{ minQuantity: 1, priceListId: E, botPriceListId: A }]
    });
    const cat = first.categoryId;
    const second = await createTestProduct({
      costPrice: 1000,
      categoryId: cat,
      tiers: [{ minQuantity: 1, priceListId: A, botPriceListId: E }]
    });
    const third = await createTestProduct({
      costPrice: 1000,
      categoryId: cat,
      tiers: [{ minQuantity: 1, priceListId: B, botPriceListId: null }]
    });
    const [p1, p2, p3] = [first.id, second.id, third.id];

    const asc = await botDomain.searchProducts({
      category_id: cat,
      sort: 'price_asc'
    } as CatalogProductsQuery);
    expect(asc.products.map((x) => x.id)).toEqual([p2, p1, p3]);
    const desc = await botDomain.searchProducts({
      category_id: cat,
      sort: 'price_desc'
    } as CatalogProductsQuery);
    expect(desc.products.map((x) => x.id)).toEqual([p1, p2, p3]);
    const web = await catalogRepository.findPublicProducts({
      category_id: cat,
      sort: 'price_asc'
    });
    expect(web.products.map((x) => x.id)).toEqual([p1, p3, p2]);
  });
});
