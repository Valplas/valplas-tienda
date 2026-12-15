'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Plus, Trash2 } from 'lucide-react';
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
import { bulkPreviewTiers, bulkConfirmTiers } from '@/services';
import type { BulkTierInput, BulkPreviewResult } from '@/services';
import type { Category, Brand, PriceList } from '@/types';
import {
  ProductFilterPicker,
  INITIAL_PRODUCT_FILTER,
  buildProductFilter,
  validateProductFilter
} from './product-filter-picker';
import type { ProductFilterValue } from './product-filter-picker';

type Step = 'configure' | 'preview';

interface TierRow {
  priceListId: string;
  minQuantity: number;
}

interface WebBulkAssignmentProps {
  categories: Category[];
  brands: Brand[];
  priceLists: PriceList[];
}

export function WebBulkAssignment({ categories, brands, priceLists }: WebBulkAssignmentProps) {
  const router = useRouter();

  const [filter, setFilter] = useState<ProductFilterValue>(INITIAL_PRODUCT_FILTER);
  const [rows, setRows] = useState<TierRow[]>([{ priceListId: '', minQuantity: 1 }]);

  const [step, setStep] = useState<Step>('configure');
  const [preview, setPreview] = useState<BulkPreviewResult | null>(null);
  const [isPreviewing, setIsPreviewing] = useState(false);
  const [isConfirming, setIsConfirming] = useState(false);

  const addRow = () => {
    setRows((prev) => [...prev, { priceListId: '', minQuantity: 2 }]);
  };

  const removeRow = (index: number) => {
    setRows((prev) => prev.filter((_, i) => i !== index));
  };

  const updateRow = (index: number, patch: Partial<TierRow>) => {
    setRows((prev) => prev.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  };

  const validateRows = (): string | null => {
    const hasUnit = rows.some((r) => r.minQuantity === 1);
    if (!hasUnit) return 'Debe incluir un tier con cantidad mínima 1 (unidad)';
    if (rows.some((r) => !r.priceListId)) return 'Todos los tiers deben tener una lista de precios';
    const quantities = rows.map((r) => r.minQuantity);
    if (new Set(quantities).size !== quantities.length)
      return 'No puede haber dos tiers con la misma cantidad mínima';
    return null;
  };

  const handlePreview = async () => {
    const error = validateRows();
    if (error) {
      toast.error(error);
      return;
    }
    const filterError = validateProductFilter(filter);
    if (filterError) {
      toast.error(filterError);
      return;
    }

    setIsPreviewing(true);
    try {
      const tiers: BulkTierInput[] = rows.map((r) => ({
        priceListId: r.priceListId,
        minQuantity: r.minQuantity
      }));
      const result = await bulkPreviewTiers(tiers, buildProductFilter(filter));
      setPreview(result);
      setStep('preview');
    } catch (error) {
      toast.error('Error al obtener preview', {
        description: error instanceof Error ? error.message : 'Intentá nuevamente'
      });
    } finally {
      setIsPreviewing(false);
    }
  };

  const handleConfirm = async (conflictResolution: 'skip' | 'overwrite') => {
    const tiers: BulkTierInput[] = rows.map((r) => ({
      priceListId: r.priceListId,
      minQuantity: r.minQuantity
    }));

    setIsConfirming(true);
    try {
      const result = await bulkConfirmTiers(tiers, buildProductFilter(filter), conflictResolution);
      toast.success('Tiers asignados correctamente', {
        description: [
          result.assigned > 0 && `${result.assigned} asignados`,
          result.overwritten > 0 && `${result.overwritten} sobreescritos`,
          result.skipped > 0 && `${result.skipped} omitidos`
        ]
          .filter(Boolean)
          .join(', ')
      });
      router.push('/admin/productos');
    } catch (error) {
      toast.error('Error al confirmar asignación', {
        description: error instanceof Error ? error.message : 'Intentá nuevamente'
      });
    } finally {
      setIsConfirming(false);
    }
  };

  if (step === 'configure') {
    return (
      <div className="space-y-6 max-w-2xl">
        <ProductFilterPicker
          value={filter}
          onChange={setFilter}
          categories={categories}
          brands={brands}
        />

        {/* Tiers table */}
        <div className="space-y-3">
          <h2 className="text-base font-semibold">Tiers a asignar</h2>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left">
                <th className="pb-2 pr-4 font-medium text-muted-foreground">Bulto (cant. mín.)</th>
                <th className="pb-2 pr-4 font-medium text-muted-foreground">Lista de precios</th>
                <th className="pb-2 font-medium text-muted-foreground"></th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {rows.map((row, index) => {
                const isUnit = row.minQuantity === 1;
                return (
                  <tr key={index}>
                    <td className="py-2 pr-4">
                      {isUnit ? (
                        <span className="text-muted-foreground">1 (unidad)</span>
                      ) : (
                        <input
                          type="number"
                          min={2}
                          value={row.minQuantity}
                          onChange={(e) =>
                            updateRow(index, {
                              minQuantity: Math.max(2, parseInt(e.target.value) || 2)
                            })
                          }
                          className="w-20 rounded-md border px-2 py-1 text-sm focus:outline-none focus:ring-1 focus:ring-ring"
                        />
                      )}
                    </td>
                    <td className="py-2 pr-4">
                      <Select
                        value={row.priceListId}
                        onValueChange={(v) => updateRow(index, { priceListId: v })}
                      >
                        <SelectTrigger className="w-48">
                          <SelectValue placeholder="Seleccionar lista..." />
                        </SelectTrigger>
                        <SelectContent>
                          {priceLists.map((pl) => (
                            <SelectItem key={pl.id} value={pl.id}>
                              {pl.name} ({pl.margin}%)
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </td>
                    <td className="py-2">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        disabled={isUnit}
                        onClick={() => removeRow(index)}
                        className="h-8 w-8 text-muted-foreground hover:text-destructive disabled:opacity-0"
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          <Button type="button" variant="outline" size="sm" onClick={addRow} className="gap-2">
            <Plus className="h-4 w-4" />
            Agregar lista de precios
          </Button>
        </div>

        <LoadingButton loading={isPreviewing} onClick={handlePreview} className="gap-2">
          Ver vista previa
        </LoadingButton>
      </div>
    );
  }

  /* Preview step */
  return (
    <div className="space-y-6 max-w-2xl">
      {preview && (
        <>
          <div className="rounded-lg border p-4 space-y-2">
            <p className="text-sm font-medium">
              ✓ {preview.toAssign.length} producto(s) se actualizarán sin conflicto
            </p>
            {preview.conflicts.length > 0 && (
              <div className="space-y-2">
                <p className="text-sm font-medium text-amber-600">
                  ⚠ {preview.conflicts.length} producto(s) tienen conflictos:
                </p>
                <ul className="space-y-1 text-sm text-muted-foreground pl-4">
                  {preview.conflicts.map((c, i) => (
                    <li key={i}>
                      <span className="font-medium text-foreground">{c.productName}</span> → bulto x
                      {c.minQuantity}: &ldquo;{c.existingPriceListName}&rdquo; → &ldquo;
                      {c.newPriceListName}&rdquo;
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          <div className="flex flex-wrap gap-3">
            {preview.conflicts.length > 0 && (
              <>
                <LoadingButton
                  variant="outline"
                  loading={isConfirming}
                  onClick={() => handleConfirm('skip')}
                >
                  Omitir conflictos
                </LoadingButton>
                <LoadingButton loading={isConfirming} onClick={() => handleConfirm('overwrite')}>
                  Sobreescribir todos
                </LoadingButton>
              </>
            )}
            {preview.conflicts.length === 0 && (
              <LoadingButton loading={isConfirming} onClick={() => handleConfirm('skip')}>
                Confirmar asignación
              </LoadingButton>
            )}
            <Button variant="ghost" disabled={isConfirming} onClick={() => setStep('configure')}>
              Cancelar
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
