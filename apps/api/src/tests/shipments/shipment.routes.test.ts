// apps/api/src/tests/shipments/shipment.routes.test.ts
//
// Rutas admin de envíos: guard de rol y validación de entrada.

import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

vi.mock('../../infrastructure/external/andreani/index.js', () => ({
  getAndreaniClient: () => {
    throw new Error('no debería llamarse');
  },
  isAndreaniEnabled: () => false,
  resetAndreaniClientForTests: vi.fn()
}));

import shipmentRoutes from '../../modules/shipments/shipment.routes.js';
import {
  createShipmentSchema,
  branchesSearchSchema,
  previewQuerySchema
} from '../../modules/shipments/shipment.validators.js';
import { errorHandler } from '../../shared/middleware/error.middleware.js';
import { generateAccessToken } from '../../modules/auth/auth.service.js';
import { createTestUser } from '../helpers.js';
import { query } from '../../infrastructure/database/client.js';

const ID = '00000000-0000-0000-0000-000000000001';
let server: Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/shipments', shipmentRoutes);
  app.use(errorHandler);
  await new Promise<void>((resolve) => {
    server = app.listen(0, resolve);
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/shipments`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

const ROUTES: [string, string][] = [
  ['GET', `/orders/${ID}/preview`],
  ['POST', `/orders/${ID}`],
  ['POST', `/${ID}/cancel`],
  ['POST', `/${ID}/refresh`],
  ['POST', `/${ID}/discard`],
  ['GET', '/config'],
  ['GET', `/${ID}/label`],
  ['POST', '/branches/search'],
  ['GET', '/integrations'],
  ['PATCH', '/integrations/andreani']
];

describe('role guard', () => {
  it('anonymous requests get 401', async () => {
    for (const [method, path] of ROUTES) {
      const res = await fetch(`${base}${path}`, { method });
      expect(res.status, `${method} ${path}`).toBe(401);
    }
  });

  it('customer requests get 403 on every route', async () => {
    const user = await createTestUser();
    for (const [method, path] of ROUTES) {
      const res = await fetch(`${base}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${user.accessToken}`,
          'Content-Type': 'application/json'
        },
        body: method === 'POST' || method === 'PATCH' ? '{}' : undefined
      });
      expect(res.status, `${method} ${path}`).toBe(403);
    }
  });
});

describe('validation', () => {
  const adminToken = () => generateAccessToken({ id: ID, email: 'a@vitest.local', role: 'admin' });

  it('schema rejects service_type drone and kilos 0', () => {
    expect(
      createShipmentSchema.safeParse({ carrier: 'andreani', service_type: 'drone' }).success
    ).toBe(false);
    expect(
      createShipmentSchema.safeParse({
        carrier: 'andreani',
        service_type: 'home_delivery',
        packages: [{ kilos: 0, volume_cm3: 100 }]
      }).success
    ).toBe(false);
    expect(
      createShipmentSchema.safeParse({
        carrier: 'andreani',
        service_type: 'home_delivery',
        packages: [{ kilos: 2, volume_cm3: 100, largo_cm: 10 }],
        carrier_fields: { localidad: 'CABA' }
      }).success
    ).toBe(true);
  });

  it('schema requires a well-formed carrier', () => {
    expect(createShipmentSchema.safeParse({ service_type: 'home_delivery' }).success).toBe(false);
    expect(
      createShipmentSchema.safeParse({ carrier: 'DROP TABLE', service_type: 'home_delivery' })
        .success
    ).toBe(false);
    expect(
      createShipmentSchema.safeParse({
        carrier: 'andreani',
        service_type: 'home_delivery',
        carrier_fields: { localidad: 1 }
      }).success
    ).toBe(false);
  });

  it('preview query rejects service_type drone', () => {
    expect(
      previewQuerySchema.safeParse({ carrier: 'andreani', service_type: 'drone' }).success
    ).toBe(false);
    expect(
      previewQuerySchema.safeParse({
        carrier: 'andreani',
        service_type: 'branch_pickup',
        branch_id: '99'
      }).success
    ).toBe(true);
    expect(previewQuerySchema.safeParse({ service_type: 'branch_pickup' }).success).toBe(false);
    expect(
      previewQuerySchema.safeParse({ carrier: 'andreani', carrier_fields: '{"localidad":"X"}' })
        .success
    ).toBe(true);
    expect(
      previewQuerySchema.safeParse({ carrier: 'andreani', carrier_fields: 'not json' }).success
    ).toBe(false);
  });

  it('branches search body accepts a postcode and rejects limit over 50', () => {
    expect(branchesSearchSchema.safeParse({ carrier: 'andreani', postcode: '1043' }).success).toBe(
      true
    );
    expect(
      branchesSearchSchema.safeParse({ carrier: 'andreani', postcode: '1043', limit: 51 }).success
    ).toBe(false);
    expect(branchesSearchSchema.safeParse({ postcode: '1043' }).success).toBe(false);
    expect(branchesSearchSchema.safeParse({}).success).toBe(false);
  });

  it('admin POST with invalid body -> 400 VALIDATION_ERROR', async () => {
    const res = await fetch(`${base}/orders/${ID}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ carrier: 'andreani', service_type: 'drone' })
    });
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe('VALIDATION_ERROR');
  });

  it('admin POST /branches/search answers 409 CARRIER_DISABLED when the env turns it off', async () => {
    const res = await fetch(`${base}/branches/search`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ carrier: 'andreani', postcode: '1043' })
    });
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error.code).toBe('CARRIER_DISABLED');
    expect(body.error.details).toMatchObject({ carrier: 'andreani', reason: 'env_disabled' });
  });

  it('admin POST /branches/search rejects an invalid postcode with 400', async () => {
    const res = await fetch(`${base}/branches/search`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ carrier: 'andreani', postcode: '1' })
    });
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe('VALIDATION_ERROR');
  });
});

