'use client';

import { useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { LoadingButton } from '@/components/ui/loading-button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select';
import { botBulkPreview, botBulkConfirm } from '@/services';
import type {
  BotBulkPreviewResult,
  BotListMapping,
  BotSkippedProduct,
  BulkPreviewFilter
} from '@/services';
import type { Category, Brand, PriceList } from '@/types';
import {
  ProductFilterPicker,
  INITIAL_PRODUCT_FILTER,
  buildProductFilter,
  validateProductFilter
} from './product-filter-picker';
import type { ProductFilterValue } from './product-filter-picker';

/** Centinela para "Sin cambios": Radix Select no admite value=''. */
const NO_CHANGE = '__no_change__';

interface PreviewSnapshot {
  result: BotBulkPreviewResult;
  mappings: BotListMapping[];
  filter: BulkPreviewFilter;
}

interface BotBulkAssignmentProps {
  categories: Category[];
  brands: Brand[];
  priceLists: PriceList[];
}

function SkippedList({ title, items }: { title: string; items: BotSkippedProduct[] }) {
  if (items.length === 0) return null;
  return (
    <div className="space-y-1">
      <p className="text-sm font-medium text-amber-600">{title}</p>
      <ul className="space-y-1 text-sm text-muted-foreground pl-4 list-disc">
        {items.map((p) => (
          <li key={p.productId}>
            <span className="font-medium text-foreground">{p.productName}</span> (quedaría con la
            lista &ldquo;{p.botPriceListName}&rdquo; en dos presentaciones)
          </li>
        ))}
      </ul>
    </div>
  );
}

export function BotBulkAssignment({ categories, brands, priceLists }: BotBulkAssignmentProps) {
  const router = useRouter();

  const [filter, setFilter] = useState<ProductFilterValue>(INITIAL_PRODUCT_FILTER);
  // webPriceListId -> botPriceListId (ausente = "Sin cambios")
  const [targets, setTargets] = useState<Record<string, string>>({});

  // La vista previa guarda la config con la que se pidió: el confirm envía exactamente eso.
  const [preview, setPreview] = useState<PreviewSnapshot | null>(null);
  // Se incrementa con cada cambio de config o nuevo pedido, para descartar respuestas viejas.
  const previewRequestId = useRef(0);
  const [isPreviewing, setIsPreviewing] = useState(false);
  const [isSkipping, setIsSkipping] = useState(false);
  const [isOverwriting, setIsOverwriting] = useState(false);

  const mappings: BotListMapping[] = useMemo(
    () =>
      priceLists
        .filter((pl) => targets[pl.id])
        .map((pl) => ({ webPriceListId: pl.id, botPriceListId: targets[pl.id] })),
    [priceLists, targets]
  );

  // Cualquier cambio de configuración invalida la vista previa.
  const changeFilter = (value: ProductFilterValue) => {
    previewRequestId.current++;
    setFilter(value);
    setPreview(null);
  };

  const changeTarget = (webId: string, value: string) => {
    previewRequestId.current++;
    setTargets((prev) => {
      const next = { ...prev };
      if (value === NO_CHANGE) delete next[webId];
      else next[webId] = value;
      return next;
    });
    setPreview(null);
  };

  const copyWebLists = () => {
    previewRequestId.current++;
    setTargets(Object.fromEntries(priceLists.map((pl) => [pl.id, pl.id])));
    setPreview(null);
  };

  const handlePreview = async () => {
    const filterError = validateProductFilter(filter);
    if (filterError) {
      toast.error(filterError);
      return;
    }

    const requestId = ++previewRequestId.current;
    const requestMappings = mappings;
    const requestFilter = buildProductFilter(filter);
    setIsPreviewing(true);
    try {
      const result = await botBulkPreview(requestMappings, requestFilter);
      if (requestId === previewRequestId.current) {
        setPreview({ result, mappings: requestMappings, filter: requestFilter });
      }
    } catch (error) {
      toast.error('Error al obtener preview', {
        description: error instanceof Error ? error.message : 'Intentá nuevamente'
      });
    } finally {
      setIsPreviewing(false);
    }
  };

  const handleConfirm = async (
    snapshot: PreviewSnapshot,
    conflictResolution: 'skip' | 'overwrite',
    setLoading: (value: boolean) => void
  ) => {
    setLoading(true);
    try {
      const result = await botBulkConfirm(snapshot.mappings, snapshot.filter, conflictResolution);
      const skipped = result.skippedProducts;
      const skippedNames = skipped.slice(0, 5).map((product) => product.productName);
      toast.success(
        `Asignadas ${result.assigned} · omitidas ${result.omitted} · productos salteados ${skipped.length}`,
        skipped.length > 0
          ? {
              description:
                skipped.length > skippedNames.length
                  ? `${skippedNames.join(', ')} y ${skipped.length - skippedNames.length} más`
                  : skippedNames.join(', ')
            }
          : undefined
      );
      setPreview(null);
      router.push('/admin/productos');
    } catch (error) {
      toast.error('Error al confirmar asignación', {
        description: error instanceof Error ? error.message : 'Intentá nuevamente'
      });
    } finally {
      setLoading(false);
    }
  };

  const isBusy = isPreviewing || isSkipping || isOverwriting;
  const overwriteSkippedIds = new Set(
    preview?.result.skippedProducts.overwrite.map((p) => p.productId)
  );

  return (
    <div className="space-y-6 max-w-2xl">
      <ProductFilterPicker
        value={filter}
        onChange={changeFilter}
        categories={categories}
        brands={brands}
      />

      <div className="space-y-3">
        <h2 className="text-base font-semibold">Listas del bot</h2>
        <p className="text-sm text-muted-foreground">
          Elegí qué lista usa el bot en las presentaciones donde la web usa cada lista. Las filas en
          &ldquo;Sin cambios&rdquo; no se tocan.
        </p>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left">
                <th className="pb-2 pr-4 font-medium text-muted-foreground">Donde la web usa…</th>
                <th className="pb-2 font-medium text-muted-foreground">…el bot usa</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {priceLists.map((pl) => (
                <tr key={pl.id}>
                  <td className="py-2 pr-4 whitespace-nowrap">
                    {pl.name} ({pl.margin}%)
                  </td>
                  <td className="py-2">
                    <Select
                      value={targets[pl.id] ?? NO_CHANGE}
                      onValueChange={(v) => changeTarget(pl.id, v)}
                    >
                      <SelectTrigger className="w-52">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={NO_CHANGE}>Sin cambios</SelectItem>
                        {priceLists.map((opt) => (
                          <SelectItem key={opt.id} value={opt.id}>
                            {opt.name} ({opt.margin}%)
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={copyWebLists}>
          Copiar listas de la web
        </Button>
      </div>

      <LoadingButton
        loading={isPreviewing}
        disabled={mappings.length === 0 || isBusy}
        onClick={handlePreview}
        className="gap-2"
      >
        Ver vista previa
      </LoadingButton>

      {preview && (
        <div className="space-y-4">
          <div className="rounded-lg border p-4 space-y-4">
            <p className="text-sm font-medium">
              Con &ldquo;Omitir conflictos&rdquo; se asignan {preview.result.toAssign.skip}{' '}
              presentaciones · con &ldquo;Sobrescribir&rdquo; se asignan{' '}
              {preview.result.toAssign.overwrite}
            </p>

            {preview.result.conflicts.length > 0 && (
              <div className="space-y-2">
                <p className="text-sm font-medium text-amber-600">
                  {preview.result.conflicts.length} presentación(es) ya tienen otra lista del bot:
                </p>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b text-left">
                        <th className="pb-2 pr-4 font-medium text-muted-foreground">Producto</th>
                        <th className="pb-2 pr-4 font-medium text-muted-foreground">Bulto</th>
                        <th className="pb-2 font-medium text-muted-foreground">Actual → nueva</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {preview.result.conflicts.map((c, i) => (
                        <tr key={`${c.productId}-${c.minQuantity}-${i}`}>
                          <td className="py-2 pr-4">
                            <span className="font-medium">{c.productName}</span>
                            {overwriteSkippedIds.has(c.productId) && (
                              <span className="block text-xs text-amber-600">
                                Sobrescribir no lo aplica: el producto se saltea
                              </span>
                            )}
                          </td>
                          <td className="py-2 pr-4 whitespace-nowrap">x{c.minQuantity}</td>
                          <td className="py-2 whitespace-nowrap">
                            &ldquo;{c.currentBotPriceListName}&rdquo; → &ldquo;
                            {c.newBotPriceListName}&rdquo;
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            <SkippedList
              title="Productos que se saltean con “Omitir conflictos”:"
              items={preview.result.skippedProducts.skip}
            />
            <SkippedList
              title="Productos que se saltean con “Sobrescribir”:"
              items={preview.result.skippedProducts.overwrite}
            />
          </div>

          <div className="flex flex-wrap gap-3">
            <LoadingButton
              variant="outline"
              loading={isSkipping}
              disabled={isBusy}
              onClick={() => handleConfirm(preview, 'skip', setIsSkipping)}
            >
              Omitir conflictos
            </LoadingButton>
            <LoadingButton
              loading={isOverwriting}
              disabled={isBusy}
              onClick={() => handleConfirm(preview, 'overwrite', setIsOverwriting)}
            >
              Sobrescribir
            </LoadingButton>
          </div>
        </div>
      )}
    </div>
  );
}
