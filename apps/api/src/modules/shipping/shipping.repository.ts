// apps/api/src/modules/shipping/shipping.repository.ts

import { query } from '../../infrastructure/database/client.js';
import type {
  ShippingCarrier,
  CreateShippingCarrierInput,
  UpdateShippingCarrierInput
} from './shipping.types.js';

// ============= SHIPPING CARRIERS =============

export async function findAllCarriers(params: {
  page: number;
  limit: number;
  is_active?: boolean;
}): Promise<{ carriers: ShippingCarrier[]; total: number }> {
  const { page, limit, is_active } = params;
  const offset = (page - 1) * limit;

  const conditions: string[] = ['deleted_at IS NULL'];
  const params_array: unknown[] = [];
  let paramIndex = 1;

  if (is_active !== undefined) {
    conditions.push(`is_active = $${paramIndex}`);
    params_array.push(is_active);
    paramIndex++;
  }

  const whereClause = conditions.join(' AND ');

  // Count total
  const countResult = await query<{ count: string }>(
    `SELECT COUNT(*) as count FROM shipping_carriers WHERE ${whereClause}`,
    params_array
  );

  const total = parseInt(countResult.rows[0].count, 10);

  // Get carriers
  const carriersResult = await query<ShippingCarrier>(
    `SELECT * FROM shipping_carriers
     WHERE ${whereClause}
     ORDER BY name ASC
     LIMIT $${paramIndex} OFFSET $${paramIndex + 1}`,
    [...params_array, limit, offset]
  );

  return {
    carriers: carriersResult.rows,
    total
  };
}

export async function findCarrierById(id: string): Promise<ShippingCarrier | null> {
  const result = await query<ShippingCarrier>(
    'SELECT * FROM shipping_carriers WHERE id = $1 AND deleted_at IS NULL',
    [id]
  );

  return result.rows[0] || null;
}

export async function findCarrierByCode(code: string): Promise<ShippingCarrier | null> {
  const result = await query<ShippingCarrier>(
    'SELECT * FROM shipping_carriers WHERE code = $1 AND deleted_at IS NULL',
    [code]
  );

  return result.rows[0] || null;
}

export async function createCarrier(data: CreateShippingCarrierInput): Promise<ShippingCarrier> {
  const result = await query<ShippingCarrier>(
    `INSERT INTO shipping_carriers (name, code, logo_url, is_active, is_external, config)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING *`,
    [
      data.name,
      data.code,
      data.logo_url || null,
      data.is_active ?? true,
      data.is_external ?? false,
      data.config ? JSON.stringify(data.config) : null
    ]
  );

  return result.rows[0];
}

export async function updateCarrier(
  id: string,
  data: UpdateShippingCarrierInput
): Promise<ShippingCarrier | null> {
  const updates: string[] = [];
  const params: unknown[] = [];
  let paramIndex = 1;

  if (data.name !== undefined) {
    updates.push(`name = $${paramIndex}`);
    params.push(data.name);
    paramIndex++;
  }

  if (data.code !== undefined) {
    updates.push(`code = $${paramIndex}`);
    params.push(data.code);
    paramIndex++;
  }

  if (data.logo_url !== undefined) {
    updates.push(`logo_url = $${paramIndex}`);
    params.push(data.logo_url);
    paramIndex++;
  }

  if (data.is_active !== undefined) {
    updates.push(`is_active = $${paramIndex}`);
    params.push(data.is_active);
    paramIndex++;
  }

  if (data.is_external !== undefined) {
    updates.push(`is_external = $${paramIndex}`);
    params.push(data.is_external);
    paramIndex++;
  }

  if (data.config !== undefined) {
    updates.push(`config = $${paramIndex}`);
    params.push(JSON.stringify(data.config));
    paramIndex++;
  }

  if (updates.length === 0) return null;

  updates.push('updated_at = NOW()');
  params.push(id);

  const result = await query<ShippingCarrier>(
    `UPDATE shipping_carriers
     SET ${updates.join(', ')}
     WHERE id = $${paramIndex} AND deleted_at IS NULL
     RETURNING *`,
    params
  );

  return result.rows[0] || null;
}

export async function deleteCarrier(id: string): Promise<boolean> {
  const result = await query(
    `UPDATE shipping_carriers
     SET deleted_at = NOW()
     WHERE id = $1 AND deleted_at IS NULL`,
    [id]
  );

  return (result.rowCount || 0) > 0;
}