describe('GET /config', () => {
  it('admin gets only the active carriers (none when the env turns them off)', async () => {
    const adminToken = generateAccessToken({ id: ID, email: 'a@vitest.local', role: 'admin' });
    const res = await fetch(`${base}/config`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    expect(res.status).toBe(200);
    const data = (await res.json()).data;
    expect(Object.keys(data)).toEqual(['carriers']);
    expect(data.carriers).toEqual([]);
  });

  it('discard of an unknown shipment answers 404 for an admin', async () => {
    const adminToken = generateAccessToken({ id: ID, email: 'a@vitest.local', role: 'admin' });
    const res = await fetch(`${base}/${crypto.randomUUID()}/discard`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    expect(res.status).toBe(404);
  });
});

describe('integrations (env > admin)', () => {
  const adminToken = () => generateAccessToken({ id: ID, email: 'a@vitest.local', role: 'admin' });
  const json = { 'Content-Type': 'application/json' };

  it('GET lists integrated carriers with env and admin state, without secrets', async () => {
    const res = await fetch(`${base}/integrations`, {
      headers: { Authorization: `Bearer ${adminToken()}` }
    });
    expect(res.status).toBe(200);
    const data = (await res.json()).data as Record<string, unknown>[];
    const andreani = data.find((c) => c.code === 'andreani');
    expect(andreani).toMatchObject({
      name: 'Andreani',
      integrated: true,
      envKey: 'ANDREANI_MODE',
      envEnabled: false,
      active: false,
      reason: 'env_disabled'
    });
    expect(typeof andreani?.activeShipments).toBe('number');
    // Sin adapter (flete propio, carriers manuales): no son integraciones
    expect(data.some((c) => c.code === 'flete_valplas')).toBe(false);
    expect(JSON.stringify(data)).not.toMatch(/password|secret|token/i);
  });

  it('GET ?active=true filters out inactive carriers; ?active=false keeps them', async () => {
    const headers = { Authorization: `Bearer ${adminToken()}` };
    const active = (await (await fetch(`${base}/integrations?active=true`, { headers })).json())
      .data as { code: string }[];
    expect(active.some((c) => c.code === 'andreani')).toBe(false);
    const inactive = (await (await fetch(`${base}/integrations?active=false`, { headers })).json())
      .data as { code: string }[];
    expect(inactive.some((c) => c.code === 'andreani')).toBe(true);
    const bad = await fetch(`${base}/integrations?active=maybe`, { headers });
    expect(bad.status).toBe(400);
  });

  it('PATCH enabled:true with the env off -> 409 CARRIER_ENV_DISABLED (env wins)', async () => {
    const res = await fetch(`${base}/integrations/andreani`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${adminToken()}`, ...json },
      body: JSON.stringify({ enabled: true })
    });
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe('CARRIER_ENV_DISABLED');
  });

  it('PATCH enabled:false turns the admin switch off even with the env off', async () => {
    try {
      const res = await fetch(`${base}/integrations/andreani`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${adminToken()}`, ...json },
        body: JSON.stringify({ enabled: false })
      });
      expect(res.status).toBe(200);
      expect((await res.json()).data).toMatchObject({
        code: 'andreani',
        adminEnabled: false,
        active: false,
        reason: 'env_disabled'
      });
      const row = await query<{ is_active: boolean }>(
        "SELECT is_active FROM shipping_carriers WHERE code = 'andreani'"
      );
      expect(row.rows[0].is_active).toBe(false);
    } finally {
      await query("UPDATE shipping_carriers SET is_active = true WHERE code = 'andreani'");
    }
  });

  it('PATCH validates the body and the carrier', async () => {
    const bad = await fetch(`${base}/integrations/andreani`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${adminToken()}`, ...json },
      body: JSON.stringify({ enabled: 'yes' })
    });
    expect(bad.status).toBe(400);
    const unknown = await fetch(`${base}/integrations/flete_valplas`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${adminToken()}`, ...json },
      body: JSON.stringify({ enabled: false })
    });
    expect(unknown.status).toBe(404);
    expect((await unknown.json()).error.code).toBe('CARRIER_NOT_INTEGRATED');
  });
});
