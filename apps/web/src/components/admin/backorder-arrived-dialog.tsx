'use client';

import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { markBackorderArrived } from '@/lib/services/orders.service';

export interface BackorderTarget {
  orderId: string;
  orderNumber?: string;
  productId: string;
  productName: string;
  /** Unidades a reponer */
  units: number;
}

interface BackorderArrivedDialogProps {
  target: BackorderTarget | null;
  onOpenChange: (open: boolean) => void;
  onArrived: () => void;
}

/**
 * "Llegó": confirma que entró la mercadería de un faltante. Las unidades que entraron se suman
 * al stock y las del faltante se asignan al pedido (reserva o descuento según el pago).
 */
export function BackorderArrivedDialog({
  target,
  onOpenChange,
  onArrived
}: BackorderArrivedDialogProps) {
  const [submitting, setSubmitting] = useState(false);

  const handleConfirm = async (receivedUnits: number) => {
    if (!target) return;
    setSubmitting(true);
    try {
      await markBackorderArrived(target.orderId, target.productId, receivedUnits);
      toast.success(`Faltante de ${target.productName} repuesto`);
      onOpenChange(false);
      onArrived();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'No se pudo marcar como llegado');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={target !== null} onOpenChange={(open) => !submitting && onOpenChange(open)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Llegó el faltante</DialogTitle>
          <DialogDescription>
            {target && (
              <>
                Se asignan <strong>{target.units} u.</strong> de{' '}
                <strong>{target.productName}</strong>
                {target.orderNumber ? ` al pedido ${target.orderNumber}` : ' a este pedido'}.
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        {target && (
          // key: cada faltante arranca con su propio valor por defecto
          <ArrivedForm
            key={`${target.orderId}:${target.productId}`}
            defaultUnits={target.units}
            submitting={submitting}
            onCancel={() => onOpenChange(false)}
            onConfirm={handleConfirm}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function ArrivedForm({
  defaultUnits,
  submitting,
  onCancel,
  onConfirm
}: {
  defaultUnits: number;
  submitting: boolean;
  onCancel: () => void;
  onConfirm: (receivedUnits: number) => void;
}) {
  const [received, setReceived] = useState(String(defaultUnits));
  const receivedUnits = Number(received);
  const isValid = received.trim() !== '' && Number.isInteger(receivedUnits) && receivedUnits >= 0;

  return (
    <>
      <div className="space-y-2">
        <Label htmlFor="backorder-received">Unidades que entraron (se suman al stock)</Label>
        <Input
          id="backorder-received"
          type="number"
          inputMode="numeric"
          min={0}
          step={1}
          value={received}
          onChange={(event) => setReceived(event.target.value)}
          disabled={submitting}
        />
        <p className="text-xs text-muted-foreground">
          Si ya cargaste ese stock desde el producto, poné 0.
        </p>
      </div>

      <DialogFooter className="flex-col gap-2 sm:flex-row">
        <Button variant="outline" onClick={onCancel} disabled={submitting}>
          Cancelar
        </Button>
        <Button onClick={() => onConfirm(receivedUnits)} disabled={submitting || !isValid}>
          {submitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {submitting ? 'Procesando...' : 'Confirmar'}
        </Button>
      </DialogFooter>
    </>
  );
}
