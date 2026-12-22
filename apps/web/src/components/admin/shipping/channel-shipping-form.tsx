'use client';

import { useState } from 'react';
import { Controller, useFieldArray, useForm, useWatch, type FieldPath } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Loader2, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { ApiError } from '@/lib/api';
import {
  channelShippingSchema,
  MAX_BANDS,
  formatNumberInput,
  parseIntInput,
  parseKmInput,
  parseMoneyInput,
  type ChannelShippingFormData
} from '@/lib/validations/shipping';
import {
  updateChannelShipping,
  type ChannelShippingInput,
  type ChannelShippingSettings,
  type ShippingChannel
} from '@/lib/services/shipping.service';
import type { AdminCarrier } from '@/lib/services/shipping-admin.service';
import { ShippingSimulator } from './shipping-simulator';

const CHANNEL_LABEL: Record<ShippingChannel, string> = { web: 'Web', bot: 'Bot WhatsApp' };

interface ChannelShippingFormProps {
  channel: ShippingChannel;
  settings: ChannelShippingSettings;
  /** Solo transportistas activos y no externos */
  carriers: AdminCarrier[];
  onSaved: (settings: ChannelShippingSettings) => void;
}

function toFormValues(s: ChannelShippingSettings): ChannelShippingFormData {
  return {
    isActive: s.isActive,
    pricingMode: s.pricingMode ?? 'per_km',
    carrierId: s.carrierId ?? '',
    pricePerKm: formatNumberInput(s.pricePerKm),
    maxDistanceKm: formatNumberInput(s.maxDistanceKm),
    estimatedDaysMin: formatNumberInput(s.estimatedDaysMin),
    estimatedDaysMax: formatNumberInput(s.estimatedDaysMax),
    bands: s.freeShippingBands.map((b) => ({
      maxKm: formatNumberInput(b.maxKm),
      minAmount: formatNumberInput(b.minAmount)
    }))
  };
}

function toInput(v: ChannelShippingFormData): ChannelShippingInput {
  return {
    is_active: v.isActive,
    pricing_mode: v.pricingMode,
    carrier_id: v.carrierId || null,
    price_per_km: parseMoneyInput(v.pricePerKm),
    max_distance_km: parseKmInput(v.maxDistanceKm),
    free_shipping_bands: v.bands.map((b) => ({
      max_km: Number(parseKmInput(b.maxKm)),
      min_amount: Number(parseMoneyInput(b.minAmount))
    })),
    estimated_days_min: parseIntInput(v.estimatedDaysMin),
    estimated_days_max: parseIntInput(v.estimatedDaysMax)
  };
}

const API_FIELD_MAP: Record<string, string> = {
  is_active: 'isActive',
  pricing_mode: 'pricingMode',
  carrier_id: 'carrierId',
  price_per_km: 'pricePerKm',
  max_distance_km: 'maxDistanceKm',
  estimated_days_min: 'estimatedDaysMin',
  estimated_days_max: 'estimatedDaysMax'
};

/** 'free_shipping_bands.1.max_km' → 'bands.1.maxKm'; null si no se puede mapear. */
function toFormPath(apiPath: string): FieldPath<ChannelShippingFormData> | null {
  if (API_FIELD_MAP[apiPath]) return API_FIELD_MAP[apiPath] as FieldPath<ChannelShippingFormData>;
  const m = /^free_shipping_bands\.(\d+)\.(max_km|min_amount)$/.exec(apiPath);
  if (m) {
    return `bands.${m[1]}.${m[2] === 'max_km' ? 'maxKm' : 'minAmount'}` as FieldPath<ChannelShippingFormData>;
  }
  return null;
}

/** Normaliza los detalles del 400 ({field,message}[] o {issues:[{path,message}]}). */
function extractIssues(details: unknown): { path: string; message: string }[] {
  const list = Array.isArray(details)
    ? details
    : details && typeof details === 'object' && 'issues' in details
      ? (details as { issues: unknown }).issues
      : [];
  if (!Array.isArray(list)) return [];
  return list.flatMap((d) => {
    if (!d || typeof d !== 'object') return [];
    const o = d as { field?: unknown; path?: unknown; message?: unknown };
    const path = typeof o.field === 'string' ? o.field : typeof o.path === 'string' ? o.path : '';
    return typeof o.message === 'string' ? [{ path, message: o.message }] : [];
  });
}

function FieldError({ message }: { message?: string }) {
  return message ? <p className="text-sm text-red-500">{message}</p> : null;
}

