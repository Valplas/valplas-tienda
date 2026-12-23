'use client';

import { useState, useEffect, useCallback, use } from 'react';
import { useRequireAuth } from '@/hooks/use-require-auth';
import { UserRole } from '@/types';
import {
  getAdminOrderById,
  updateOrderStatus,
  getValidNextStatuses
} from '@/lib/services/orders.service';
import type { Order } from '@/lib/services/orders.service';
import { OrderStatusBadge } from '@/components/admin/order-status-badge';
import { OrderStatusSelect } from '@/components/admin/order-status-select';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow
} from '@/components/ui/table';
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
import { CarrierShipmentCard } from '@/components/admin/carrier-shipment-card';
import {
  BackorderArrivedDialog,
  type BackorderTarget
} from '@/components/admin/backorder-arrived-dialog';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import {
  ArrowLeft,
  Package,
  PackagePlus,
  Pencil,
  Printer,
  User,
  MapPin,
  CreditCard,
  Truck
} from 'lucide-react';
import { toast } from 'sonner';
import { formatCurrency } from '@/lib/utils';
import { formatShippingBreakdown, googleMapsPointUrl } from '@/lib/formatters';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import dayjs from 'dayjs';
import { printOrder } from '@/lib/generate-order-pdf';

/** Pedidos cerrados: no reservan ni descuentan stock, no hay nada que reponer. */
const INACTIVE_STATUSES = ['cancelled', 'failed', 'refunded'];

/** Faltantes sin reponer del pedido, sumados por producto. */
function pendingBackorders(order: Order): BackorderTarget[] {
  const byProduct = new Map<string, BackorderTarget>();
  for (const item of order.items) {
    if (!item.backorderUnits || item.backorderArrivedAt) continue;
    const current = byProduct.get(item.productId);
    if (current) {
      current.units += item.backorderUnits;
    } else {
      byProduct.set(item.productId, {
        orderId: order.id,
        orderNumber: order.orderNumber,
        productId: item.productId,
        productName: item.productName,
        units: item.backorderUnits
      });
    }
  }
  return [...byProduct.values()];
}

