// apps/api/src/modules/users/user.types.ts

import type { GeocodeStatus } from '../addresses/address.types.js';
export type UserRole = 'owner' | 'admin' | 'driver' | 'customer';

export interface User {
  id: string;
  email: string | null;
  username: string;
  phone: string | null;
  first_name: string;
  last_name: string | null;
  role: UserRole;
  is_active: boolean;
  email_verified: boolean;
  phone_verified: boolean;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
}

/** Usuario encontrado por clave de teléfono, con la fecha de su última orden (para desempatar). */
export interface UserPhoneMatch extends User {
  last_order_at: Date | null;
}

export interface UserWithStats extends User {
  total_orders: number;
  total_addresses: number;
  last_order_date: Date | null;
}

export interface EmbeddedAddress {
  id: string;
  alias: string;
  street: string;
  street_number: string;
  floor: string | null;
  apartment: string | null;
  city: string;
  province: string;
  postcode: string;
  is_default: boolean;
  is_active: boolean;
  geocode_status: GeocodeStatus;
  route_distance_m: number | null;
  route_origin_place_id: string | null;
  /** Llega como string ISO desde json_build_object */
  route_computed_at: Date | string | null;
  /** Entregable y distancia cacheada (los agrega el domain) */
  is_deliverable?: boolean;
  distance_km?: number | null;
}

export interface UserWithAddresses extends User {
  addresses: EmbeddedAddress[];
}

export interface CreateUserInput {
  email?: string;
  username?: string;
  password: string;
  phone: string;
  first_name: string;
  last_name?: string;
  role: UserRole;
  is_active?: boolean;
}

export interface UpdateUserInput {
  email?: string;
  username?: string;
  phone?: string;
  first_name?: string;
  last_name?: string;
  role?: UserRole;
  is_active?: boolean;
  email_verified?: boolean;
  phone_verified?: boolean;
}

export interface UpdateUserPasswordInput {
  new_password: string;
}

export interface UserFilters {
  role?: UserRole;
  is_active?: boolean;
  email_verified?: boolean;
  search?: string;
  contact_status?: 'missing';
  /** Paginación clásica (OFFSET). Si se omite, se pagina por cursor. */
  page?: number;
  /** Cursor opaco de la página anterior. */
  cursor?: string;
  limit?: number;
  sort?: 'first_name' | 'created_at';
  includeAddresses?: boolean;
}

export interface UserStats {
  total_users: number;
  by_role: {
    owner: number;
    admin: number;
    driver: number;
    customer: number;
  };
  active_users: number;
  verified_emails: number;
}

// Role hierarchy (higher number = more power)
export const ROLE_HIERARCHY: Record<UserRole, number> = {
  owner: 4,
  admin: 3,
  driver: 2,
  customer: 1
};

// Role labels in Spanish
export const ROLE_LABELS: Record<UserRole, string> = {
  owner: 'Propietario',
  admin: 'Administrador',
  driver: 'Chofer',
  customer: 'Cliente'
};
