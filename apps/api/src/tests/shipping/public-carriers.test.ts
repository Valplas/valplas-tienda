// apps/api/src/tests/shipping/public-carriers.test.ts
//
// GET /api/shipping/carriers es público: solo transportistas propios activos, sin config ni
// flags internos. Los externos (Andreani, Correo Argentino) no se exponen.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import shippingRoutes from '../../modules/shipping/shipping.routes.js';
import { errorHandler } from '../../shared/middleware/error.middleware.js';
import { camelCaseResponse } from '../../shared/middleware/camel-case.middleware.js';
import { query } from '../../infrastructure/database/client.js';
import { uniqueSuffix } from '../helpers.js';

let server: Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use(camelCaseResponse);
  app.use('/api/shipping', shippingRoutes);
  app.use(errorHandler);
  await new Promise<void>((resolve) => {
    server = app.listen(0, resolve);
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/shipping`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

async function insertCarrier(opts: { active: boolean; external: boolean; deleted?: boolean }) {
  const code = `vitest-${uniqueSuffix()}`;
  await query(
    `INSERT INTO shipping_carriers (name, code, is_active, is_external, config, deleted_at)
     VALUES ($1, $2, $3, $4, '{"apiKey":"secreto"}', $5)`,
    [code, code, opts.active, opts.external, opts.deleted ? new Date() : null]
  );
  return code;
}

async function listAll(qs = ''): Promise<Record<string, unknown>[]> {
  const res = await fetch(`${base}/carriers?limit=100${qs}`);
  expect(res.status).toBe(200);
  return (await res.json()).data;
}

describe('GET /api/shipping/carriers (public)', () => {
  it('lists only active, own (non-external), non-deleted carriers', async () => {
    const own = await insertCarrier({ active: true, external: false });
    const inactive = await insertCarrier({ active: false, external: false });
    const external = await insertCarrier({ active: true, external: true });
    const deleted = await insertCarrier({ active: true, external: false, deleted: true });

    const codes = (await listAll()).map((c) => c.code);
    expect(codes).toContain(own);
    for (const hidden of [inactive, external, deleted, 'andreani', 'correo_argentino']) {
      expect(codes).not.toContain(hidden);
    }
  });

  it('ignores ?is_active=false (cannot be used to list hidden carriers)', async () => {
    const inactive = await insertCarrier({ active: false, external: false });
    const codes = (await listAll('&is_active=false')).map((c) => c.code);
    expect(codes).not.toContain(inactive);
  });

  it('exposes only public columns (no config, no internal flags)', async () => {
    await insertCarrier({ active: true, external: false });
    const rows = await listAll();
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(Object.keys(row).sort()).toEqual(['code', 'id', 'logoUrl', 'name']);
    }
  });
});
