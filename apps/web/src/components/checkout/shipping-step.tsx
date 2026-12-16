/**
 * Shipping Step Component
 * Step 2: cotización del envío por km para la dirección elegida.
 * Cada error de cotización muestra el mensaje del API y permite volver a editar la dirección.
 */

'use client';

import { useState, useEffect, useCallback } from 'react';
import { ShippingOption } from '@/types';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Label } from '@/components/ui/label';
import { buildWhatsappLink, formatEstimatedDays, formatKm, formatPrice } from '@/lib/formatters';
import { Loader2, Truck } from 'lucide-react';
import {
  quoteShippingForAddress,
  type ShippingQuoteError,
  type ShippingQuoteOption
} from '@/lib/services/shipping.service';

interface ShippingStepProps {
  addressId: string;
  cartTotal: number;
  /** Teléfono de contacto del negocio (público); si es válido se ofrece ayuda por WhatsApp. */
  contactPhone?: string | null;
  onNext: (option: ShippingOption) => void;
  /** Vuelve al paso de dirección para editarla. */
  onBack: () => void;
}

function toShippingOption(option: ShippingQuoteOption): ShippingOption {
  return {
    carrierId: option.carrierId,
    carrierName: option.carrierName,
    cost: option.price,
    distanceKm: option.distanceKm,
    estimatedDaysMin: option.estimatedDaysMin,
    estimatedDaysMax: option.estimatedDaysMax
  };
}

export function ShippingStep({
  addressId,
  cartTotal,
  contactPhone,
  onNext,
  onBack
}: ShippingStepProps) {
  const [option, setOption] = useState<ShippingQuoteOption | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ShippingQuoteError | null>(null);

  const loadQuote = useCallback(async () => {
    setLoading(true);
    setError(null);
    setOption(null);

    try {
      const result = await quoteShippingForAddress({ addressId, cartTotal });
      if (result.error) {
        setError(result.error);
      } else if (result.options.length > 0) {
        setOption(result.options[0]);
      } else {
        setError({
          code: 'SHIPPING_UNAVAILABLE',
          message: 'No pudimos calcular el envío. Probá de nuevo en unos minutos.'
        });
      }
    } catch (err) {
      setError({
        code: 'SHIPPING_UNAVAILABLE',
        message:
          err instanceof Error && err.message
            ? err.message
            : 'No pudimos calcular el envío. Probá de nuevo en unos minutos.'
      });
    } finally {
      setLoading(false);
    }
  }, [addressId, cartTotal]);

  useEffect(() => {
    loadQuote();
  }, [loadQuote]);

  const handleNext = () => {
    if (option && !error) onNext(toShippingOption(option));
  };

  const whatsappLink = buildWhatsappLink(contactPhone);
  const daysText = option
    ? formatEstimatedDays(option.estimatedDaysMin, option.estimatedDaysMax)
    : null;
  const showFreeShippingHint =
    option != null && option.freeShippingFrom != null && option.price > 0;

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold mb-2">Método de envío</h2>
        <p className="text-muted-foreground text-sm">Calculamos el envío según tu dirección</p>
      </div>

      {loading && (
        <div className="flex items-center justify-center py-12">
          <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
        </div>
      )}

      {error && !loading && (
        <Card className="border-destructive">
          <CardContent className="p-4 sm:p-6 text-center space-y-4">
            <p className="text-destructive font-medium">{error.message}</p>
            <div className="flex flex-col gap-2 sm:flex-row sm:justify-center">
              <Button type="button" variant="outline" onClick={onBack}>
                Editar dirección
              </Button>
            </div>
            {whatsappLink && contactPhone && (
              <p className="text-sm text-muted-foreground">
                ¿Necesitás ayuda?{' '}
                <a
                  href={whatsappLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-medium text-primary underline underline-offset-2"
                >
                  Escribinos al {contactPhone.trim()}
                </a>
              </p>
            )}
          </CardContent>
        </Card>
      )}

      {!loading && !error && option && (
        <RadioGroup value={option.carrierId}>
          <div className="flex items-start space-x-3">
            <RadioGroupItem value={option.carrierId} id={option.carrierId} className="mt-4" />
            <Label htmlFor={option.carrierId} className="flex-1 cursor-pointer">
              <Card className="border-primary">
                <CardContent className="p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-3">
                      <div className="p-2 rounded-full bg-primary/10">
                        <Truck className="h-5 w-5 text-primary" />
                      </div>
                      <div>
                        <div className="font-medium">{option.carrierName}</div>
                        <div className="text-sm text-muted-foreground mt-1">
                          {[
                            option.distanceKm != null ? `${formatKm(option.distanceKm)} km` : null,
                            daysText
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </div>
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      {option.price === 0 ? (
                        <div className="font-semibold text-green-600">Gratis</div>
                      ) : (
                        <div className="font-semibold">{formatPrice(option.price)}</div>
                      )}
                    </div>
                  </div>
                  {showFreeShippingHint && option.freeShippingFrom != null && (
                    <p className="text-sm text-muted-foreground mt-3">
                      Envío gratis comprando desde {formatPrice(option.freeShippingFrom)}: te faltan{' '}
                      {formatPrice(option.freeShippingFrom - cartTotal)}
                    </p>
                  )}
                </CardContent>
              </Card>
            </Label>
          </div>
        </RadioGroup>
      )}

      {!loading && !error && option && option.price === 0 && (
        <div className="text-sm text-green-600 bg-green-50 border border-green-200 rounded-lg p-3 text-center">
          ¡Tu pedido califica para envío gratis!
        </div>
      )}

      <div className="flex justify-between pt-4">
        <Button type="button" variant="outline" onClick={onBack}>
          Volver
        </Button>
        <Button type="button" onClick={handleNext} disabled={!option || !!error || loading}>
          Continuar
        </Button>
      </div>
    </div>
  );
}