export default function PedidoDetailPage({
  params: paramsPromise
}: {
  params: Promise<{ id: string }>;
}) {
  const { user, isLoading: authLoading } = useRequireAuth({
    allowedRoles: [UserRole.OWNER, UserRole.ADMIN]
  });
  const { id } = use(paramsPromise);
  const router = useRouter();
  const [order, setOrder] = useState<Order | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [selectedStatus, setSelectedStatus] = useState<string | null>(null);
  const [isUpdating, setIsUpdating] = useState(false);
  const [confirmDialogOpen, setConfirmDialogOpen] = useState(false);
  const [backorderTarget, setBackorderTarget] = useState<BackorderTarget | null>(null);

  // Load order
  const loadOrder = useCallback(async () => {
    setIsLoading(true);
    try {
      const data = await getAdminOrderById(id);
      setOrder(data);
    } catch (error) {
      toast.error('Error al cargar pedido');
      console.error(error);
      router.push('/admin/pedidos');
    } finally {
      setIsLoading(false);
    }
  }, [id, router]);

  useEffect(() => {
    loadOrder();
  }, [loadOrder]);

  // Handle status change confirmation
  const handleStatusChangeClick = (newStatus: string) => {
    setSelectedStatus(newStatus);
    setConfirmDialogOpen(true);
  };

  // Handle status update
  const handleStatusUpdate = async () => {
    if (!order || !selectedStatus) return;

    setIsUpdating(true);
    try {
      await updateOrderStatus(order.id, selectedStatus);
      toast.success('Estado del pedido actualizado correctamente');
      loadOrder();
      setConfirmDialogOpen(false);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Error al actualizar estado';
      toast.error(message);
    } finally {
      setIsUpdating(false);
    }
  };

  if (authLoading || !user) return null;

  if (isLoading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-50" />
        <Skeleton className="h-100" />
      </div>
    );
  }

  if (!order) {
    return null;
  }

  const validNextStatuses = getValidNextStatuses(order.status);
  const shippingAddress = order.shippingAddress;
  const isActiveOrder = !INACTIVE_STATUSES.includes(order.status);
  const backorders = isActiveOrder ? pendingBackorders(order) : [];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center gap-4">
        <Button variant="ghost" size="icon" asChild>
          <Link href="/admin/pedidos">
            <ArrowLeft className="h-5 w-5" />
          </Link>
        </Button>
        <div className="flex-1">
          <h1 className="text-3xl font-bold">Pedido {order.orderNumber}</h1>
          <p className="text-muted-foreground">
            Creado el {dayjs(order.createdAt).format('DD/MM/YYYY [a las] HH:mm')}
          </p>
        </div>
        {/* Con faltantes pendientes la API rechaza la edición (BACKORDER_PENDING) */}
        {order.status === 'processing' && backorders.length === 0 && (
          <Button variant="outline" asChild>
            <Link href={`/admin/pedidos/${order.id}/editar`}>
              <Pencil className="h-4 w-4 mr-2" />
              Editar Pedido
            </Link>
          </Button>
        )}
        <Button variant="outline" onClick={() => printOrder(order)}>
          <Printer className="h-4 w-4 mr-2" />
          Imprimir
        </Button>
        <OrderStatusBadge status={order.status} />
      </div>

      {/* Status Change Section */}
      {validNextStatuses.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Cambiar Estado</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex items-center gap-4">
              <div className="flex-1">
                <p className="text-sm text-muted-foreground mb-2">
                  Selecciona el nuevo estado para este pedido:
                </p>
                <OrderStatusSelect
                  currentStatus={order.status}
                  validStatuses={validNextStatuses}
                  onStatusChange={handleStatusChangeClick}
                  disabled={isUpdating}
                />
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      <CarrierShipmentCard order={order} onChanged={loadOrder} />

      <div className="grid gap-6 md:grid-cols-2">
        {/* Customer Info */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <User className="h-5 w-5" />
              Cliente
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {order.user ? (
              <div>
                <div className="font-medium">
                  {order.user.firstName} {order.user.lastName}
                </div>
                {order.user.phone && (
                  <div className="text-sm text-muted-foreground">{order.user.phone}</div>
                )}
              </div>
            ) : (
              <div className="text-sm text-muted-foreground">ID: {order.userId}</div>
            )}
          </CardContent>
        </Card>

        {/* Shipping Address */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <MapPin className="h-5 w-5" />
              Dirección de Envío
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {shippingAddress ? (
              <div>
                <div className="font-medium">{shippingAddress.alias}</div>
                <div className="text-sm text-muted-foreground">
                  {shippingAddress.street} {shippingAddress.streetNumber}
                  {shippingAddress.floor && `, Piso ${shippingAddress.floor}`}
                  {shippingAddress.apartment && ` ${shippingAddress.apartment}`}
                </div>
                <div className="text-sm text-muted-foreground">
                  {shippingAddress.city}, {shippingAddress.province} ({shippingAddress.postcode})
                </div>
                {order.shippingLatitude != null && order.shippingLongitude != null && (
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
                    <span>Ubicación enviada por WhatsApp</span>
                    <a
                      href={googleMapsPointUrl(order.shippingLatitude, order.shippingLongitude)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-primary hover:underline"
                    >
                      <MapPin className="h-3 w-3" />
                      Ver en Google Maps
                    </a>
                  </div>
                )}
              </div>
            ) : (
              <div className="text-sm text-muted-foreground">Sin información de dirección</div>
            )}
          </CardContent>
        </Card>

        {/* Shipping Info */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Truck className="h-5 w-5" />
              Información de Envío
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            <div className="flex justify-between">
              <span className="text-sm text-muted-foreground">Transportista:</span>
              <span className="font-medium">{order.carrierName ?? '-'}</span>
            </div>
            {order.customerNotes && (
              <div className="flex justify-between gap-4">
                <span className="text-sm text-muted-foreground">Notas:</span>
                <span className="text-sm text-right whitespace-pre-line">
                  {order.customerNotes}
                </span>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Payment Info */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <CreditCard className="h-5 w-5" />
              Información de Pago
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            <div className="flex justify-between">
              <span className="text-sm text-muted-foreground">Método:</span>
              <span className="font-medium capitalize">{order.paymentMethod}</span>
            </div>
            {order.paymentId && (
              <div className="flex justify-between">
                <span className="text-sm text-muted-foreground">ID de pago:</span>
                <span className="font-mono text-sm">{order.paymentId}</span>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Faltantes confirmados (bot) sin reponer */}
      {backorders.length > 0 && (
        <Card className="border-amber-300 bg-amber-50/50">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-lg">
              <PackagePlus className="h-5 w-5" />
              Faltantes a reponer
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-sm text-muted-foreground">
              Se vendieron sin stock. Cuando entre la mercadería, marcá &quot;Llegó&quot; para
              asignarla al pedido. Hasta entonces no se puede preparar, enviar ni editar.
            </p>
            {backorders.map((backorder) => (
              <div
                key={backorder.productId}
                className="flex flex-col gap-2 rounded-md border bg-background p-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <span className="text-sm">
                  <strong>{backorder.units} u.</strong> de {backorder.productName}
                </span>
                <Button size="sm" onClick={() => setBackorderTarget(backorder)}>
                  Llegó
                </Button>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {/* Products Table */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Package className="h-5 w-5" />
            Productos ({order.items.length})
          </CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>SKU</TableHead>
                <TableHead>Producto</TableHead>
                <TableHead className="text-center">Cantidad</TableHead>
                <TableHead className="text-right">Precio Unit.</TableHead>
                <TableHead className="text-right">Subtotal</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {order.items.map((item, index) => {
                return (
                  <TableRow key={index}>
                    <TableCell className="font-mono text-sm">{item.productSku}</TableCell>
                    <TableCell>
                      {item.productName}
                      {item.presentationLabelSnapshot && (
                        <p className="text-xs text-muted-foreground">
                          {item.presentationLabelSnapshot}
                        </p>
                      )}
                      {!!item.backorderUnits &&
                        (item.backorderArrivedAt ? (
                          <p className="text-xs text-muted-foreground">
                            {item.backorderUnits} u. repuestas el{' '}
                            {dayjs(item.backorderArrivedAt).format('DD/MM')}
                          </p>
                        ) : (
                          isActiveOrder && (
                            <Badge
                              variant="outline"
                              className="mt-1 border-amber-400 bg-amber-50 text-amber-800"
                            >
                              A reponer: {item.backorderUnits}
                            </Badge>
                          )
                        ))}
                    </TableCell>
                    <TableCell className="text-center">{item.quantity}</TableCell>
                    <TableCell className="text-right">{formatCurrency(item.unitPrice)}</TableCell>
                    <TableCell className="text-right font-medium">
                      {formatCurrency(item.subtotal)}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {/* Totals */}
      <Card>
        <CardContent className="pt-6">
          <div className="space-y-2 max-w-sm ml-auto">
            <div className="flex justify-between text-sm">
              <span className="text-muted-foreground">Subtotal:</span>
              <span>{formatCurrency(order.subtotal)}</span>
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-muted-foreground">Envío:</span>
              <span>
                {order.shippingCost === 0 ? 'Gratis' : formatCurrency(order.shippingCost)}
              </span>
            </div>
            {formatShippingBreakdown(order) && (
              <p className="text-xs text-muted-foreground text-right">
                {formatShippingBreakdown(order)}
              </p>
            )}
            <div className="flex justify-between text-lg font-bold pt-2 border-t">
              <span>Total:</span>
              <span>{formatCurrency(order.total)}</span>
            </div>
          </div>
        </CardContent>
      </Card>

      <BackorderArrivedDialog
        target={backorderTarget}
        onOpenChange={(open) => !open && setBackorderTarget(null)}
        onArrived={loadOrder}
      />

      {/* Confirm Status Change Dialog */}
      <AlertDialog open={confirmDialogOpen} onOpenChange={setConfirmDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Confirmar cambio de estado</AlertDialogTitle>
            <AlertDialogDescription>
              ¿Estás seguro de cambiar el estado del pedido de <strong>{order.status}</strong> a{' '}
              <strong>{selectedStatus}</strong>?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isUpdating}>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={handleStatusUpdate} disabled={isUpdating}>
              {isUpdating ? 'Actualizando...' : 'Confirmar'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
