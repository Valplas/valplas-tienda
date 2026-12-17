export interface CartItem {
  productId: string;
  quantity: number; // number of bundles
  priceListId?: string; // obligatorio al agregar; las líneas sin tier activo se descartan al leer
}

export interface CartItemWithProduct extends CartItem {
  name: string;
  slug: string;
  sku: string;
  price: number; // precio unitario del tier de la línea
  imageUrl: string | null;
  availableStock: number;
  minQuantity: number; // bundle size
  unitPrice: number; // price per individual unit
  pricePerBundle: number; // unitPrice × minQuantity
  subtotal: number; // pricePerBundle × quantity (bundles)
  presentationLabel: string; // ej. "Bulto", "Unidad"
  presentationContains: string | null; // ej. "10 cajas (1.000 unidades)"
}

export interface Cart {
  items: CartItem[];
}

export interface CartSummary {
  items: CartItemWithProduct[];
  subtotal: number;
  itemCount: number;
  totalItems: number;
}

export interface AddToCartData {
  productId: string;
  quantity: number; // number of bundles
  priceListId: string;
}

export interface UpdateCartItemData {
  quantity: number;
  priceListId?: string; // presentación de la línea a actualizar
}
