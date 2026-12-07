// ============================================================================
// ENUMS
// ============================================================================

export enum UserRole {
  OWNER = 'owner',
  ADMIN = 'admin',
  DRIVER = 'driver',
  CUSTOMER = 'customer'
}

export enum OrderStatus {
  PENDING = 'pending',
  PROCESSING = 'processing',
  SHIPPED = 'shipped',
  DELIVERED = 'delivered',
  CANCELLED = 'cancelled'
}

// ============================================================================
// USER & AUTH
// ============================================================================

export interface User {
  id: string;
  email: string;
  username: string;
  phone: string;
  firstName: string;
  lastName: string;
  role: UserRole;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface LoginCredentials {
  identifier: string; // email or username
  password: string;
}

export interface RegisterData {
  email: string;
  username: string;
  password: string;
  phone: string;
  firstName: string;
  lastName: string;
}

export interface AuthSession {
  user: User;
  accessToken: string;
  refreshToken: string;
}

// ============================================================================
// ADDRESSES
// ============================================================================

export interface Address {
  id: string;
  userId: string;
  label: string; // "Casa", "Trabajo", etc.
  street: string;
  streetNumber: string;
  floor?: string;
  apartment?: string;
  city: string;
  province: string;
  postcode: string;
  latitude?: number;
  longitude?: number;
  placeId?: string; // Google Maps
  isDefault: boolean;
  /** Alguna zona de envío activa cubre el CP */
  isDeliverable?: boolean;
  createdAt: string;
  updatedAt: string;
}

// ============================================================================
// CATEGORIES & BRANDS
// ============================================================================

export interface Category {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  parentId: string | null;
  imageUrl: string | null;
  isActive: boolean;
  displayOrder: number;
  /** Solo viene para admin/owner autenticado. */
  tags?: string[];
  createdAt: string;
  updatedAt: string;
}

export interface Brand {
  id: string;
  name: string;
  slug: string;
  logoUrl: string | null;
  description: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

// ============================================================================
// PRODUCTS
// ============================================================================

export interface ProductImage {
  id: string;
  url: string;
  altText: string | null;
  displayOrder: number;
  isPrimary: boolean;
  width: number | null;
  height: number | null;
}

export type AttributeValueType = 'number' | 'text' | 'option';

/** Valor de atributo en el detalle admin (editable). */
export interface ProductAttributeAdmin {
  attributeId: string;
  key: string;
  label: string;
  valueType: AttributeValueType;
  unit: string | null;
  value: number | string;
}

/** Valor de atributo en el detalle público (solo lectura). */
export interface ProductAttributePublic {
  key: string;
  label: string;
  value: number | string;
  unit: string | null;
}

export interface AttributeDefinition {
  id: string;
  key: string;
  label: string;
  valueType: AttributeValueType;
  unit: string | null;
  options: string[] | null;
  aliases: string[];
  displayOrder: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AttributeDefinitionWithCategories extends AttributeDefinition {
  categories: Array<{ id: string; name: string }>;
}

export interface Product {
  id: string;
  sku: string;
  name: string;
  slug: string;
  description: string;
  categoryId: string;
  brandId: string;
  costPrice: number;
  price: number; // precio efectivo de venta (tier unitario o costo)
  finalPrice: number; // Con descuentos aplicados
  stock: number;
  reservedStock: number;
  availableStock: number; // stock - reservedStock
  // Unidad de venta (admin: campos planos del API)
  unitLabel?: string | null; // "paquete", "caja"
  unitContentQuantity?: number | null; // 100
  unitContentLabel?: string | null; // "bolsas"
  unit?: ProductUnit | null; // público (detalle): unidad ya armada por el API
  weight?: number | null; // kg
  width?: number | null; // cm
  length?: number | null; // cm
  height?: number | null; // cm
  origin?: string | null;
  imageUrl: string;
  images: ProductImage[]; // galería completa (admin: upload/reorder/delete usan estos ids)
  isFeatured: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string; // Soft delete
  // Relations (la API solo manda id y nombre)
  category?: Pick<Category, 'id' | 'name'> | null;
  brand?: Pick<Brand, 'id' | 'name'> | null;
  tiers?: PriceTier[]; // populated on product detail page
  /** Admin: con attributeId (editable). Público: ProductAttributePublic. */
  attributes?: Array<ProductAttributeAdmin | ProductAttributePublic>;
  /** Solo en el detalle admin. */
  tags?: string[];
}

export interface ProductFilters {
  categoryId?: string;
  brandId?: string;
  minPrice?: number;
  maxPrice?: number;
  search?: string;
  isFeatured?: boolean;
  isActive?: boolean;
}

// ============================================================================
// CART
// ============================================================================

export interface CartItem {
  productId: string;
  quantity: number; // cantidad de bultos
  priceListId?: string; // lista de precios del tier elegido (para la orden)
  minQuantity?: number; // unidades por bulto (1 si no hay tier)
  unitPrice?: number; // precio por unidad de la lista del tier
  presentationLabel?: string; // nombre de la presentación (API)
  presentationContains?: string | null; // ej. "10 cajas (1.000 unidades)"
  product?: Product; // Populated for display
}

export interface Cart {
  items: CartItem[];
  subtotal: number;
  shippingCost: number;
  total: number;
  updatedAt: string;
}

// ============================================================================
// SHIPPING
// ============================================================================

export interface ShippingZone {
  id: string;
  name: string;
  province: string;
  postcodes: string[]; // e.g., ["1000-1999", "2000-2500"]
  excludedPostcodes?: string[]; // CPs específicos excluidos
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ShippingRate {
  id: string;
  zoneId: string;
  carrierName: string; // "Valplas Express", "Andreani", etc.
  minAmount: number; // Monto mínimo del carrito
  cost: number;
  estimatedDays: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ShippingOption {
  carrierId: string;
  carrierName: string;
  cost: number;
  estimatedDays: number;
}

// ============================================================================
// ORDERS
// ============================================================================

export interface OrderItem {
  productId: string;
  productName: string;
  productSku: string;
  quantity: number;
  unitPrice: number;
  subtotal: number;
  presentationLabelSnapshot?: string | null;
}

export interface Order {
  id: string;
  orderNumber: string; // VLP-YYYYMMDD-NNNN
  userId: string;
  status: OrderStatus;
  items: OrderItem[];
  subtotal: number;
  shippingCost: number;
  total: number;
  // Shipping info
  shippingAddress: Address;
  shippingCarrier: string;
  trackingNumber?: string;
  // Payment info
  paymentMethod: string; // "mercadopago"
  paymentId?: string;
  paymentStatus?: string;
  // Timestamps
  createdAt: string;
  updatedAt: string;
  shippedAt?: string;
  deliveredAt?: string;
  cancelledAt?: string;
  // Relations
  user?: User;
}

// ============================================================================
// PAGINATION
// ============================================================================

export interface PaginationParams {
  page?: number;
  limit?: number;
  cursor?: string;
}

export interface PaginatedResponse<T> {
  data: T[];
  pagination: {
    page?: number;
    limit: number;
    total: number;
    totalPages?: number;
    cursor?: string;
    hasMore: boolean;
  };
}

// ============================================================================
// PRICE LISTS
// ============================================================================

export interface PriceList {
  id: string;
  name: string;
  margin: number; // e.g. 50.0 = 50%
  discount: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

// ============================================================================
// CATALOG — Public product types with price tiers
// ============================================================================

/** Unidad de venta tal como la expone el API público. */
export interface ProductUnit {
  label: string;
  contains: { quantity: number; of: string | null } | null;
}

export interface PriceTier {
  minQuantity: number;
  unitPrice: number;
  priceListId?: string;
  priceListName?: string;
  /** Nombre de la presentación (admin: puede ser null → se usa el fallback). */
  label?: string | null;
  /** Contenido legible, ej. "10 paquetes (1.000 bolsas)". Solo público. */
  contains?: string | null;
  description?: string;
  bundlePrice?: number;
  /** % de ahorro vs. comprar por unidad. Solo público. */
  savingsPercent?: number;
}

export interface ProductPublic {
  id: string;
  sku: string;
  name: string;
  slug: string;
  imageUrl: string | null;
  availableStock: number;
  price: number; // precio efectivo (tier unitario o costo); fallback si no hay tiers
  categoryId: string;
  brandId: string | null;
  category: { id: string; name: string } | null;
  brand: { id: string; name: string } | null;
  tiers: PriceTier[]; // ordenados por minQuantity ASC
  unit?: ProductUnit | null;
}

export interface CatalogFilters {
  search?: string;
  categoryId?: string;
  brandId?: string;
  minPrice?: number;
  maxPrice?: number;
  sortBy?: import('./filter.types').SortOption;
  page?: number;
  limit?: number;
}

// ============================================================================
// BANNERS & STORE SETTINGS
// ============================================================================

/**
 * Banner público (activo y vigente). Destino: linkProductSlug → ficha del
 * producto; si no, catálogo filtrado por linkCategoryId y/o linkBrandId;
 * ninguno → sin link. El backend ya manda null si el destino está inactivo.
 */
export interface PublicBanner {
  id: string;
  title: string;
  desktopImageUrl: string;
  desktopWidth: number;
  desktopHeight: number;
  mobileImageUrl: string | null;
  mobileWidth: number | null;
  mobileHeight: number | null;
  linkProductSlug: string | null;
  linkCategoryId: string | null;
  linkBrandId: string | null;
}

/** Banner del backoffice (incluye inactivos, vigencia y nombres del destino) */
export interface AdminBanner extends PublicBanner {
  linkCategoryName: string | null;
  linkCategoryIsActive: boolean | null;
  linkBrandName: string | null;
  linkBrandIsActive: boolean | null;
  linkProductId: string | null;
  linkProductName: string | null;
  linkProductIsActive: boolean | null;
  displayOrder: number;
  isActive: boolean;
  startsAt: string | null;
  endsAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StoreSettings {
  logoUrl: string | null;
  logoWidth: number | null;
  logoHeight: number | null;
}

// ============================================================================
// FRONTEND-SPECIFIC TYPES
// ============================================================================

export * from './toast.types';
export * from './filter.types';
export * from './cart.types';

export type StoreDeliveryDay =
  | 'monday'
  | 'tuesday'
  | 'wednesday'
  | 'thursday'
  | 'friday'
  | 'saturday'
  | 'sunday';

export type StorePaymentMethod = 'mercadopago' | 'transfer' | 'cash_on_delivery' | 'cash_pickup';

export interface StoreTransferDetails {
  alias: string | null;
  cbu: string | null;
  holder: string | null;
  bank: string | null;
}

export interface StoreInfo {
  businessHours: string | null;
  deliveryDays: StoreDeliveryDay[] | null;
  deliveryZones: string[] | null;
  minimumOrder: number | null;
  freeShippingFrom: number | null;
  paymentMethods: StorePaymentMethod[] | null;
  transferDetails: StoreTransferDetails | null;
  pickupAddress: string | null;
  priceListUrl: string | null;
  contactPhone: string | null;
  contactEmail: string | null;
  additionalInfo: string | null;
  updatedAt: string | null;
}

/** Body del PUT /settings/store-info (snake_case, el backend lo espera así). */
export interface StoreInfoPayload {
  business_hours: string | null;
  delivery_days: StoreDeliveryDay[] | null;
  delivery_zones: string[] | null;
  minimum_order: number | null;
  free_shipping_from: number | null;
  payment_methods: StorePaymentMethod[] | null;
  transfer_alias: string | null;
  transfer_cbu: string | null;
  transfer_holder: string | null;
  transfer_bank: string | null;
  pickup_address: string | null;
  price_list_url: string | null;
  contact_phone: string | null;
  contact_email: string | null;
  additional_info: string | null;
}
