'use client';

import { useState } from 'react';
import { CheckCircle2, AlertTriangle, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ApiError } from '@/lib/api';
import { updateDepot, type DepotSettings } from '@/lib/services/shipping.service';

interface DepotCardProps {
  depot: DepotSettings;
  onSaved: (depot: DepotSettings) => void;
}

export function DepotCard({ depot, onSaved }: DepotCardProps) {
  const [address, setAddress] = useState(depot.address ?? '');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleSave = async () => {
    const trimmed = address.trim();
    if (trimmed.length < 5) {
      setError('Ingresá la dirección completa del depósito');
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const saved = await updateDepot(trimmed);
      onSaved(saved);
      setAddress(saved.address ?? trimmed);
      toast.success('Depósito guardado');
    } catch (err) {
      if (err instanceof ApiError && err.code === 'DEPOT_NOT_LOCATED') {
        setError('No pudimos ubicar esta dirección en el mapa. Revisá calle, número y localidad.');
      } else {
        toast.error(err instanceof Error ? err.message : 'Error al guardar el depósito');
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-xl">Depósito</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="space-y-2">
          <Label htmlFor="depot-address">Dirección</Label>
          <Input
            id="depot-address"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            placeholder="Calle, número y localidad"
            disabled={loading}
            aria-invalid={!!error}
          />
          {error && <p className="text-sm text-red-500">{error}</p>}
        </div>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          {depot.located ? (
            <p className="flex items-center gap-1.5 text-sm text-green-700">
              <CheckCircle2 className="h-4 w-4" />
              Ubicado en el mapa
            </p>
          ) : (
            <p className="flex items-center gap-1.5 text-sm text-amber-700">
              <AlertTriangle className="h-4 w-4" />
              Sin ubicar
            </p>
          )}
          <Button type="button" onClick={handleSave} disabled={loading}>
            {loading && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
            {loading ? 'Guardando...' : 'Guardar'}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
