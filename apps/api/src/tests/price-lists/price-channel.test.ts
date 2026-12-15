import { describe, expect, it } from 'vitest';
import { query } from '../../infrastructure/database/client.js';
import {
  PRICE_LIST_COLUMN,
  priceChannelForSalesChannel
} from '../../modules/price-lists/price-channel.js';
import { createTestPriceList, createTestProduct } from '../helpers.js';

describe('priceChannelForSalesChannel', () => {
  it('whatsapp → bot; web, admin y legacy → web', () => {
    expect(priceChannelForSalesChannel('whatsapp')).toBe('bot');
    for (const c of ['web', 'admin', 'legacy'] as const) {
      expect(priceChannelForSalesChannel(c)).toBe('web');
    }
  });
  it('PRICE_LIST_COLUMN mapea cada canal a su columna', () => {
    expect(PRICE_LIST_COLUMN).toEqual({ web: 'price_list_id', bot: 'bot_price_list_id' });
  });
});

describe('product_price_tiers.bot_price_list_id', () => {
  it('rechaza dos presentaciones del producto con la misma lista del bot (23505)', async () => {
    const d = await createTestPriceList({ margin: 25 });
    const p = await createTestProduct({ tiers: [{ minQuantity: 1, botPriceListId: d.id }] });
    await expect(
      query(
        `INSERT INTO product_price_tiers (product_id, price_list_id, min_quantity, bot_price_list_id)
             VALUES ($1, $2, 10, $3)`,
        [p.id, p.priceListIds[0], d.id]
      )
    ).rejects.toMatchObject({ code: '23505' });
  });
  it('varias presentaciones sin lista del bot (NULL) no chocan', async () => {
    const p = await createTestProduct({
      tiers: [
        { minQuantity: 1, botPriceListId: null },
        { minQuantity: 10, botPriceListId: null }
      ]
    });
    expect(p.botPriceListIds).toEqual([null, null]);
  });
  it('un UPDATE puede intercambiar las listas del bot de dos presentaciones', async () => {
    const [x, y] = [
      await createTestPriceList({ margin: 20 }),
      await createTestPriceList({ margin: 10 })
    ];
    const p = await createTestProduct({
      tiers: [
        { minQuantity: 1, botPriceListId: x.id },
        { minQuantity: 10, botPriceListId: y.id }
      ]
    });
    await query(
      `UPDATE product_price_tiers t SET bot_price_list_id = u.bot
       FROM unnest($1::uuid[], $2::uuid[]) AS u(id, bot) WHERE t.id = u.id`,
      [p.tierIds, [y.id, x.id]]
    );
    const rows = await query<{ bot_price_list_id: string }>(
      'SELECT bot_price_list_id FROM product_price_tiers WHERE product_id = $1 ORDER BY min_quantity',
      [p.id]
    );
    expect(rows.rows.map((r) => r.bot_price_list_id)).toEqual([y.id, x.id]);
  });
});
