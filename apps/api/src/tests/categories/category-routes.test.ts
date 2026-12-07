// apps/api/src/tests/categories/category-routes.test.ts
//
// POST/PUT de categorías con el payload que arma el admin: opcionales en null.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import categoryRoutes from '../../modules/categories/category.routes.js';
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
  app.use('/api/categories', categoryRoutes);
  app.use(errorHandler);
  await new Promise<void>((resolve) => {
    server = app.listen(0, resolve);
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/categories`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

async function call(path: string, method: string, body?: unknown, admin = true) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (admin) {
    const token = generateAccessToken({ id: ADMIN_ID, email: 'a@vitest.local', role: 'admin' });
    headers.authorization = `Bearer ${token}`;
  }
  const response = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: response.status, body: (await response.json()) as any };
}

describe('categorías admin', () => {
  it('POST crea con opcionales en null y respeta isActive', async () => {
    const slug = `vitest-cat-${uniqueSuffix()}`;
    const res = await call('', 'POST', {
      name: 'Vitest Categoría',
      slug,
      parentId: null,
      isActive: false,
      displayOrder: 0,
      description: null,
      imageUrl: null,
      tags: []
    });

    expect(res.status).toBe(201);
    expect(res.body.data.category).toMatchObject({
      slug,
      description: null,
      imageUrl: null,
      parentId: null,
      isActive: false
    });
  });

  it('POST crea solo con name y slug', async () => {
    const slug = `vitest-cat-${uniqueSuffix()}`;
    const res = await call('', 'POST', { name: 'Vitest Mínima', slug });

    expect(res.status).toBe(201);
    expect(res.body.data.category).toMatchObject({ slug, displayOrder: 0, isActive: true });
  });

  it('PUT con null limpia description/imageUrl/parentId y no toca displayOrder', async () => {
    const parent = await call('', 'POST', {
      name: 'Vitest Padre',
      slug: `vitest-cat-${uniqueSuffix()}`
    });
    const child = await call('', 'POST', {
      name: 'Vitest Hija',
      slug: `vitest-cat-${uniqueSuffix()}`,
      parentId: parent.body.data.category.id,
      description: 'algo',
      imageUrl: 'https://example.com/a.jpg',
      displayOrder: 3
    });

    const res = await call(`/${child.body.data.category.id}`, 'PUT', {
      parentId: null,
      description: null,
      imageUrl: null,
      displayOrder: null
    });

    expect(res.status).toBe(200);
    expect(res.body.data.category).toMatchObject({
      parentId: null,
      description: null,
      imageUrl: null,
      displayOrder: 3
    });
  });
});

describe('listado con inactivas', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const slugsOf = (body: any): string[] => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const walk = (nodes: any[]): string[] =>
      nodes.flatMap((n) => [n.slug, ...walk(n.children ?? [])]);
    return walk(body.data.categories);
  };

  it('include_inactive=true devuelve las inactivas solo a admin', async () => {
    const slug = `vitest-cat-${uniqueSuffix()}`;
    await call('', 'POST', { name: 'Vitest Inactiva', slug, isActive: false });

    const admin = await call('?include_inactive=true', 'GET');
    expect(admin.status).toBe(200);
    expect(slugsOf(admin.body)).toContain(slug);

    const adminSinParam = await call('', 'GET');
    expect(slugsOf(adminSinParam.body)).not.toContain(slug);

    const publico = await call('?include_inactive=true', 'GET', undefined, false);
    expect(publico.status).toBe(200);
    expect(slugsOf(publico.body)).not.toContain(slug);
  });
});
