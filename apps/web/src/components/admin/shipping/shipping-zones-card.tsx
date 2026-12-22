'use client';

import { useCallback, useEffect, useState } from 'react';
import { Controller, useFieldArray, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Loader2, Pencil, Plus, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle
} from '@/components/ui/sheet';
import { Switch } from '@/components/ui/switch';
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
import { ApiError } from '@/lib/api';
import { formatPriceCompact } from '@/lib/formatters';
import { ARGENTINA_PROVINCES } from '@/lib/validations/checkout';
import {
  formatNumberInput,
  parseMoneyInput,
  zoneFormSchema,
  type ZoneFormData
} from '@/lib/validations/shipping';
import {
  createShippingZone,
  deleteShippingZone,
  getShippingZones,
  matchShippingZone,
  updateShippingZone,
  type ShippingZone,
  type ShippingZoneInput,
  type ShippingZoneMatch
} from '@/lib/services/shipping.service';

const DEFAULT_PROVINCE = 'Buenos Aires';

/** Misma clave que el backend (sin tildes ni mayúsculas) para avisar repetidos antes de guardar. */
function localityKey(name: string, province: string): string {
  return `${name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()}|${province}`;
}

function toFormValues(zone: ShippingZone | null): ZoneFormData {
  return {
    name: zone?.name ?? '',
    freeShippingFrom: formatNumberInput(zone?.freeShippingFrom ?? null),
    price: formatNumberInput(zone?.price ?? null),
    isActive: zone?.isActive ?? true,
    localities: zone?.localities.map((l) => ({ name: l.name, province: l.province })) ?? []
  };
}

function toInput(values: ZoneFormData, sortOrder?: number): ShippingZoneInput {
  return {
    name: values.name.trim(),
    free_shipping_from: Number(parseMoneyInput(values.freeShippingFrom)),
    price: parseMoneyInput(values.price),
    is_active: values.isActive,
    sort_order: sortOrder,
    localities: values.localities
  };
}

function FieldError({ message }: { message?: string }) {
  return message ? <p className="text-sm text-red-500">{message}</p> : null;
}

