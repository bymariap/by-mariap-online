import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useParams } from "react-router-dom";
import type { OrderAdminDTO, OrderCancellationSummaryDTO, OrderStatus, PaymentRefundSummaryDTO, PaymentStatus } from "@bymariap/types";
import { Button } from "@/components/ui/button";
import { formatCop } from "@/lib/utils";
import { ordersApi } from "./api";
import type { CancelOrderInput, RecordRefundInput } from "./api";
import { ApiError } from "@/lib/api";
import { hasPermission } from "@/lib/permissions";
import { CancelOrderDialog, cancellationReasonLabels } from "./cancel-order-dialog";
import { RefundDialog } from "./refund-dialog";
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
  expired: "Pago vencido",
  cancelled: "Pago cancelado",
  refund_pending: "Reembolso pendiente",
  refunded: "Reembolsado",
};

const dateFormatter = new Intl.DateTimeFormat("es-CO", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Bogota" });

function getStatus(error: unknown) {
  const candidate = error as { status?: number; response?: { status?: number } };
  return candidate?.status ?? candidate?.response?.status;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isShortageLine(value: unknown): value is OrderAdminDTO["shortages"][number] {
  if (!isRecord(value)) return false;
  return typeof value.productId === "string" &&
    typeof value.productName === "string" &&
    typeof value.required === "number" &&
    typeof value.available === "number" &&
    typeof value.missing === "number";
}

function readInventoryShortages(body: unknown): OrderAdminDTO["shortages"] {
  if (!isRecord(body)) return [];
  const details = isRecord(body.details) ? body.details : null;
  const realShape = details?.shortages;
  if (Array.isArray(realShape) && realShape.every(isShortageLine)) return realShape;
  const legacyShape = body.shortages;
  if (Array.isArray(legacyShape) && legacyShape.every(isShortageLine)) return legacyShape;
  return [];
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

const cancellationSourceLabels: Record<OrderCancellationSummaryDTO["source"], string> = {
  admin: "Administración",
  provider: "Proveedor de pago",
  system: "Vencimiento o sistema",
};

function CancellationSummary({ cancellation }: { cancellation: OrderCancellationSummaryDTO }) {
  const reason = cancellation.reasonCode ? (cancellationReasonLabels[cancellation.reasonCode] ?? cancellation.reasonCode) : null;
  return <section className="space-y-3 rounded-md border border-border p-4" aria-labelledby="cancellation-heading"><h2 className="font-semibold" id="cancellation-heading">Cancelación</h2><dl className="space-y-2 text-sm"><SummaryRow label="Origen" value={cancellationSourceLabels[cancellation.source] ?? cancellation.source} />{reason && <SummaryRow label="Motivo" value={reason} />}<SummaryRow label="Fecha" value={dateFormatter.format(new Date(cancellation.cancelledAt))} />{cancellation.cancelledByUserId && <SummaryRow label="Cancelado por" value={cancellation.cancelledByUserId} />}{cancellation.note && <div><dt className="text-muted-foreground">Nota</dt><dd className="mt-1 break-words">{cancellation.note}</dd></div>}</dl></section>;
}

function RefundSummary({ refund }: { refund: PaymentRefundSummaryDTO }) {
  return <section className="space-y-3 rounded-md border border-border p-4" aria-labelledby="refund-heading"><h2 className="font-semibold" id="refund-heading">Reembolso</h2><dl className="space-y-2 text-sm"><SummaryRow label="Referencia" value={refund.reference} /><SummaryRow label="Fecha" value={dateFormatter.format(new Date(refund.recordedAt))} />{refund.recordedByUserId && <SummaryRow label="Registrado por" value={refund.recordedByUserId} />}{refund.note && <div><dt className="text-muted-foreground">Nota</dt><dd className="mt-1 break-words">{refund.note}</dd></div>}</dl></section>;
}

function ProductsAndTotals({ order }: { order: OrderAdminDTO }) {
  return <section className="rounded-md border border-border" aria-labelledby="products-heading"><div className="border-b border-border px-4 py-3"><h2 className="font-semibold" id="products-heading">Productos</h2></div><ul className="divide-y divide-border">{order.items.map((item) => <li className="flex items-start justify-between gap-4 px-4 py-4" key={item.id}><div><p className="font-medium">{item.nameSnapshot}</p><p className="mt-1 text-sm text-muted-foreground">{item.quantity} × {formatCop(item.unitPriceSnapshot)}</p></div><p className="shrink-0 font-medium">{formatCop(item.quantity * item.unitPriceSnapshot)}</p></li>)}</ul><dl className="space-y-3 border-t border-border px-4 py-4"><SummaryRow label="Subtotal" value={formatCop(order.subtotal)} /><SummaryRow label="Envío" value={formatCop(order.shippingCost)} /><SummaryRow label="Total" value={formatCop(order.total)} strong /></dl></section>;
}

type OrderCommand =
  | { kind: "status"; status: OrderStatus }
  | { kind: "allocate" }
  | { kind: "cancel"; input: CancelOrderInput }
  | { kind: "refund"; input: RecordRefundInput };

function InventoryShortages({ shortages }: { shortages: OrderAdminDTO["shortages"] }) {
  return <section className="space-y-3 rounded-md border border-border p-4" aria-labelledby="shortages-heading">
    <h2 className="font-semibold" id="shortages-heading">Inventario por revisar</h2>
    <p className="text-sm text-muted-foreground">El pago está aprobado. Revisa los productos y vuelve a verificar la disponibilidad antes de continuar.</p>
    <div className="grid gap-3 sm:grid-cols-2">
      {shortages.map((line) => <section className="min-w-0 rounded-md border border-border p-3" aria-label={line.productName} key={line.productId}>
        <h3 className="break-words font-medium">{line.productName}</h3>
        <dl className="mt-2 space-y-1">
          <SummaryRow label="Requerido" value={String(line.required)} />
          <SummaryRow label="Disponible" value={String(line.available)} />
          <SummaryRow label="Faltante" value={String(line.missing)} strong />
        </dl>
        <a className="mt-2 inline-flex min-h-11 items-center rounded-md text-sm underline underline-offset-4 focus:outline-none focus:ring-2 focus:ring-primary/30" href={`/products/${encodeURIComponent(line.productId)}`} target="_blank" rel="noreferrer" aria-label={`Actualizar inventario ${line.productName}`}>Actualizar inventario</a>
      </section>)}
    </div>
  </section>;
}

export function OrderDetailPage() {
  const { id } = useParams();
  return <OrderDetail key={id} id={id} />;
}

function OrderDetail({ id }: { id: string | undefined }) {
  const location = useLocation();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const [message, setMessage] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"cancel" | "refund" | null>(null);
  const [conflictShortages, setConflictShortages] = useState<OrderAdminDTO["shortages"] | null>(null);
  const [hadInventoryShortage, setHadInventoryShortage] = useState(false);
  const managementHeading = useRef<HTMLHeadingElement>(null);
  const restoreManagementFocus = useRef(false);
  const backTo = safeBackTo(location.state);
  const detail = useQuery({ queryKey: ["order", id], queryFn: () => ordersApi.get(id!), enabled: Boolean(id), retry: false });
  const command = useMutation({
    mutationFn: (action: OrderCommand) => {
      switch (action.kind) {
        case "status": return ordersApi.setStatus(id!, action.status);
        case "allocate": return ordersApi.allocateInventory(id!);
        case "cancel": return ordersApi.cancel(id!, action.input);
        case "refund": return ordersApi.recordRefund(id!, action.input);
      }
    },
    onMutate: (action) => setMessage({ status: "Actualizando pedido…", allocate: "Verificando inventario…", cancel: "Cancelando pedido…", refund: "Registrando reembolso…" }[action.kind]),
    onSuccess: (_, action) => {
      setMessage({ status: "Pedido actualizado.", allocate: "Inventario verificado. Información actualizada.", cancel: "Pedido cancelado.", refund: "Reembolso registrado." }[action.kind]);
      setDialog(null);
      restoreManagementFocus.current = action.kind === "cancel" || action.kind === "refund";
    },
    onError: (error, action) => {
      const body = error instanceof ApiError && isRecord(error.body) ? error.body : null;
      if (action.kind === "allocate" && body?.code === "INVENTORY_SHORTAGE") {
        setConflictShortages(readInventoryShortages(body));
        setHadInventoryShortage(true);
        setMessage("Aún hay inventario faltante. Revisa todas las líneas y vuelve a verificar.");
        return;
      }
      const errorCode = typeof body?.code === "string" ? body.code : "";
      if (getStatus(error) === 409 || ["CANCELLATION_NOT_ALLOWED", "REFUND_NOT_PENDING", "REFUND_ALREADY_RECORDED"].includes(errorCode)) {
        setMessage("El pedido cambió mientras lo revisabas. Actualizamos la información para que revises el nuevo estado.");
        setDialog(null);
        restoreManagementFocus.current = action.kind === "cancel" || action.kind === "refund";
        return;
      }
      if (getStatus(error) === 403) {
        setMessage(action.kind === "status" ? "No tienes permiso para actualizar el estado del pedido." : "No tienes permiso para realizar esta acción.");
        return;
      }
      setMessage("No pudimos actualizar el pedido. Inténtalo de nuevo.");
    },
    // Never trust a stale mutation response or optimistically change inventory.
    // Keep controls pending through the authoritative detail refresh on all outcomes.
    onSettled: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["orders"] }),
        queryClient.invalidateQueries({ queryKey: ["order", id], refetchType: "none" }),
      ]);
      const refreshed = await detail.refetch();
      if (refreshed.isSuccess) setConflictShortages(null);
    },
  });

  useEffect(() => {
    if (!command.isPending && restoreManagementFocus.current) {
      managementHeading.current?.focus();
      restoreManagementFocus.current = false;
    }
  }, [command.isPending]);

  if (!id) return <ErrorState title="No encontramos este pedido." detail="El enlace es incorrecto." />;
  if (detail.isLoading) return <DetailLoading />;
  if (detail.isError && !(detail.data && conflictShortages)) return <DetailError error={detail.error} onRetry={() => detail.refetch()} backTo={backTo} />;
  if (!detail.data) return null;

  const order = detail.data;
  const nextByStatus: Partial<Record<OrderStatus, OrderStatus>> = { paid: "preparing", preparing: "shipped", shipped: "delivered" };
  const expectedNext = nextByStatus[order.status];
  const allowedStatus = order.allowedNextStatuses.length === 1 && order.allowedNextStatuses[0] === expectedNext ? expectedNext : undefined;
  const action = allowedStatus ? transitionActions[allowedStatus] : undefined;
  const permissions = user?.permissions ?? [];
  const canManageFulfillment = hasPermission(permissions, "orders:write:status");
  const canCancel = ["pending", "payment_review", "paid", "preparing"].includes(order.status) && hasPermission(permissions, "orders:write:cancel");
  const canRefund = order.status === "cancelled" && order.payment?.status === "refund_pending" && hasPermission(permissions, "orders:write:refund");
  const showCancelDialog = dialog === "cancel" && canCancel;
  const showRefundDialog = dialog === "refund" && canRefund;
  const disabled = command.isPending || detail.isFetching;
  return <div className="space-y-6">
    <Link className="inline-flex min-h-11 items-center rounded-md px-3 text-sm font-medium underline underline-offset-4 hover:bg-muted focus:outline-none focus:ring-2 focus:ring-primary/30" to={backTo}>Volver al listado</Link>
    <header className="space-y-3 border-b border-border pb-5">
      <div className="flex flex-wrap items-start justify-between gap-3"><div><h1 className="text-2xl font-semibold">Pedido {order.reference}</h1><p className="mt-1 text-sm text-muted-foreground">Registrado el {dateFormatter.format(new Date(order.createdAt))}</p></div><OrderStatusBadge status={order.status} /></div>
      <OrderProgress status={order.status} />
    </header>
    {order.status === "payment_review" && <InventoryShortages shortages={conflictShortages ?? order.shortages} />}
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(280px,360px)]">
      <ProductsAndTotals order={order} />
      <aside className="space-y-4"><CustomerSummary order={order} /><DeliverySummary order={order} /><PaymentSummary order={order} />{order.cancellation && <CancellationSummary cancellation={order.cancellation} />}{order.refund && <RefundSummary refund={order.refund} />}</aside>
    </div>
    <section className="rounded-md border border-border p-4" aria-labelledby="fulfillment-heading">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><h2 ref={managementHeading} tabIndex={-1} className="rounded-sm font-semibold focus:outline-none focus:ring-2 focus:ring-primary/30" id="fulfillment-heading">Gestión de entrega</h2><p className="mt-1 text-sm text-muted-foreground">Las acciones disponibles dependen del estado actual confirmado por el sistema.</p></div>
        <div className="flex flex-wrap gap-2">
          {canManageFulfillment && action && allowedStatus && <Button className="min-h-11" disabled={disabled} onClick={() => command.mutate({ kind: "status", status: allowedStatus })}>{action.label}</Button>}
          {canManageFulfillment && order.status === "payment_review" && <Button className="min-h-11" disabled={disabled} onClick={() => command.mutate({ kind: "allocate" })}>{hadInventoryShortage ? "Volver a verificar y continuar" : "Asignar inventario y continuar"}</Button>}
          {canCancel && <Button className="min-h-11" variant="outline" disabled={disabled} onClick={() => { setMessage(null); setDialog("cancel"); }}>Cancelar pedido</Button>}
          {canRefund && <Button className="min-h-11" disabled={disabled} onClick={() => { setMessage(null); setDialog("refund"); }}>Registrar reembolso</Button>}
        </div>
      </div>
      {!showCancelDialog && !showRefundDialog && message && <p className="mt-3 text-sm" role="status" aria-live="polite">{message}</p>}
    </section>
    {showCancelDialog && <CancelOrderDialog open onOpenChange={(open) => { if (!open) setDialog(null); }} isSubmitting={disabled} message={message} onSubmit={(input) => command.mutate({ kind: "cancel", input })} />}
    {showRefundDialog && <RefundDialog open onOpenChange={(open) => { if (!open) setDialog(null); }} isSubmitting={disabled} message={message} onSubmit={(input) => command.mutate({ kind: "refund", input })} />}
  </div>;
}
