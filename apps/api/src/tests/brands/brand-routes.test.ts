// apps/api/src/tests/brands/brand-routes.test.ts
//
// POST/PUT de marcas con el payload que arma el admin: opcionales en null.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import brandRoutes from '../../modules/brands/brand.routes.js';
import { errorHandler } from '../../shared/middleware/error.middleware.js';
import { camelCaseResponse } from '../../shared/middleware/camel-case.middleware.js';
import { generateAccessToken } from '../../modules/auth/auth.service.js';
import { uniqueSuffix } from '../helpers.js';

const ADMIN_ID = '00000000-0000-0000-0000-000000000001';
let server: Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use(camelCaseResponse);
  app.use('/api/brands', brandRoutes);
  app.use(errorHandler);
  await new Promise<void>((resolve) => {
    server = app.listen(0, resolve);
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/brands`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

async function call(path: string, method: string, body: unknown) {
  const token = generateAccessToken({ id: ADMIN_ID, email: 'a@vitest.local', role: 'admin' });
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(body)
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: response.status, body: (await response.json()) as any };
}

describe('marcas admin', () => {
  it('POST crea con opcionales en null y respeta isActive', async () => {
    const slug = `vitest-brand-${uniqueSuffix()}`;
    const res = await call('', 'POST', {
      name: 'Vitest Marca',
      slug,
      logoUrl: null,
      description: null,
      isActive: false
    });

    expect(res.status).toBe(201);
    expect(res.body.data.brand).toMatchObject({
      slug,
      logoUrl: null,
      description: null,
      isActive: false
    });
  });

  it('POST crea solo con name y slug', async () => {
    const slug = `vitest-brand-${uniqueSuffix()}`;
    const res = await call('', 'POST', { name: 'Vitest Mínima', slug });

    expect(res.status).toBe(201);
    expect(res.body.data.brand).toMatchObject({ slug, isActive: true });
  });

  it('PUT con null limpia logoUrl/description y no toca isActive', async () => {
    const created = await call('', 'POST', {
      name: 'Vitest Con Logo',
      slug: `vitest-brand-${uniqueSuffix()}`,
      logoUrl: 'https://example.com/logo.png',
      description: 'algo'
    });

    const res = await call(`/${created.body.data.brand.id}`, 'PUT', {
      logoUrl: null,
      description: null,
      isActive: null
    });

    expect(res.status).toBe(200);
    expect(res.body.data.brand).toMatchObject({
      logoUrl: null,
      description: null,
      isActive: true
    });
  });

  it('PUT rechaza name o slug null', async () => {
    const created = await call('', 'POST', {
      name: 'Vitest Requeridos',
      slug: `vitest-brand-${uniqueSuffix()}`
    });
    const id = created.body.data.brand.id;

    expect((await call(`/${id}`, 'PUT', { name: null })).status).toBe(400);
    expect((await call(`/${id}`, 'PUT', { slug: null })).status).toBe(400);
  });
});
