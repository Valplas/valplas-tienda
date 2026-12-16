// apps/api/src/modules/shipping/shipping.types.ts

export interface ShippingCarrier {
  id: string;
  name: string;
  code: string;
  logo_url: string | null;
  is_active: boolean;
  /** Envío gestionado por un proveedor externo integrado: la dirección del pedido queda fija */
  is_external: boolean;
  config: Record<string, unknown> | null;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
}

export interface CreateShippingCarrierInput {
  name: string;
  code: string;
  logo_url?: string;
  is_active?: boolean;
  is_external?: boolean;
  config?: Record<string, unknown>;
}

export interface UpdateShippingCarrierInput {
  name?: string;
  code?: string;
  logo_url?: string;
  is_active?: boolean;
  is_external?: boolean;
  config?: Record<string, unknown>;
}
