'use client';

import { useCallback, useEffect, useState } from 'react';
import { Loader2, PlugZap } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import {
  getShipmentIntegrations,
  setShipmentIntegrationEnabled,
  type ShipmentIntegration
} from '@/lib/services/shipments.service';

interface ShipmentIntegrationsCardProps {
  /** Se llama tras cambiar un switch (el listado de transportistas usa la misma columna). */
  onChanged?: () => void;
}

const ENV_LABELS: Record<string, string> = {
  disabled: 'Apagado por entorno',
  mock: 'Simulador',
  qa: 'Test',
  test: 'Test',
  prod: 'Producción'
};

function envBadge(i: ShipmentIntegration) {
  const mode = i.envMode ?? 'disabled';
  const label = ENV_LABELS[mode] ?? mode;
  const variant = !i.envEnabled ? 'secondary' : mode === 'prod' ? 'default' : 'outline';
  return <Badge variant={variant}>{label}</Badge>;
}

function stateText(i: ShipmentIntegration): string {
  if (i.active) return 'Habilitado: se pueden generar envíos';
  if (i.reason === 'env_disabled') {
    return `Apagado por variable de entorno (${i.envKey ?? 'modo'}): no se puede encender desde acá`;
  }
  return 'Deshabilitado: no se generan envíos nuevos; los activos siguen con su seguimiento';
}

/**
 * Prender/apagar transportistas integrados. Jerarquía: la variable de entorno manda; el switch
 * del admin solo puede apagar lo que el entorno deja encendido.
 */
export function ShipmentIntegrationsCard({ onChanged }: ShipmentIntegrationsCardProps) {
  const [integrations, setIntegrations] = useState<ShipmentIntegration[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [savingCode, setSavingCode] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoadError(false);
    try {
      setIntegrations(await getShipmentIntegrations());
    } catch {
      setLoadError(true);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handleToggle = async (integration: ShipmentIntegration, enabled: boolean) => {
    setSavingCode(integration.code);
    try {
      const updated = await setShipmentIntegrationEnabled(integration.code, enabled);
      setIntegrations(
        (prev) =>
          prev?.map((i) =>
            i.code === updated.code ? { ...updated, activeShipments: i.activeShipments } : i
          ) ?? null
      );
      toast.success(`${integration.name} ${enabled ? 'habilitado' : 'deshabilitado'}`);
      onChanged?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Error al cambiar la integración');
    } finally {
      setSavingCode(null);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <PlugZap className="h-5 w-5" />
          Integraciones de envío
        </CardTitle>
        <CardDescription>
          Transportistas con generación de envíos y seguimiento automáticos. La configuración del
          servidor manda sobre este switch.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {integrations === null && !loadError ? (
          <p className="text-sm text-muted-foreground">Cargando...</p>
        ) : loadError ? (
          <p className="text-sm text-destructive">No se pudieron cargar las integraciones.</p>
        ) : integrations?.length === 0 ? (
          <p className="text-sm text-muted-foreground">No hay transportistas integrados.</p>
        ) : (
          integrations?.map((i) => {
            const saving = savingCode === i.code;
            const switchId = `integration-${i.code}`;
            return (
              <div
                key={i.code}
                className="flex flex-col gap-3 rounded-md border p-4 sm:flex-row sm:items-center"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <label htmlFor={switchId} className="font-medium">
                      {i.name}
                    </label>
                    {envBadge(i)}
                    {i.activeShipments > 0 && (
                      <Badge variant="outline">
                        {i.activeShipments} envío{i.activeShipments === 1 ? '' : 's'} activo
                        {i.activeShipments === 1 ? '' : 's'}
                      </Badge>
                    )}
                  </div>
                  <p className="text-sm text-muted-foreground">{stateText(i)}</p>
                </div>
                <div className="flex items-center gap-2">
                  {saving && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
                  <Switch
                    id={switchId}
                    checked={i.envEnabled && i.adminEnabled}
                    disabled={saving || !i.envEnabled}
                    onCheckedChange={(checked) => handleToggle(i, checked)}
                    aria-label={`${i.adminEnabled ? 'Deshabilitar' : 'Habilitar'} ${i.name}`}
                  />
                </div>
              </div>
            );
          })
        )}
      </CardContent>
    </Card>
  );
}
