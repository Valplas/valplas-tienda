'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Loader2, Plus, Trash2 } from 'lucide-react';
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
import { Skeleton } from '@/components/ui/skeleton';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select';
import {
  createShipment,
  getAdminPickupBranches,
  getShipmentPreview,
  type ActiveCarrier,
  type BranchSnapshot,
  type CarrierField,
  type ServiceType,
  type ShipmentPreview
} from '@/lib/services/shipments.service';

interface CreateShipmentDialogProps {
  orderId: string;
  /** Transportistas activos (entorno + admin). */
  carriers: ActiveCarrier[];
  /** CP de la dirección del pedido; si falta se pide para buscar sucursales. */
  postcode?: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: () => void;
}

interface PackageRow {
  kilos: string;
  volumeCm3: string;
}

const SERVICE_LABELS: Record<ServiceType, string> = {
  home_delivery: 'A domicilio',
  branch_pickup: 'Retiro en sucursal'
};

const isEditable = (f: CarrierField) => f.type !== 'info';

/**
 * Alta de un envío tercerizado. Sin ramas por transportista: modalidades, sucursales, cantidad
 * de bultos y campos propios (contrato, localidad, provincia...) salen de `capabilities` y de
 * `preview.fields`.
 */
export function CreateShipmentDialog({
  orderId,
  carriers,
  postcode,
  open,
  onOpenChange,
  onCreated
}: CreateShipmentDialogProps) {
  const [carrierCode, setCarrierCode] = useState<string | undefined>();
  const [requestedService, setRequestedService] = useState<ServiceType | undefined>();
  const [branchId, setBranchId] = useState<string | undefined>();
  const [preview, setPreview] = useState<ShipmentPreview | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [rows, setRows] = useState<PackageRow[]>([]);
  const [fieldValues, setFieldValues] = useState<Record<string, string>>({});
  const [postcodeInput, setPostcodeInput] = useState('');
  const [branches, setBranches] = useState<BranchSnapshot[]>([]);
  const [loadingBranches, setLoadingBranches] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [previewKey, setPreviewKey] = useState<string | null>(null);
  const requestRef = useRef(0);
  const branchesRequestRef = useRef(0);
  const rowsInitialized = useRef(false);

  const carrier = carriers.find((c) => c.code === carrierCode) ?? carriers[0];
  const capabilities = carrier?.capabilities;
  const serviceType = requestedService ?? preview?.serviceType ?? 'home_delivery';
  const selectionKey = `${carrier?.code ?? ''}|${requestedService ?? ''}|${branchId ?? ''}`;
  const effectivePostcode = (postcode || postcodeInput).trim();
  const maxPackages = capabilities?.maxPackages ?? null;
  const showBranches = !!capabilities?.pickupBranches && serviceType === 'branch_pickup';

  const resetSelection = useCallback(() => {
    setRequestedService(undefined);
    setBranchId(undefined);
    setPreview(null);
    setPreviewKey(null);
    setPreviewError(null);
    setRows([]);
    setFieldValues({});
    setPostcodeInput('');
    // Invalida una búsqueda de sucursales en curso (p. ej. del transportista anterior)
    branchesRequestRef.current++;
    setLoadingBranches(false);
    setBranches([]);
    rowsInitialized.current = false;
  }, []);

  // Reset when closing
  useEffect(() => {
    if (open) return;
    setCarrierCode(undefined);
    resetSelection();
  }, [open, resetSelection]);

  // Load preview (re-runs when carrier, service or branch changes)
  useEffect(() => {
    if (!open || !carrier) return;
    const requestId = ++requestRef.current;
    const key = `${carrier.code}|${requestedService ?? ''}|${branchId ?? ''}`;
    setLoadingPreview(true);
    setPreviewError(null);
    getShipmentPreview(orderId, { carrier: carrier.code, serviceType: requestedService, branchId })
      .then((data) => {
        if (requestId !== requestRef.current) return;
        setPreview(data);
        setPreviewKey(key);
        if (!rowsInitialized.current) {
          rowsInitialized.current = true;
          setRows(
            data.packages.map((p) => ({ kilos: String(p.kilos), volumeCm3: String(p.volumeCm3) }))
          );
        }
        // Valores sugeridos por el transportista, sin pisar lo que ya editó el admin
        setFieldValues((prev) => {
          const next = { ...prev };
          for (const f of data.fields) {
            if (isEditable(f) && next[f.key] === undefined && f.value) next[f.key] = f.value;
          }
          return next;
        });
      })
      .catch((err) => {
        if (requestId !== requestRef.current) return;
        const message = err instanceof Error ? err.message : 'Error al obtener la vista previa';
        setPreviewError(message);
        toast.error(message);
      })
      .finally(() => {
        if (requestId === requestRef.current) setLoadingPreview(false);
      });
  }, [open, orderId, carrier, requestedService, branchId]);

  const loadBranches = useCallback(
    async (cp: string) => {
      if (!carrier) return;
      const requestId = ++branchesRequestRef.current;
      setLoadingBranches(true);
      try {
        const list = await getAdminPickupBranches(carrier.code, cp);
        if (requestId !== branchesRequestRef.current) return;
        setBranches(list);
        setBranchId((current) =>
          current && list.some((b) => b.id === current) ? current : undefined
        );
      } catch (err) {
        if (requestId !== branchesRequestRef.current) return;
        setBranches([]);
        setBranchId(undefined);
        toast.error(err instanceof Error ? err.message : 'Error al obtener las sucursales');
      } finally {
        if (requestId === branchesRequestRef.current) setLoadingBranches(false);
      }
    },
    [carrier]
  );

  // Auto-load branches when pickup and the order has a postcode
  useEffect(() => {
    if (open && showBranches && postcode) {
      loadBranches(postcode);
    }
  }, [open, showBranches, postcode, loadBranches]);

  const handleCarrierChange = (value: string) => {
    setCarrierCode(value);
    resetSelection();
  };

  const handleServiceChange = (value: string) => {
    setRequestedService(value as ServiceType);
    setBranchId(undefined);
  };

  const updateRow = (index: number, field: keyof PackageRow, value: string) => {
    setRows((prev) => prev.map((r, i) => (i === index ? { ...r, [field]: value } : r)));
  };

  const editableFields = preview?.fields.filter(isEditable) ?? [];
  const infoFields = preview?.fields.filter((f) => !isEditable(f) && f.value) ?? [];
  // Los campos informativos (canal, contrato...) se calcularon con los bultos del preview: si el
  // admin los editó, el transportista los vuelve a determinar al crear.
  const rowsEdited =
    !!preview &&
    (rows.length !== preview.packages.length ||
      rows.some(
        (r, i) =>
          Number(r.kilos) !== preview.packages[i].kilos ||
          Number(r.volumeCm3) !== preview.packages[i].volumeCm3
      ));
  const fieldsValid = editableFields.every(
    (f) => !f.required || (fieldValues[f.key] ?? '').trim() !== ''
  );
  const rowsValid =
    rows.length > 0 &&
    (maxPackages === null || rows.length <= maxPackages) &&
    rows.every((r) => Number(r.kilos) > 0 && Number(r.volumeCm3) > 0);
  const canSubmit =
    !!carrier &&
    !!preview &&
    previewKey === selectionKey &&
    !previewError &&
    preview.canCreate &&
    rowsValid &&
    fieldsValid &&
    !loadingPreview &&
    (!showBranches || !!branchId);

  const handleSubmit = async () => {
    if (!canSubmit || !carrier) return;
    setSubmitting(true);
    try {
      const carrierFields = Object.fromEntries(
        editableFields
          .map((f) => [f.key, (fieldValues[f.key] ?? '').trim()] as const)
          .filter(([, v]) => v !== '')
      );
      const shipment = await createShipment(orderId, {
        carrier: carrier.code,
        service_type: serviceType,
        branch_id: serviceType === 'branch_pickup' ? branchId : undefined,
        carrier_fields: Object.keys(carrierFields).length > 0 ? carrierFields : undefined,
        packages: rows.map((r) => ({ kilos: Number(r.kilos), volume_cm3: Number(r.volumeCm3) }))
      });
      if (shipment.status === 'requesting') {
        toast.info(`${carrier.name} no respondió, se reintenta automáticamente`);
      } else {
        toast.success(`Envío ${carrier.name} creado`);
      }
      onCreated();
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Error al generar el envío');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !submitting && onOpenChange(o)}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Crear envío{carrier ? ` ${carrier.name}` : ''}</DialogTitle>
          <DialogDescription>
            Revisá los datos antes de generar el envío y la etiqueta.
          </DialogDescription>
        </DialogHeader>

        {carriers.length > 1 && (
          <div className="space-y-2">
            <Label>Transportista</Label>
            <RadioGroup
              value={carrier?.code}
              onValueChange={handleCarrierChange}
              className="flex flex-col gap-2 sm:flex-row sm:gap-6"
              disabled={submitting}
            >
              {carriers.map((c) => (
                <div key={c.code} className="flex items-center gap-2">
                  <RadioGroupItem value={c.code} id={`carrier-${c.code}`} />
                  <Label htmlFor={`carrier-${c.code}`}>{c.name}</Label>
                </div>
              ))}
            </RadioGroup>
          </div>
        )}

        {!carrier ? (
          <Alert>
            <AlertDescription>No hay transportistas activos para generar envíos.</AlertDescription>
          </Alert>
        ) : !preview && loadingPreview ? (
          <div className="space-y-3">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : preview ? (
          <div className="space-y-5">
            {previewError && (
              <Alert variant="destructive">
                <AlertDescription>{previewError}</AlertDescription>
              </Alert>
            )}
            {capabilities && capabilities.serviceTypes.length > 1 && (
              <div className="space-y-2">
                <Label>Tipo de servicio</Label>
                <RadioGroup
                  value={serviceType}
                  onValueChange={handleServiceChange}
                  className="flex flex-col gap-2 sm:flex-row sm:gap-6"
                  disabled={submitting}
                >
                  {capabilities.serviceTypes.map((t) => (
                    <div key={t} className="flex items-center gap-2">
                      <RadioGroupItem value={t} id={`svc-${t}`} />
                      <Label htmlFor={`svc-${t}`}>{SERVICE_LABELS[t]}</Label>
                    </div>
                  ))}
                </RadioGroup>
              </div>
            )}

            {showBranches && (
              <div className="space-y-2">
                {!postcode && (
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <Input
                      placeholder="Código postal"
                      value={postcodeInput}
                      onChange={(e) => {
                        setPostcodeInput(e.target.value);
                        // Invalida búsquedas en curso y la lista/selección anterior
                        branchesRequestRef.current++;
                        setLoadingBranches(false);
                        setBranches([]);
                        setBranchId(undefined);
                      }}
                      inputMode="numeric"
                    />
                    <Button
                      type="button"
                      variant="outline"
                      disabled={loadingBranches || !effectivePostcode}
                      onClick={() => loadBranches(effectivePostcode)}
                    >
                      {loadingBranches && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                      {loadingBranches ? 'Procesando...' : 'Buscar sucursales'}
                    </Button>
                  </div>
                )}
                <Label>Sucursal</Label>
                <Select value={branchId ?? ''} onValueChange={setBranchId}>
                  <SelectTrigger disabled={loadingBranches || branches.length === 0}>
                    <SelectValue
                      placeholder={
                        loadingBranches
                          ? 'Cargando sucursales...'
                          : branches.length === 0
                            ? 'Sin sucursales disponibles'
                            : 'Elegí una sucursal'
                      }
                    />
                  </SelectTrigger>
                  <SelectContent>
                    {branches.map((b) => (
                      <SelectItem key={b.id} value={b.id}>
                        {b.name} — {b.address}, {b.city}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-1">
                <Label>{maxPackages === 1 ? 'Bulto' : 'Bultos'}</Label>
                {infoFields.length > 0 && (
                  <span className="text-xs text-muted-foreground">
                    {rowsEdited
                      ? `${new Intl.ListFormat('es').format(infoFields.map((f) => f.label))}: se determinan al crear`
                      : infoFields.map((f) => `${f.label} ${f.value}`).join(' · ')}
                  </span>
                )}
              </div>
              {rows.map((row, index) => (
                <div key={index} className="flex items-end gap-2">
                  <div className="flex-1 space-y-1">
                    {index === 0 && <span className="text-xs text-muted-foreground">Kilos</span>}
                    <Input
                      type="number"
                      min="0"
                      step="0.01"
                      value={row.kilos}
                      onChange={(e) => updateRow(index, 'kilos', e.target.value)}
                    />
                  </div>
                  <div className="flex-1 space-y-1">
                    {index === 0 && (
                      <span className="text-xs text-muted-foreground">Volumen (cm³)</span>
                    )}
                    <Input
                      type="number"
                      min="0"
                      step="1"
                      value={row.volumeCm3}
                      onChange={(e) => updateRow(index, 'volumeCm3', e.target.value)}
                    />
                  </div>
                  {maxPackages !== 1 && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label="Quitar bulto"
                      disabled={rows.length <= 1}
                      onClick={() => setRows((prev) => prev.filter((_, i) => i !== index))}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  )}
                </div>
              ))}
              {(maxPackages === null || rows.length < maxPackages) && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setRows((prev) => [...prev, { kilos: '', volumeCm3: '' }])}
                >
                  <Plus className="mr-1 h-4 w-4" />
                  Agregar bulto
                </Button>
              )}
            </div>

            {editableFields.map((f) => (
              <div key={f.key} className="space-y-2">
                <Label htmlFor={`field-${f.key}`}>
                  {f.label}
                  {f.required && <span className="text-destructive"> *</span>}
                </Label>
                {f.type === 'select' && (f.options?.length ?? 0) > 0 ? (
                  <Select
                    value={fieldValues[f.key] ?? ''}
                    onValueChange={(v) => setFieldValues((prev) => ({ ...prev, [f.key]: v }))}
                  >
                    <SelectTrigger id={`field-${f.key}`}>
                      <SelectValue placeholder={`Elegí ${f.label.toLowerCase()}`} />
                    </SelectTrigger>
                    <SelectContent>
                      {f.options?.map((o) => (
                        <SelectItem key={o.value} value={o.value}>
                          {o.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <Input
                    id={`field-${f.key}`}
                    value={fieldValues[f.key] ?? ''}
                    onChange={(e) =>
                      setFieldValues((prev) => ({ ...prev, [f.key]: e.target.value }))
                    }
                    placeholder={f.label}
                  />
                )}
                {f.error && <p className="text-sm text-destructive">{f.error}</p>}
              </div>
            ))}

            {preview.warnings.length > 0 && (
              <Alert className="border-amber-300 bg-amber-50 text-amber-900">
                <AlertTriangle className="h-4 w-4 text-amber-600" />
                <AlertDescription>
                  <ul className="list-disc space-y-1 pl-4 text-amber-900">
                    {preview.warnings.map((w) => (
                      <li key={w}>{w}</li>
                    ))}
                  </ul>
                </AlertDescription>
              </Alert>
            )}

            {!preview.canCreate && preview.blockReason && (
              <Alert variant="destructive">
                <AlertDescription>{preview.blockReason}</AlertDescription>
              </Alert>
            )}
          </div>
        ) : previewError ? (
          <Alert variant="destructive">
            <AlertDescription>{previewError}</AlertDescription>
          </Alert>
        ) : null}

        <DialogFooter className="flex-col gap-2 sm:flex-row">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>
            Cancelar
          </Button>
          <Button onClick={handleSubmit} disabled={!canSubmit || submitting}>
            {submitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {submitting ? 'Procesando...' : 'Crear envío'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