export function ChannelShippingForm({
  channel,
  settings,
  carriers,
  onSaved
}: ChannelShippingFormProps) {
  const [loading, setLoading] = useState(false);

  const {
    register,
    handleSubmit,
    control,
    reset,
    setError,
    formState: { errors }
  } = useForm<ChannelShippingFormData>({
    resolver: zodResolver(channelShippingSchema),
    defaultValues: toFormValues(settings)
  });
  const { fields, append, remove } = useFieldArray({ control, name: 'bands' });
  const pricingMode = useWatch({ control, name: 'pricingMode' });
  const perZone = channel === 'bot' && pricingMode === 'per_zone';

  const onSubmit = async (values: ChannelShippingFormData) => {
    setLoading(true);
    try {
      const saved = await updateChannelShipping(channel, toInput(values));
      onSaved(saved);
      reset(toFormValues(saved));
      toast.success(`Envío (${CHANNEL_LABEL[channel]}) guardado`);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'INVALID_CARRIER') {
        setError('carrierId', { message: 'Elegí un transportista activo y no externo' });
      } else if (err instanceof ApiError && err.code === 'VALIDATION_ERROR') {
        const unmapped: string[] = [];
        for (const issue of extractIssues(err.details)) {
          const path = toFormPath(issue.path);
          if (path) setError(path, { message: issue.message });
          else unmapped.push(issue.message);
        }
        if (unmapped.length > 0 || extractIssues(err.details).length === 0) {
          toast.error(unmapped.join('. ') || err.message);
        }
      } else {
        toast.error(err instanceof Error ? err.message : 'Error al guardar la configuración');
      }
    } finally {
      setLoading(false);
    }
  };

  const bandsError = errors.bands?.root?.message ?? errors.bands?.message;

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0">
        <CardTitle className="text-xl">
          {channel === 'bot' ? 'Envío' : 'Flete por km'} ({CHANNEL_LABEL[channel]})
        </CardTitle>
        <Controller
          control={control}
          name="isActive"
          render={({ field }) => (
            <div className="flex items-center gap-2">
              <Label htmlFor={`active-${channel}`} className="font-normal">
                Activo
              </Label>
              <Switch
                id={`active-${channel}`}
                checked={field.value}
                onCheckedChange={field.onChange}
                disabled={loading}
              />
            </div>
          )}
        />
      </CardHeader>
      <CardContent className="space-y-6">
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-6" noValidate>
          {channel === 'bot' && (
            <div className="space-y-2">
              <Label>Modo de cobro</Label>
              <Controller
                control={control}
                name="pricingMode"
                render={({ field }) => (
                  <Select value={field.value} onValueChange={field.onChange} disabled={loading}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="per_km">Por km (distancia desde el depósito)</SelectItem>
                      <SelectItem value="per_zone">Por zona (según la localidad)</SelectItem>
                    </SelectContent>
                  </Select>
                )}
              />
              {perZone && (
                <p className="text-sm text-muted-foreground">
                  El bot cobra el costo fijo de la zona de la localidad, gratis desde la compra
                  mínima de la zona. Las zonas se cargan abajo.
                </p>
              )}
              <FieldError message={errors.pricingMode?.message} />
            </div>
          )}

          <div className="space-y-2">
            <Label>Transportista</Label>
            <Controller
              control={control}
              name="carrierId"
              render={({ field }) => (
                <Select value={field.value} onValueChange={field.onChange} disabled={loading}>
                  <SelectTrigger>
                    <SelectValue placeholder="Seleccioná un transportista" />
                  </SelectTrigger>
                  <SelectContent>
                    {carriers.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            />
            <FieldError message={errors.carrierId?.message} />
          </div>

          {!perZone && (
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor={`price-${channel}`}>Precio por km ($)</Label>
                <Input
                  id={`price-${channel}`}
                  inputMode="decimal"
                  placeholder="2000"
                  disabled={loading}
                  {...register('pricePerKm')}
                />
                <FieldError message={errors.pricePerKm?.message} />
              </div>
              <div className="space-y-2">
                <Label htmlFor={`maxkm-${channel}`}>Distancia máxima (km)</Label>
                <Input
                  id={`maxkm-${channel}`}
                  inputMode="decimal"
                  placeholder="300"
                  disabled={loading}
                  {...register('maxDistanceKm')}
                />
                <FieldError message={errors.maxDistanceKm?.message} />
              </div>
            </div>
          )}

          <div className="space-y-2">
            <Label>Días estimados</Label>
            <div className="flex items-center gap-2">
              <Input
                inputMode="numeric"
                aria-label="Días estimados mínimo"
                className="w-24"
                placeholder="1"
                disabled={loading}
                {...register('estimatedDaysMin')}
              />
              <span className="text-sm text-muted-foreground">a</span>
              <Input
                inputMode="numeric"
                aria-label="Días estimados máximo"
                className="w-24"
                placeholder="3"
                disabled={loading}
                {...register('estimatedDaysMax')}
              />
            </div>
            <FieldError message={errors.estimatedDaysMin?.message} />
            <FieldError message={errors.estimatedDaysMax?.message} />
          </div>

          {!perZone && (
            <div className="space-y-3">
              <Label>Envío gratis</Label>
              {fields.map((field, index) => (
                <div key={field.id} className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm">Hasta</span>
                    <Input
                      inputMode="decimal"
                      aria-label={`Tramo ${index + 1}: hasta km`}
                      className="w-24"
                      disabled={loading}
                      {...register(`bands.${index}.maxKm` as const)}
                    />
                    <span className="text-sm">km comprando desde $</span>
                    <Input
                      inputMode="decimal"
                      aria-label={`Tramo ${index + 1}: monto mínimo`}
                      className="w-32"
                      disabled={loading}
                      {...register(`bands.${index}.minAmount` as const)}
                    />
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="h-8 w-8 text-red-600 hover:text-red-700 hover:bg-red-50"
                      aria-label={`Quitar tramo ${index + 1}`}
                      onClick={() => remove(index)}
                      disabled={loading}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                  <FieldError message={errors.bands?.[index]?.maxKm?.message} />
                  <FieldError message={errors.bands?.[index]?.minAmount?.message} />
                </div>
              ))}
              <FieldError message={bandsError} />
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => append({ maxKm: '', minAmount: '' })}
                  disabled={loading || fields.length >= MAX_BANDS}
                >
                  <Plus className="h-4 w-4 mr-1" />
                  Agregar tramo
                </Button>
                <span className="text-sm text-muted-foreground">Más lejos: siempre se cobra</span>
              </div>
            </div>
          )}

          <div className="flex justify-end">
            <Button type="submit" disabled={loading}>
              {loading && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
              {loading ? 'Guardando...' : 'Guardar'}
            </Button>
          </div>
        </form>

        {!perZone && <ShippingSimulator channel={channel} />}
      </CardContent>
    </Card>
  );
}
