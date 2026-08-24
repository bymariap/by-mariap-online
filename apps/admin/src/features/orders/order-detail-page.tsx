import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useParams } from "react-router-dom";
import type { OrderAdminDTO, OrderStatus, PaymentStatus } from "@bymariap/types";
import { Button } from "@/components/ui/button";
import { formatCop } from "@/lib/utils";
import { ordersApi } from "./api";
import { OrderProgress } from "./order-progress";
import { OrderStatusBadge } from "./order-status-badge";
import { useAuth } from "@/features/auth/auth-context";

const transitionActions: Partial<Record<OrderStatus, { label: string }>> = {
  preparing: { label: "Marcar en preparación" },
  shipped: { label: "Marcar como enviado" },
  delivered: { label: "Marcar como entregado" },
};

const paymentLabels: Record<PaymentStatus, string> = {
  pending: "Pago pendiente",
  approved: "Pago aprobado",
  declined: "Pago rechazado",
  voided: "Pago anulado",
  error: "Error de pago",
};

const dateFormatter = new Intl.DateTimeFormat("es-CO", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Bogota" });

function getStatus(error: unknown) {
  const candidate = error as { status?: number; response?: { status?: number } };
  return candidate?.status ?? candidate?.response?.status;
}

function safeBackTo(state: unknown) {
  const backTo = (state as { backTo?: unknown } | null)?.backTo;
  return typeof backTo === "string" && /^\/pedidos(?:\?|$)/.test(backTo) ? backTo : "/pedidos";
}

function ErrorState({ title, detail, onRetry, backTo }: { title: string; detail: string; onRetry?: () => void; backTo?: string }) {
  return <div className="rounded-md border border-border p-6" role="alert"><h1 className="text-xl font-semibold">{title}</h1><p className="mt-1 text-sm text-muted-foreground">{detail}</p><div className="mt-4 flex flex-wrap gap-2">{onRetry && <Button variant="outline" onClick={onRetry}>Reintentar</Button>}{backTo && <Link className="inline-flex h-10 items-center justify-center rounded-md border border-border bg-background px-4 text-sm font-medium hover:bg-muted" to={backTo}>Volver al listado</Link>}</div></div>;
}

function DetailError({ error, onRetry, backTo }: { error: unknown; onRetry: () => void; backTo: string }) {
  const status = getStatus(error);
  if (status === 403) return <ErrorState title="No tienes permiso para ver este pedido." detail="Solicita acceso al administrador de la cuenta." />;
  if (status === 404) return <ErrorState title="No encontramos este pedido." detail="Es posible que ya no exista o que el enlace sea incorrecto." backTo={backTo} />;
  return <ErrorState title="No pudimos cargar el pedido." detail="Revisa tu conexión e inténtalo de nuevo." onRetry={onRetry} />;
}

function DetailLoading() {
  return <div className="space-y-4" role="status" aria-label="Cargando pedido"><div className="h-10 w-64 animate-pulse rounded-md bg-muted" /><div className="h-24 animate-pulse rounded-md bg-muted" /><div className="h-64 animate-pulse rounded-md bg-muted" /><span className="sr-only">Cargando pedido…</span></div>;
}

function SummaryRow({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return <div className="flex items-baseline justify-between gap-4 text-sm"><dt className="text-muted-foreground">{label}</dt><dd className={strong ? "font-semibold" : "font-medium"}>{value}</dd></div>;
}

function CustomerSummary({ order }: { order: OrderAdminDTO }) {
  const customer = order.customer;
  return <section className="space-y-3 rounded-md border border-border p-4" aria-labelledby="customer-heading"><h2 className="font-semibold" id="customer-heading">Cliente</h2><div className="text-sm"><p className="font-medium">{customer.fullName}</p><p className="mt-1 text-muted-foreground">{customer.kind === "guest" ? "Compra como invitado" : "Cliente registrado"}</p>{customer.email && <p className="mt-3 break-words">{customer.email}</p>}{customer.phone && <p className="mt-1">{customer.phone}</p>}</div></section>;
}

function DeliverySummary({ order }: { order: OrderAdminDTO }) {
  const address = order.shippingAddress;
  return <section className="space-y-3 rounded-md border border-border p-4" aria-labelledby="delivery-heading"><h2 className="font-semibold" id="delivery-heading">Entrega</h2><dl className="space-y-2 text-sm"><SummaryRow label="Método" value={order.shippingMethod} /><div><dt className="text-muted-foreground">Dirección</dt><dd className="mt-1 font-medium">{address.fullName}<br />{address.address}<br />{address.city}<br />{address.phone}</dd></div>{address.notes && <div><dt className="text-muted-foreground">Indicaciones</dt><dd className="mt-1">{address.notes}</dd></div>}</dl></section>;
}

function PaymentSummary({ order }: { order: OrderAdminDTO }) {
  const payment = order.payment;
  if (!payment) {
    return <section className="space-y-3 rounded-md border border-border p-4" aria-labelledby="payment-heading"><h2 className="font-semibold" id="payment-heading">Pago</h2><p className="text-sm text-muted-foreground">Pago no disponible.</p></section>;
  }
  return <section className="space-y-3 rounded-md border border-border p-4" aria-labelledby="payment-heading"><h2 className="font-semibold" id="payment-heading">Pago</h2><dl className="space-y-2 text-sm"><SummaryRow label="Proveedor" value={payment.provider === "wompi" ? "Wompi" : payment.provider} /><SummaryRow label="Estado" value={paymentLabels[payment.status]} /><SummaryRow label="Monto" value={formatCop(payment.amount)} /><SummaryRow label="Actualizado" value={dateFormatter.format(new Date(payment.updatedAt))} />{payment.providerTxId && <SummaryRow label="Transacción" value={payment.providerTxId} />}</dl></section>;
}

function ProductsAndTotals({ order }: { order: OrderAdminDTO }) {
  return <section className="rounded-md border border-border" aria-labelledby="products-heading"><div className="border-b border-border px-4 py-3"><h2 className="font-semibold" id="products-heading">Productos</h2></div><ul className="divide-y divide-border">{order.items.map((item) => <li className="flex items-start justify-between gap-4 px-4 py-4" key={item.id}><div><p className="font-medium">{item.nameSnapshot}</p><p className="mt-1 text-sm text-muted-foreground">{item.quantity} × {formatCop(item.unitPriceSnapshot)}</p></div><p className="shrink-0 font-medium">{formatCop(item.quantity * item.unitPriceSnapshot)}</p></li>)}</ul><dl className="space-y-3 border-t border-border px-4 py-4"><SummaryRow label="Subtotal" value={formatCop(order.subtotal)} /><SummaryRow label="Envío" value={formatCop(order.shippingCost)} /><SummaryRow label="Total" value={formatCop(order.total)} strong /></dl></section>;
}

export function OrderDetailPage() {
  const { id } = useParams();
  const location = useLocation();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const [message, setMessage] = useState<string | null>(null);
  const backTo = safeBackTo(location.state);
  const detail = useQuery({ queryKey: ["order", id], queryFn: () => ordersApi.get(id!), enabled: Boolean(id), retry: false });
  const updateStatus = useMutation({
    mutationFn: (status: OrderStatus) => ordersApi.setStatus(id!, status),
    onMutate: () => setMessage("Actualizando pedido…"),
    onSuccess: async () => {
      setMessage("Pedido actualizado.");
      await queryClient.invalidateQueries({ queryKey: ["orders"] });
      await queryClient.invalidateQueries({ queryKey: ["order", id], refetchType: "none" });
      await detail.refetch();
    },
    onError: (error) => {
      if (getStatus(error) === 409) {
        setMessage("El pedido cambió mientras lo revisabas. Actualizamos la información para que revises el nuevo estado.");
        void detail.refetch();
        return;
      }
      if (getStatus(error) === 403) {
        setMessage("No tienes permiso para actualizar el estado del pedido.");
        return;
      }
      setMessage("No pudimos actualizar el pedido. Inténtalo de nuevo.");
      void detail.refetch();
    },
  });

  if (!id) return <ErrorState title="No encontramos este pedido." detail="El enlace es incorrecto." />;
  if (detail.isLoading) return <DetailLoading />;
  if (detail.isError) return <DetailError error={detail.error} onRetry={() => detail.refetch()} backTo={backTo} />;
  if (!detail.data) return null;

  const order = detail.data;
  const allowedStatus = order.allowedNextStatuses.length === 1 ? order.allowedNextStatuses[0] : undefined;
  const action = allowedStatus ? transitionActions[allowedStatus] : undefined;
  const canManageFulfillment = Boolean(user && (user.permissions.includes("*") || user.permissions.includes("orders:write:status")));
  return <div className="space-y-6"><Link className="inline-flex min-h-11 items-center rounded-md px-3 text-sm font-medium underline underline-offset-4 hover:bg-muted focus:outline-none focus:ring-2 focus:ring-primary/30" to={backTo}>Volver al listado</Link><header className="space-y-3 border-b border-border pb-5"><div className="flex flex-wrap items-start justify-between gap-3"><div><h1 className="text-2xl font-semibold">Pedido {order.reference}</h1><p className="mt-1 text-sm text-muted-foreground">Registrado el {dateFormatter.format(new Date(order.createdAt))}</p></div><OrderStatusBadge status={order.status} /></div><OrderProgress status={order.status} /></header><div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(280px,360px)]"><ProductsAndTotals order={order} /><aside className="space-y-4"><CustomerSummary order={order} /><DeliverySummary order={order} /><PaymentSummary order={order} /></aside></div><section className="rounded-md border border-border p-4" aria-labelledby="fulfillment-heading"><div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="font-semibold" id="fulfillment-heading">Gestión de entrega</h2><p className="mt-1 text-sm text-muted-foreground">Las acciones disponibles dependen del estado actual confirmado por el sistema.</p></div>{canManageFulfillment && action && allowedStatus && <Button disabled={updateStatus.isPending} onClick={() => updateStatus.mutate(allowedStatus)}>{action.label}</Button>}</div>{message && <p className="mt-3 text-sm" role="status" aria-live="polite">{message}</p>}</section></div>;
}
