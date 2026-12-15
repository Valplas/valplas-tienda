export interface ProductPriceTier {
  id: string;
  productId: string;
  priceListId: string;
  priceListName: string;
  /** Lista web activa = is_active y sin borrar. */
  priceListActive: boolean;
  minQuantity: number;
  label: string | null;
  /** null si la lista web no está activa. */
  unitPrice: number | null;
  botPriceListId: string | null;
  botPriceListName: string | null;
  botPriceListActive: boolean | null;
  /** null si no hay lista del bot o no está activa. */
  botUnitPrice: number | null;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProductPriceTierInput {
  priceListId: string;
  minQuantity: number;
  /** Nombre de la presentación (ej. "Bulto"). Opcional. */
  label?: string | null;
  /** Solo lo lee el PUT del producto: UUID = asigna, null = el bot no la vende, ausente = conserva. La masiva web lo ignora. */
  botPriceListId?: string | null;
}

export interface BulkAssignFilter {
  all?: boolean;
  categoryId?: string;
  brandId?: string;
}

export interface BulkPreviewRequest {
  tiers: ProductPriceTierInput[];
  filter: BulkAssignFilter;
}

export interface BulkConflict {
  productId: string;
  productName: string;
  minQuantity: number;
  existingPriceListName: string;
  newPriceListName: string;
}

export interface BulkPreviewResult {
  toAssign: { productId: string; productName: string }[];
  conflicts: BulkConflict[];
}

export interface BulkConfirmRequest {
  tiers: ProductPriceTierInput[];
  filter: BulkAssignFilter;
  conflictResolution: 'skip' | 'overwrite';
}

export interface BulkConfirmResult {
  assigned: number;
  skipped: number;
}

export interface BotBulkMapping {
  webPriceListId: string;
  botPriceListId: string;
}

export interface BotBulkPreviewRequest {
  mappings: BotBulkMapping[];
  filter: BulkAssignFilter;
}

export interface BotBulkConfirmRequest extends BotBulkPreviewRequest {
  conflictResolution: 'skip' | 'overwrite';
}

export interface BotBulkSkippedProduct {
  productId: string;
  productName: string;
  botPriceListName: string;
}

export interface BotBulkConflict {
  productId: string;
  productName: string;
  minQuantity: number;
  currentBotPriceListName: string;
  newBotPriceListName: string;
}

export interface BotBulkPreviewResult {
  /** Presentaciones que se asignarían con cada opción de conflicto. */
  toAssign: { skip: number; overwrite: number };
  conflicts: BotBulkConflict[];
  skippedProducts: { skip: BotBulkSkippedProduct[]; overwrite: BotBulkSkippedProduct[] };
}

export interface BotBulkConfirmResult {
  assigned: number;
  omitted: number;
  skippedProducts: BotBulkSkippedProduct[];
}
