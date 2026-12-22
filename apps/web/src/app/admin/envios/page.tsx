'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import { useRequireAuth } from '@/hooks/use-require-auth';
import { UserRole } from '@/types';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle
} from '@/components/ui/sheet';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { toast } from 'sonner';
import {
  getCarriersAdmin,
  createCarrier,
  updateCarrier,
  deleteCarrier,
  getShippingSettings,
  type AdminCarrier,
  type ChannelShippingSettings,
  type DepotSettings,
  type ShippingChannel
} from '@/services';
import { CarrierForm } from '@/components/admin/carrier-form';
import { DepotCard } from '@/components/admin/shipping/depot-card';
import { ChannelShippingForm } from '@/components/admin/shipping/channel-shipping-form';
import { ShipmentIntegrationsCard } from '@/components/admin/shipping/shipment-integrations-card';
import { ShippingZonesCard } from '@/components/admin/shipping/shipping-zones-card';
import { CarrierFormData } from '@/lib/validations/shipping';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from '@/components/ui/alert-dialog';

const PAGE_LIMIT = 100;

export default function EnviosPage() {
  const { user, isLoading: authLoading } = useRequireAuth({
    allowedRoles: [UserRole.OWNER, UserRole.ADMIN]
  });

  // Data
  const [depot, setDepot] = useState<DepotSettings | null>(null);
  const [channels, setChannels] = useState<Record<ShippingChannel, ChannelShippingSettings> | null>(
    null
  );
  const [carriers, setCarriers] = useState<AdminCarrier[]>([]);
  const [loading, setLoading] = useState(true);

  // Carrier sheet
  const [selectedCarrier, setSelectedCarrier] = useState<AdminCarrier | null>(null);
  const [carrierSheetOpen, setCarrierSheetOpen] = useState(false);
  const [carrierSaving, setCarrierSaving] = useState(false);

  // Delete
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string } | null>(null);
  const [deleting, setDeleting] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      // Recursos independientes → Promise.all permitido
      const [settings, c] = await Promise.all([
        getShippingSettings(),
        getCarriersAdmin({ limit: PAGE_LIMIT })
      ]);
      setDepot(settings.depot);
      setChannels(settings.channels);
      setCarriers(c.carriers);
    } catch {
      toast.error('Error al cargar datos de envío');
    } finally {
      setLoading(false);
    }
  }, []);

  const reloadCarriers = useCallback(async () => {
    const c = await getCarriersAdmin({ limit: PAGE_LIMIT });
    setCarriers(c.carriers);
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  // Solo los transportistas activos y no externos pueden cobrar flete por km
  const channelCarriers = useMemo(
    () => carriers.filter((c) => c.isActive && !c.isExternal),
    [carriers]
  );

  const handleCarrierSubmit = async (data: CarrierFormData) => {
    setCarrierSaving(true);
    try {
      const body = {
        name: data.name,
        code: data.code,
        logo_url: data.logoUrl || undefined,
        is_active: data.isActive,
        is_external: data.isExternal
      };
      if (selectedCarrier) {
        await updateCarrier(selectedCarrier.id, body);
        toast.success('Carrier actualizado');
      } else {
        await createCarrier(body);
        toast.success('Carrier creado');
      }
      setCarrierSheetOpen(false);
      await reloadCarriers();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Error al guardar carrier');
    } finally {
      setCarrierSaving(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await deleteCarrier(deleteTarget.id);
      toast.success('Eliminado correctamente');
      setDeleteTarget(null);
      await reloadCarriers();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Error al eliminar');
    } finally {
      setDeleting(false);
    }
  };

  if (authLoading || !user) return null;

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Envíos</h1>
        <p className="text-muted-foreground mt-2">
          Configurá el depósito, el cobro de envío de cada canal (por km, o por zona en el bot) y
          los transportistas
        </p>
      </div>

      {loading || !depot || !channels ? (
        <div className="border rounded-md p-8 text-center text-muted-foreground">Cargando...</div>
      ) : (
        <>
          <DepotCard depot={depot} onSaved={setDepot} />

          <Tabs defaultValue="web" className="space-y-6">
            <TabsList>
              <TabsTrigger value="web">Web</TabsTrigger>
              <TabsTrigger value="bot">Bot WhatsApp</TabsTrigger>
            </TabsList>
            {(['web', 'bot'] as const).map((channel) => (
              <TabsContent key={channel} value={channel} className="space-y-6">
                <ChannelShippingForm
                  channel={channel}
                  settings={channels[channel]}
                  carriers={channelCarriers}
                  onSaved={(saved) => setChannels((prev) => prev && { ...prev, [channel]: saved })}
                />
                {channel === 'bot' && (
                  <ShippingZonesCard inUse={channels.bot.pricingMode === 'per_zone'} />
                )}
              </TabsContent>
            ))}
          </Tabs>
        </>
      )}

      {/* ── Integraciones (Andreani, Correo Argentino...): entorno > switch del admin ── */}
      <ShipmentIntegrationsCard onChanged={reloadCarriers} />

      {/* ── Transportistas ── */}
      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-xl font-semibold">Transportistas</h2>
          <Button
            onClick={() => {
              setSelectedCarrier(null);
              setCarrierSheetOpen(true);
            }}
          >
            <Plus className="h-4 w-4 mr-2" />
            Nuevo Carrier
          </Button>
        </div>

        <div className="space-y-2">
          {loading ? (
            <div className="border rounded-md p-8 text-center text-muted-foreground">
              Cargando...
            </div>
          ) : carriers.length === 0 ? (
            <div className="border rounded-md p-8 text-center text-muted-foreground">
              No hay carriers configurados
            </div>
          ) : (
            carriers.map((c) => (
              <div key={c.id} className="border rounded-md flex items-center gap-4 p-4">
                <div className="flex-1">
                  <h3 className="flex items-center gap-2 font-medium">
                    {c.name}
                    {c.isExternal && <Badge variant="outline">Externo</Badge>}
                  </h3>
                  <p className="text-sm text-muted-foreground">{c.code}</p>
                </div>
                <Badge variant={c.isActive ? 'default' : 'secondary'}>
                  {c.isActive ? 'Activo' : 'Inactivo'}
                </Badge>
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-8 w-8 p-0"
                    onClick={() => {
                      setSelectedCarrier(c);
                      setCarrierSheetOpen(true);
                    }}
                  >
                    <Pencil className="h-4 w-4" />
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-8 w-8 p-0 text-red-600 hover:text-red-700 hover:bg-red-50"
                    onClick={() => setDeleteTarget({ id: c.id, name: c.name })}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            ))
          )}
        </div>
      </section>

      {/* Carrier Sheet */}
      <Sheet open={carrierSheetOpen} onOpenChange={setCarrierSheetOpen}>
        <SheetContent className="overflow-y-auto">
          <SheetHeader>
            <SheetTitle>{selectedCarrier ? 'Editar Carrier' : 'Nuevo Carrier'}</SheetTitle>
            <SheetDescription>Configurá el transportista</SheetDescription>
          </SheetHeader>
          <div className="mt-6">
            <CarrierForm
              carrier={selectedCarrier || undefined}
              onSubmit={handleCarrierSubmit}
              onCancel={() => setCarrierSheetOpen(false)}
              isLoading={carrierSaving}
            />
          </div>
        </SheetContent>
      </Sheet>

      {/* Delete Confirmation */}
      <AlertDialog open={!!deleteTarget} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Confirmar eliminación</AlertDialogTitle>
            <AlertDialogDescription>
              ¿Eliminar <strong>{deleteTarget?.name}</strong>? Esta acción no se puede deshacer.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                confirmDelete();
              }}
              disabled={deleting}
              className="bg-red-600 hover:bg-red-700"
            >
              {deleting ? 'Eliminando...' : 'Eliminar'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
