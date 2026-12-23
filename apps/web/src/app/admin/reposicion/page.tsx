'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import dayjs from 'dayjs';
import { ChevronLeft, ChevronRight, PackagePlus } from 'lucide-react';
import { toast } from 'sonner';
import { useRequireAuth } from '@/hooks/use-require-auth';
import { UserRole } from '@/types';
import { getPendingBackorders, type PendingBackorder } from '@/lib/services/orders.service';
import { OrderStatusBadge } from '@/components/admin/order-status-badge';
import {
  BackorderArrivedDialog,
  type BackorderTarget
} from '@/components/admin/backorder-arrived-dialog';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow
} from '@/components/ui/table';

const PAGE_SIZE = 20;

function customerName(row: PendingBackorder): string {
  const name = [row.customerFirstName, row.customerLastName].filter(Boolean).join(' ');
  return name || row.customerPhone || '-';
}

/** Faltantes confirmados del bot que todavía no llegaron, el pedido más viejo primero. */
export default function ReposicionPage() {
  const { user, isLoading: authLoading } = useRequireAuth({
    allowedRoles: [UserRole.OWNER, UserRole.ADMIN]
  });
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<PendingBackorder[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [isLoading, setIsLoading] = useState(true);
  const [target, setTarget] = useState<BackorderTarget | null>(null);

  const load = useCallback(async () => {
    setIsLoading(true);
    try {
      const result = await getPendingBackorders({ page, limit: PAGE_SIZE });
      setRows(result.items);
      setTotal(result.total);
      setTotalPages(Math.max(1, result.totalPages));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Error al cargar los faltantes');
    } finally {
      setIsLoading(false);
    }
  }, [page]);

  useEffect(() => {
    if (user) load();
  }, [user, load]);

  // Al reponer el último faltante de la página, volver a la anterior
  const handleArrived = () => {
    if (rows.length === 1 && page > 1) setPage(page - 1);
    else load();
  };

  if (authLoading || !user) return null;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="flex items-center gap-2 text-3xl font-bold">
          <PackagePlus className="h-7 w-7" />A reponer
        </h1>
        <p className="text-muted-foreground">
          Unidades que el bot vendió sin stock. Cuando entre la mercadería, marcá &quot;Llegó&quot;
          para asignarla al pedido.
        </p>
      </div>

      <Card>
        <CardContent className="pt-6">
          {isLoading ? (
            <div className="space-y-2">
              <Skeleton className="h-10" />
              <Skeleton className="h-10" />
              <Skeleton className="h-10" />
            </div>
          ) : rows.length === 0 ? (
            <p className="py-8 text-center text-muted-foreground">No hay faltantes pendientes.</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Producto</TableHead>
                    <TableHead className="text-right">A reponer</TableHead>
                    <TableHead className="text-right">Disponible hoy</TableHead>
                    <TableHead>Pedido</TableHead>
                    <TableHead>Cliente</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((row) => (
                    <TableRow key={`${row.orderId}:${row.productId}`}>
                      <TableCell>
                        <div className="font-medium">{row.productName}</div>
                        <div className="font-mono text-xs text-muted-foreground">
                          {row.productSku}
                        </div>
                      </TableCell>
                      <TableCell className="text-right font-semibold">{row.units}</TableCell>
                      <TableCell className="text-right">{row.availableStock}</TableCell>
                      <TableCell>
                        <Link
                          href={`/admin/pedidos/${row.orderId}`}
                          className="font-medium text-primary hover:underline"
                        >
                          {row.orderNumber}
                        </Link>
                        <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
                          <OrderStatusBadge status={row.orderStatus} />
                          {dayjs(row.orderCreatedAt).format('DD/MM/YYYY')}
                        </div>
                      </TableCell>
                      <TableCell className="text-sm">{customerName(row)}</TableCell>
                      <TableCell className="text-right">
                        <Button
                          size="sm"
                          onClick={() =>
                            setTarget({
                              orderId: row.orderId,
                              orderNumber: row.orderNumber,
                              productId: row.productId,
                              productName: row.productName,
                              units: row.units
                            })
                          }
                        >
                          Llegó
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}

          {totalPages > 1 && (
            <div className="mt-4 flex items-center justify-between text-sm">
              <span className="text-muted-foreground">
                {total} faltantes · Página {page} de {totalPages}
              </span>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setPage(page - 1)}
                  disabled={page <= 1 || isLoading}
                >
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setPage(page + 1)}
                  disabled={page >= totalPages || isLoading}
                >
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <BackorderArrivedDialog
        target={target}
        onOpenChange={(open) => !open && setTarget(null)}
        onArrived={handleArrived}
      />
    </div>
  );
}
