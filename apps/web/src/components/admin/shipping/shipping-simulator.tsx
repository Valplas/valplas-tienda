'use client';

import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { formatKm, formatPriceCompact } from '@/lib/formatters';
import { parseNumberInput } from '@/lib/validations/shipping';
import {
  simulateShipping,
  type ShippingChannel,
  type ShippingSimulationResult
} from '@/lib/services/shipping.service';

interface ShippingSimulatorProps {
  channel: ShippingChannel;
}

export function ShippingSimulator({ channel }: ShippingSimulatorProps) {
  const [addressText, setAddressText] = useState('');
  const [subtotal, setSubtotal] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [result, setResult] = useState<ShippingSimulationResult | null>(null);
  const [loading, setLoading] = useState(false);

  const handleSimulate = async () => {
    const amount = parseNumberInput(subtotal);
    if (addressText.trim().length < 5) {
      setFieldError('Ingresá una dirección completa (calle, número y localidad)');
      return;
    }
    if (amount === null || Number.isNaN(amount) || amount < 0) {
      setFieldError('Ingresá un subtotal válido');
      return;
    }
    setFieldError(null);
    setLoading(true);
    setResult(null);
    try {
      setResult(
        await simulateShipping({ channel, addressText: addressText.trim(), subtotal: amount })
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Error al simular el envío');
    } finally {
      setLoading(false);
    }
  };

  const option = result?.option ?? null;

  return (
    <div className="space-y-3 border-t pt-4">
      <h3 className="font-medium">Probar</h3>
      <div className="grid gap-3 sm:grid-cols-[1fr_180px_auto] sm:items-end">
        <div className="space-y-2">
          <Label htmlFor={`sim-address-${channel}`}>Dirección</Label>
          <Input
            id={`sim-address-${channel}`}
            value={addressText}
            onChange={(e) => setAddressText(e.target.value)}
            placeholder="Calle 123, Localidad"
            disabled={loading}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor={`sim-subtotal-${channel}`}>Subtotal</Label>
          <Input
            id={`sim-subtotal-${channel}`}
            inputMode="decimal"
            value={subtotal}
            onChange={(e) => setSubtotal(e.target.value)}
            placeholder="$ 0"
            disabled={loading}
          />
        </div>
        <Button type="button" variant="outline" onClick={handleSimulate} disabled={loading}>
          {loading && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
          {loading ? 'Probando...' : 'Probar'}
        </Button>
      </div>
      {fieldError && <p className="text-sm text-red-500">{fieldError}</p>}
      <p className="text-xs text-muted-foreground">
        Usa la configuración guardada de este canal: los cambios sin guardar no se simulan.
      </p>

      {option && (
        <p className="rounded-md bg-muted p-3 text-sm">
          {option.distanceKm != null && <>{formatKm(option.distanceKm)} km · </>}
          <strong>{option.price === 0 ? 'Envío gratis' : formatPriceCompact(option.price)}</strong>
          {option.freeShippingFrom != null && option.price !== 0 && (
            <> (gratis desde {formatPriceCompact(option.freeShippingFrom)})</>
          )}
        </p>
      )}
      {result?.error && (
        <p className="rounded-md bg-red-50 p-3 text-sm text-red-700">
          {result.error.message} ({result.error.code})
        </p>
      )}
    </div>
  );
}
