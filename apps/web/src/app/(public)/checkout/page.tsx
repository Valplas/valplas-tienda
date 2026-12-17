/**
 * Checkout Page
 * /checkout
 */

import { Metadata } from 'next';
import { CheckoutPage } from '@/components/checkout/checkout-page';
import { getStoreSettings } from '@/lib/services/settings.service';

export const metadata: Metadata = {
  title: 'Checkout',
  description: 'Finalizá tu compra de forma rápida y segura'
};

export default async function CheckoutPageRoute() {
  // Auth y direcciones se resuelven en el cliente (useAuthStore + API).
  // El teléfono de contacto es público: se usa para ofrecer ayuda si el envío falla.
  const settings = await getStoreSettings();
  return <CheckoutPage contactPhone={settings.contactPhone} />;
}