function ProvinceSelect({
  value,
  onChange,
  disabled,
  label
}: {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  label: string;
}) {
  return (
    <Select value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger aria-label={label} className="sm:w-48">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {ARGENTINA_PROVINCES.map((p) => (
          <SelectItem key={p} value={p}>
            {p}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

// ─── Formulario de zona (dentro del Sheet) ───────────────────────────────────

interface ZoneFormProps {
  zone: ShippingZone | null;
  onSaved: (zone: ShippingZone) => void;
  onCancel: () => void;
}

function ZoneForm({ zone, onSaved, onCancel }: ZoneFormProps) {
  const [loading, setLoading] = useState(false);
  const [newLocality, setNewLocality] = useState('');
  const [newProvince, setNewProvince] = useState(DEFAULT_PROVINCE);
  const [localityError, setLocalityError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    control,
    setError,
    formState: { errors }
  } = useForm<ZoneFormData>({
    resolver: zodResolver(zoneFormSchema),
    defaultValues: toFormValues(zone)
  });
  const { fields, append, remove } = useFieldArray({ control, name: 'localities' });

  const addLocality = () => {
    const name = newLocality.trim();
    if (!name) return;
    const key = localityKey(name, newProvince);
    if (fields.some((f) => localityKey(f.name, f.province) === key)) {
      setLocalityError(`"${name}" ya está en la lista`);
      return;
    }
    append({ name, province: newProvince });
    setNewLocality('');
    setLocalityError(null);
  };

  const onSubmit = async (values: ZoneFormData) => {
    setLoading(true);
    try {
      const input = toInput(values, zone?.sortOrder);
      const saved = zone
        ? await updateShippingZone(zone.id, input)
        : await createShippingZone(input);
      toast.success(zone ? 'Zona actualizada' : 'Zona creada');
      onSaved(saved);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'ZONE_NAME_TAKEN') {
        setError('name', { message: err.message });
      } else if (
        err instanceof ApiError &&
        (err.code === 'LOCALITY_IN_OTHER_ZONE' || err.code === 'VALIDATION_ERROR')
      ) {
        const details = Array.isArray(err.details) ? err.details : [];
        const fieldMessage = details.find(
          (d): d is { message: string } =>
            !!d && typeof d === 'object' && typeof (d as { message?: unknown }).message === 'string'
        )?.message;
        setError('localities', {
          message: err.code === 'VALIDATION_ERROR' ? (fieldMessage ?? err.message) : err.message
        });
      } else {
        toast.error(err instanceof Error ? err.message : 'Error al guardar la zona');
      }
    } finally {
      setLoading(false);
    }
  };

  const localitiesError = errors.localities?.root?.message ?? errors.localities?.message;

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-5" noValidate>
      <div className="space-y-2">
        <Label htmlFor="zone-name">Nombre</Label>
        <Input id="zone-name" placeholder="Oeste 1" disabled={loading} {...register('name')} />
        <FieldError message={errors.name?.message} />
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="zone-min">Envío gratis desde ($)</Label>
          <Input
            id="zone-min"
            inputMode="decimal"
            placeholder="40.000"
            disabled={loading}
            {...register('freeShippingFrom')}
          />
          <FieldError message={errors.freeShippingFrom?.message} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="zone-price">Costo si no llega ($)</Label>
          <Input
            id="zone-price"
            inputMode="decimal"
            placeholder="Sin dato"
            disabled={loading}
            {...register('price')}
          />
          <FieldError message={errors.price?.message} />
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        Sin costo cargado, las compras por debajo del mínimo no se cotizan y el bot deriva a una
        persona.
      </p>

      <Controller
        control={control}
        name="isActive"
        render={({ field }) => (
          <div className="flex items-center gap-2">
            <Switch
              id="zone-active"
              checked={field.value}
              onCheckedChange={field.onChange}
              disabled={loading}
            />
            <Label htmlFor="zone-active" className="font-normal">
              Activa
            </Label>
          </div>
        )}
      />

      <div className="space-y-3">
        <Label htmlFor="zone-locality">Localidades</Label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input
            id="zone-locality"
            placeholder="Moreno"
            value={newLocality}
            disabled={loading}
            onChange={(e) => setNewLocality(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                addLocality();
              }
            }}
          />
          <ProvinceSelect
            value={newProvince}
            onChange={setNewProvince}
            disabled={loading}
            label="Provincia de la localidad"
          />
          <Button type="button" variant="outline" onClick={addLocality} disabled={loading}>
            <Plus className="h-4 w-4 mr-1" />
            Agregar
          </Button>
        </div>
        {newProvince === 'CABA' && (
          <p className="text-xs text-muted-foreground">
            Una localidad de CABA incluye todos los barrios porteños.
          </p>
        )}
        <p className="text-xs text-muted-foreground">
          Tildes, mayúsculas y abreviaturas como &quot;Gral.&quot; no importan. Otros nombres de la
          misma localidad se cargan como localidades extra.
        </p>
        <FieldError message={localityError ?? undefined} />
        {fields.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {fields.map((field, index) => (
              <Badge key={field.id} variant="secondary" className="gap-1 py-1 pl-2 pr-1">
                {field.name}
                {field.province !== DEFAULT_PROVINCE && (
                  <span className="text-muted-foreground">({field.province})</span>
                )}
                <button
                  type="button"
                  className="rounded-sm p-0.5 hover:bg-muted-foreground/20"
                  aria-label={`Quitar ${field.name}`}
                  onClick={() => remove(index)}
                  disabled={loading}
                >
                  <X className="h-3 w-3" />
                </button>
              </Badge>
            ))}
          </div>
        )}
        <FieldError message={localitiesError} />
      </div>

      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onCancel} disabled={loading}>
          Cancelar
        </Button>
        <Button type="submit" disabled={loading}>
          {loading && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
          {loading ? 'Guardando...' : 'Guardar'}
        </Button>
      </div>
    </form>
  );
}

// ─── Probar localidad ────────────────────────────────────────────────────────

function ZoneTester() {
  const [city, setCity] = useState('');
  const [province, setProvince] = useState(DEFAULT_PROVINCE);
  const [subtotal, setSubtotal] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [result, setResult] = useState<ShippingZoneMatch | null>(null);
  const [loading, setLoading] = useState(false);

  const handleTest = async () => {
    const amount = subtotal.trim() === '' ? 0 : parseMoneyInput(subtotal);
    if (!city.trim()) {
      setFieldError('Ingresá una localidad');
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
      setResult(await matchShippingZone({ city: city.trim(), province, subtotal: amount }));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Error al probar la localidad');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-3 rounded-md border p-4">
      <Label>Probar localidad</Label>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input
          placeholder="Localidad (ej: moreno)"
          aria-label="Localidad a probar"
          value={city}
          onChange={(e) => setCity(e.target.value)}
          disabled={loading}
        />
        <ProvinceSelect
          value={province}
          onChange={setProvince}
          disabled={loading}
          label="Provincia a probar"
        />
        <Input
          inputMode="decimal"
          placeholder="Subtotal (ej: 30.000)"
          aria-label="Subtotal a probar"
          className="sm:w-44"
          value={subtotal}
          onChange={(e) => setSubtotal(e.target.value)}
          disabled={loading}
        />
        <Button type="button" variant="outline" onClick={handleTest} disabled={loading}>
          {loading && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
          {loading ? 'Procesando...' : 'Probar'}
        </Button>
      </div>
      <FieldError message={fieldError ?? undefined} />
      {result?.match && (
        <p className="text-sm">
          Zona <strong>{result.match.zoneName}</strong> ({result.match.locality}) · envío{' '}
          <strong>
            {result.match.price === 0 ? 'gratis' : formatPriceCompact(result.match.price)}
          </strong>{' '}
          · gratis desde {formatPriceCompact(result.match.freeShippingFrom)}
        </p>
      )}
      {result?.error && <p className="text-sm text-amber-700">{result.error.message}</p>}
    </div>
  );
}

// ─── Card ────────────────────────────────────────────────────────────────────

interface ShippingZonesCardProps {
  /** El bot cobra por zona: si no, las zonas se guardan pero no se usan */
  inUse: boolean;
}

export function ShippingZonesCard({ inUse }: ShippingZonesCardProps) {
  const [zones, setZones] = useState<ShippingZone[]>([]);
  const [loading, setLoading] = useState(true);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [editing, setEditing] = useState<ShippingZone | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ShippingZone | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setZones(await getShippingZones());
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Error al cargar las zonas');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const openSheet = (zone: ShippingZone | null) => {
    setEditing(zone);
    setSheetOpen(true);
  };

  const handleSaved = () => {
    setSheetOpen(false);
    load();
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await deleteShippingZone(deleteTarget.id);
      toast.success('Zona borrada');
      setDeleteTarget(null);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Error al borrar la zona');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
        <div className="space-y-1.5">
          <CardTitle className="text-xl">Zonas de envío (Bot WhatsApp)</CardTitle>
          <CardDescription>
            Cada localidad pertenece a una sola zona. El bot reconoce la zona por la localidad de la
            dirección y, si no la encuentra, por lo que devuelve el mapa.
          </CardDescription>
          {!inUse && (
            <p className="text-sm text-amber-700">
              El bot está cobrando por km: las zonas se usan cuando el modo de cobro es &quot;Por
              zona&quot;.
            </p>
          )}
        </div>
        <Button onClick={() => openSheet(null)}>
          <Plus className="h-4 w-4 mr-2" />
          Nueva zona
        </Button>
      </CardHeader>
      <CardContent className="space-y-4">
        {loading ? (
          <div className="border rounded-md p-8 text-center text-muted-foreground">Cargando...</div>
        ) : zones.length === 0 ? (
          <div className="border rounded-md p-8 text-center text-muted-foreground">
            No hay zonas cargadas
          </div>
        ) : (
          <div className="space-y-2">
            {zones.map((zone) => (
              <div
                key={zone.id}
                className="border rounded-md p-4 flex flex-col gap-3 sm:flex-row sm:items-start"
              >
                <div className="flex-1 space-y-2">
                  <h3 className="flex items-center gap-2 font-medium">
                    {zone.name}
                    {!zone.isActive && <Badge variant="secondary">Inactiva</Badge>}
                  </h3>
                  <p className="text-sm text-muted-foreground">
                    Gratis desde {formatPriceCompact(zone.freeShippingFrom)} · Costo{' '}
                    {zone.price === null ? 'sin dato' : formatPriceCompact(zone.price)}
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {zone.localities.map((l) => (
                      <Badge key={`${l.normalizedName}|${l.province}`} variant="outline">
                        {l.name}
                        {l.province !== DEFAULT_PROVINCE && (
                          <span className="ml-1 text-muted-foreground">({l.province})</span>
                        )}
                      </Badge>
                    ))}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-8 w-8 p-0"
                    aria-label={`Editar ${zone.name}`}
                    onClick={() => openSheet(zone)}
                  >
                    <Pencil className="h-4 w-4" />
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-8 w-8 p-0 text-red-600 hover:text-red-700 hover:bg-red-50"
                    aria-label={`Borrar ${zone.name}`}
                    onClick={() => setDeleteTarget(zone)}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}

        <ZoneTester />
      </CardContent>

      <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
        <SheetContent className="overflow-y-auto sm:max-w-lg">
          <SheetHeader>
            <SheetTitle>{editing ? 'Editar zona' : 'Nueva zona'}</SheetTitle>
            <SheetDescription>
              Envío gratis desde la compra mínima; si no llega, se cobra el costo de la zona.
            </SheetDescription>
          </SheetHeader>
          <div className="mt-6">
            {sheetOpen && (
              <ZoneForm
                key={editing?.id ?? 'new'}
                zone={editing}
                onSaved={handleSaved}
                onCancel={() => setSheetOpen(false)}
              />
            )}
          </div>
        </SheetContent>
      </Sheet>

      <AlertDialog open={!!deleteTarget} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Borrar zona</AlertDialogTitle>
            <AlertDialogDescription>
              ¿Borrar <strong>{deleteTarget?.name}</strong>? Sus localidades dejan de tener envío
              por el bot. Los pedidos ya hechos conservan lo que se cobró.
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
              {deleting && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
              {deleting ? 'Borrando...' : 'Borrar'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
