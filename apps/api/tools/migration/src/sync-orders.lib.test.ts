import { describe, expect, it } from 'bun:test';
import {
  itemSignature,
  legacyOrderNumber,
  mapClient,
  mapItem,
  mapOrder,
  mapProduct,
  planSync,
  type CrmItem,
  type CrmOrder,
  type PlanInput,
  type TargetOrder
} from './sync-orders.lib.ts';

const ORDER_ID = '11111111-1111-1111-1111-111111111111';
const CLIENT_ID = '22222222-2222-2222-2222-222222222222';
const PRODUCT_ID = '33333333-3333-3333-3333-333333333333';
const LIST_ID = '44444444-4444-4444-4444-444444444444';

function crmOrder(overrides: Partial<CrmOrder> = {}): CrmOrder {
  return {
    OrderID: ORDER_ID,
    ClientID: CLIENT_ID,
    OrderNumber: 4200,
    OrderStatus: 0,
    // 2026-11-05 01:30 UTC = 2026-11-04 22:30 en Buenos Aires
    OrderDate: new Date('2026-11-05T01:30:00Z'),
    RealDeliveryDate: new Date('2026-11-06T15:00:00Z'),
    Amount: '1000.50',
    TotalAmount: '1500.50',
    Address: 'Av. Siempreviva 742',
    ...overrides
  };
}

function crmItem(overrides: Partial<CrmItem> = {}): CrmItem {
  return {
    OrderID: ORDER_ID,
    ProductID: PRODUCT_ID,
    Quantity: 2,
    UnitaryPrice: '500.25',
    CostPrice: '300.00',
    ListPriceID: LIST_ID,
    ProductName: 'Balde 10 lts',
    ProductCode: 123,
    ...overrides
  };
}

function targetOrderFrom(order: CrmOrder, overrides: Partial<TargetOrder> = {}): TargetOrder {
  const mapped = mapOrder(order);
  if ('skip' in mapped) throw new Error(mapped.skip);
  return {
    id: mapped.id,
    user_id: mapped.user_id,
    order_number: mapped.order_number,
    status: mapped.status,
    subtotal: mapped.subtotal,
    shipping_cost: mapped.shipping_cost,
    total: mapped.total,
    shipping_street: mapped.shipping_street,
    delivered_at: mapped.delivered_at ? new Date(mapped.delivered_at) : null,
    sales_channel: 'legacy',
    ...overrides
  };
}

function planInput(overrides: Partial<PlanInput> = {}): PlanInput {
  return {
    crmOrders: [crmOrder()],
    crmItems: [crmItem()],
    target: {
      orders: new Map(),
      orderNumbers: new Map(),
      itemSignatures: new Map(),
      userIds: new Set([CLIENT_ID]),
      productIds: new Set([PRODUCT_ID]),
      priceListIds: new Set([LIST_ID])
    },
    ...overrides
  };
}

describe('legacyOrderNumber', () => {
  it('uses the Buenos Aires date and pads the CRM number', () => {
    expect(legacyOrderNumber(new Date('2026-11-05T01:30:00Z'), 42)).toBe('VLP-20261104-000042');
  });
});

describe('mapOrder', () => {
  it('maps totals in pesos and derives the shipping cost', () => {
    const mapped = mapOrder(crmOrder());

    expect(mapped).toMatchObject({
      id: ORDER_ID,
      user_id: CLIENT_ID,
      order_number: 'VLP-20261104-004200',
      status: 'delivered',
      subtotal: '1000.50',
      shipping_cost: '500.00',
      total: '1500.50',
      shipping_street: 'Av. Siempreviva 742',
      delivered_at: '2026-11-06T15:00:00.000Z',
      created_at: '2026-11-05T01:30:00.000Z'
    });
  });

  it('rounds the 3 decimals of the CRM half up, like the NUMERIC(12,2) of the store', () => {
    // En float, 1.005 * 100 = 100.4999… y Math.round bajaría a 1.00
    const mapped = mapOrder(crmOrder({ Amount: '1.005', TotalAmount: '40207.225' }));

    expect(mapped).toMatchObject({ subtotal: '1.01', total: '40207.23' });
  });

  it('never produces a negative shipping cost', () => {
    const mapped = mapOrder(crmOrder({ Amount: '200', TotalAmount: '150' }));

    expect(mapped).toMatchObject({ shipping_cost: '0.00' });
  });

  it('treats the infinity sentinel of RealDeliveryDate as no delivery date', () => {
    expect(mapOrder(crmOrder({ RealDeliveryDate: Infinity }))).toMatchObject({
      delivered_at: null
    });
  });

  it('skips statuses it does not know instead of guessing', () => {
    expect(mapOrder(crmOrder({ OrderStatus: 7 }))).toEqual({
      skip: expect.stringContaining('OrderStatus 7')
    });
  });
});

