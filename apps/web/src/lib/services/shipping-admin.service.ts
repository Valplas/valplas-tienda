// apps/web/src/lib/services/shipping-admin.service.ts
//
// Servicio admin de envíos contra el backend REAL (no mock).
// Respuestas en camelCase (middleware del backend); bodies en snake_case (lo que esperan
// los controllers). Listados: { data: T[], pagination } (ApiResponse.paginated).

import { get, post, patch, del } from '../api';

// ─── Tipos (respuestas camelCase) ─────────────────────────────────────────────

export interface AdminCarrier {
  id: string;
  name: string;
  code: string;
  logoUrl: string | null;
  isActive: boolean;
  /** Envío gestionado por un proveedor externo integrado: la dirección del pedido queda fija */
  isExternal: boolean;
  createdAt: string;
  updatedAt: string;
}

interface ListParams {
  page?: number;
  limit?: number;
  isActive?: boolean;
}

function buildQuery(params?: Record<string, string | number | boolean | undefined>) {
  const query = new URLSearchParams();
  if (!params) return '';
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    // is_active espera 'true'/'false' como string en el backend
    query.set(key === 'isActive' ? 'is_active' : key, String(value));
  }
  const qs = query.toString();
  return qs ? `?${qs}` : '';
}

// ─── Carriers ───────────────────────────────────────────────────────────────

export async function getCarriersAdmin(params?: ListParams) {
  const res = await get<AdminCarrier[]>(`/shipping/admin/carriers${buildQuery({ ...params })}`);
  if (!res.success || !res.data) return { carriers: [] as AdminCarrier[], total: 0 };
  return { carriers: res.data, total: res.pagination?.total ?? res.data.length };
}

export interface CarrierBody {
  name: string;
  code: string;
  logo_url?: string;
  is_active?: boolean;
  is_external?: boolean;
}

export async function createCarrier(data: CarrierBody) {
  const res = await post<AdminCarrier>('/shipping/admin/carriers', data);
  if (!res.success || !res.data) throw new Error(res.error?.message ?? 'Error al crear carrier');
  return res.data;
}

export async function updateCarrier(id: string, data: Partial<CarrierBody>) {
  const res = await patch<AdminCarrier>(`/shipping/admin/carriers/${id}`, data);
  if (!res.success || !res.data)
    throw new Error(res.error?.message ?? 'Error al actualizar carrier');
  return res.data;
}

export async function deleteCarrier(id: string) {
  const res = await del(`/shipping/admin/carriers/${id}`);
  if (!res.success) throw new Error(res.error?.message ?? 'Error al eliminar carrier');
}