describe('mapItem', () => {
  it('drops a price list the target does not have', () => {
    const mapped = mapItem(crmItem(), new Set());

    expect(mapped).toMatchObject({ price_list_id: null, product_sku: '000123' });
  });

  it('skips items whose product no longer exists in the CRM', () => {
    expect(mapItem(crmItem({ ProductName: null, ProductCode: null }), new Set())).toEqual({
      skip: expect.any(String)
    });
  });

  it('skips items without a positive quantity, which the target rejects', () => {
    expect(mapItem(crmItem({ Quantity: 0 }), new Set())).toEqual({ skip: expect.any(String) });
  });

  it('skips fractional quantities, which the target stores as integers', () => {
    expect(mapItem(crmItem({ Quantity: 1.5 }), new Set())).toEqual({ skip: expect.any(String) });
  });

  it('accepts quantities that pg returns as text', () => {
    expect(mapItem(crmItem({ Quantity: '3' as unknown as number }), new Set())).toMatchObject({
      quantity: 3
    });
  });
});

describe('itemSignature', () => {
  it('ignores the order of the items', () => {
    const a = {
      product_id: 'a',
      quantity: 1,
      unit_price: '10',
      cost_price_snapshot: '5',
      price_list_id: null
    };
    const b = {
      product_id: 'b',
      quantity: 2,
      unit_price: '20.5',
      cost_price_snapshot: '9',
      price_list_id: LIST_ID
    };

    expect(itemSignature([a, b])).toBe(itemSignature([b, a]));
  });

  it('compares money by value, not by its text', () => {
    const base = { product_id: 'a', quantity: 1, cost_price_snapshot: '5', price_list_id: null };

    expect(itemSignature([{ ...base, unit_price: '10.50' }])).toBe(
      itemSignature([{ ...base, unit_price: '10.5' }])
    );
  });
});

describe('planSync', () => {
  it('inserts orders the target does not have, with their items', () => {
    const plan = planSync(planInput());

    expect(plan.inserted).toBe(1);
    expect(plan.upsert.map((o) => o.id)).toEqual([ORDER_ID]);
    expect(plan.items).toHaveLength(1);
  });

  it('leaves identical orders untouched', () => {
    const order = crmOrder();
    const input = planInput();
    input.target.orders.set(ORDER_ID, targetOrderFrom(order));
    input.target.orderNumbers.set('VLP-20261104-004200', ORDER_ID);
    const mappedItem = mapItem(crmItem(), input.target.priceListIds);
    if ('skip' in mappedItem) throw new Error(mappedItem.skip);
    input.target.itemSignatures.set(ORDER_ID, itemSignature([mappedItem]));

    const plan = planSync(input);

    expect(plan.unchanged).toBe(1);
    expect(plan.upsert).toEqual([]);
    expect(plan.items).toEqual([]);
  });

  it('updates an order whose total changed in the CRM and reports the field', () => {
    const input = planInput();
    input.target.orders.set(ORDER_ID, targetOrderFrom(crmOrder(), { total: '999.00' }));
    input.target.orderNumbers.set('VLP-20261104-004200', ORDER_ID);

    const plan = planSync(input);

    expect(plan.updated).toBe(1);
    expect(plan.changedFields.total).toBe(1);
  });

  it('rewrites the items of an order whose items changed even if the header did not', () => {
    const input = planInput();
    input.target.orders.set(ORDER_ID, targetOrderFrom(crmOrder()));
    input.target.orderNumbers.set('VLP-20261104-004200', ORDER_ID);
    input.target.itemSignatures.set(ORDER_ID, 'otra-firma');

    const plan = planSync(input);

    expect(plan.updated).toBe(1);
    expect(plan.replaceItemsFor).toEqual([ORDER_ID]);
    expect(plan.changedFields.items).toBe(1);
  });

  it('never touches an order of the store that happens to share the id', () => {
    const input = planInput();
    input.target.orders.set(
      ORDER_ID,
      targetOrderFrom(crmOrder(), { sales_channel: 'web', total: '1' })
    );

    const plan = planSync(input);

    expect(plan.upsert).toEqual([]);
    expect(plan.skipped).toEqual([
      { orderNumber: 'VLP-20261104-004200', reason: expect.any(String) }
    ]);
  });

  it('skips an order whose number is already used by another order', () => {
    const input = planInput();
    input.target.orderNumbers.set('VLP-20261104-004200', 'otro-id');

    const plan = planSync(input);

    expect(plan.upsert).toEqual([]);
    expect(plan.skipped).toHaveLength(1);
  });

  it('lists the clients and products the target lacks so they can be created first', () => {
    const input = planInput();
    input.target.userIds.clear();
    input.target.productIds.clear();

    const plan = planSync(input);

    expect(plan.missingClientIds).toEqual([CLIENT_ID]);
    expect(plan.missingProductIds).toEqual([PRODUCT_ID]);
    expect(plan.upsert).toHaveLength(1);
  });
});

describe('mapProduct', () => {
  const ctx = () => ({
    categoryId: 'cat-general',
    brandMapping: { gavaplast: 'brand-1' } as Record<string, string>,
    usedSlugs: new Set(['balde-10-lts']),
    usedSkus: new Set<string>(),
    now: '2026-12-09T00:00:00.000Z'
  });

  it('creates an active product with a unique slug and the mapped brand', () => {
    const product = mapProduct(
      {
        ProductID: PRODUCT_ID,
        Name: 'Balde 10 lts',
        Description: null,
        Manufacturer: ' Gavaplast ',
        Code: null,
        CostPrice: '300.5',
        Quantity: 4,
        IsDeleted: false,
        WeightKg: null,
        Width: null,
        Long: null,
        Height: null,
        Origin: null
      },
      ctx()
    );

    expect(product).toMatchObject({
      slug: 'balde-10-lts-2',
      sku: 'AUTO-33333333',
      brand_id: 'brand-1',
      category_id: 'cat-general',
      cost_price: '300.50',
      stock: 4,
      is_active: true,
      deleted_at: null
    });
  });

  it('keeps a product deleted in the CRM deleted', () => {
    const product = mapProduct(
      {
        ProductID: PRODUCT_ID,
        Name: 'Viejo',
        Description: null,
        Manufacturer: null,
        Code: 9,
        CostPrice: '1',
        Quantity: -3,
        IsDeleted: true,
        WeightKg: null,
        Width: null,
        Long: null,
        Height: null,
        Origin: null
      },
      ctx()
    );

    expect(product).toMatchObject({
      is_active: false,
      deleted_at: '2026-12-09T00:00:00.000Z',
      stock: 0
    });
  });

  it('refuses a SKU that another product already uses', () => {
    const c = ctx();
    c.usedSkus.add('000009');

    expect(() =>
      mapProduct(
        {
          ProductID: PRODUCT_ID,
          Name: 'Dup',
          Description: null,
          Manufacturer: null,
          Code: 9,
          CostPrice: '1',
          Quantity: 1,
          IsDeleted: false,
          WeightKg: null,
          Width: null,
          Long: null,
          Height: null,
          Origin: null
        },
        c
      )
    ).toThrow('000009');
  });
});

describe('mapClient', () => {
  const ctx = () => ({
    usedUsernames: new Set(['juanperez']),
    usedEmails: new Set(['tomado@mail.com']),
    usedPhones: new Set(['1122334455']),
    now: '2026-12-09T00:00:00.000Z'
  });

  it('creates a legacy customer that cannot log in until it resets its password', () => {
    const { user, address } = mapClient(
      {
        ClientID: CLIENT_ID,
        ClientName: 'Juan',
        ClientSurname: 'Pérez',
        ClientEmail: ' Nuevo@Mail.com ',
        ClientPhone: '1199998888',
        ClientAddress: 'Mitre 123 dto 4',
        ClientLocality: 'Quilmes',
        IsDeleted: false,
        ClientDate: null
      },
      ctx()
    );

    expect(user).toMatchObject({
      id: CLIENT_ID,
      username: 'juanperez2',
      email: 'nuevo@mail.com',
      phone: '1199998888',
      password_hash: null,
      is_legacy: true,
      signup_channel: 'legacy',
      created_at: '2026-12-09T00:00:00.000Z'
    });
    expect(address).toMatchObject({
      street: 'Mitre',
      street_number: '123',
      notes: 'dto 4',
      city: 'Quilmes'
    });
  });

  it('uses a placeholder email and drops the phone when they are already taken', () => {
    const { user, address } = mapClient(
      {
        ClientID: CLIENT_ID,
        ClientName: null,
        ClientSurname: null,
        ClientEmail: 'tomado@mail.com',
        ClientPhone: '1122334455',
        ClientAddress: null,
        ClientLocality: null,
        IsDeleted: false,
        ClientDate: null
      },
      ctx()
    );

    expect(user.email).toBe('migrado.22222222@sinmail.local');
    expect(user.phone).toBeNull();
    expect(user.first_name).toBe('');
    expect(address).toBeNull();
  });
});
