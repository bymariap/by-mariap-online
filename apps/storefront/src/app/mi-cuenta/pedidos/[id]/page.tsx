"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api/client";
import { endpoints } from "@/lib/api/endpoints";
import { OrderStatusPill, OrderPaymentStatus, OrderReservationStatus } from "@/components/order-status-pill";
import { Separator } from "@/components/ui/separator";
import { formatCop, formatDate } from "@/lib/format";
import { ResumePaymentButton } from "@/components/resume-payment-button";
import { SessionExpiredNotice } from "@/components/session-expired-notice";
import { apiErrorStatus } from "@/lib/api-errors";
import type { OrderDTO } from "@bymariap/types";

export default function OrderDetailPage() {
  const params = useParams<{ id: string }>();
  const id = params.id;
  const order = useQuery<OrderDTO>({
    queryKey: ["me-order", id],
    queryFn: () => api.get<OrderDTO>(endpoints.meOrder(id)),
    enabled: Boolean(id),
    retry: false,
    throwOnError: false,
  });

  if (order.isLoading) {
    return (
      <div className="py-8">
        <p className="text-sm font-body text-muted-foreground">Cargando pedido…</p>
      </div>
    );
  }

  if (order.isError && apiErrorStatus(order.error) === 401) {
    return <SessionExpiredNotice next={`/mi-cuenta/pedidos/${id}`} />;
  }

  if (order.isError) {
    const isNotFound = (order.error as { status?: number } | null)?.status === 404;
    return (
      <div className="py-8 text-center max-w-lg">
        <h1 className="t-display text-foreground mb-3">
          {isNotFound ? "No encontramos este pedido" : "No pudimos consultar este pedido"}
        </h1>
        <p className="text-sm font-body text-muted-foreground mb-6">
          {isNotFound
            ? "Es posible que no exista o que ya no tengas acceso a él."
            : "Ocurrió un problema al cargar el detalle. Inténtalo de nuevo."}
        </p>
        <div className="flex flex-col sm:flex-row gap-3 justify-center">
          {!isNotFound && (
            <button
              type="button"
              onClick={() => order.refetch()}
              disabled={order.isFetching}
              className="inline-flex h-12 px-8 items-center justify-center rounded-full bg-primary text-primary-foreground font-body text-sm font-medium hover:opacity-90 transition-opacity disabled:opacity-50"
            >
              {order.isFetching ? "Reintentando…" : "Reintentar"}
            </button>
          )}
          <Link
            href="/mi-cuenta/pedidos"
            className="inline-flex h-12 px-8 items-center justify-center rounded-full border border-border font-body text-sm font-medium hover:bg-muted transition-colors"
          >
            Volver a mis pedidos
          </Link>
        </div>
      </div>
    );
  }

  if (!order.data) return null;

  const o = order.data;
  return (
    <div className="space-y-6">
      <Link
        href="/mi-cuenta/pedidos"
        className="inline-flex text-xs font-body text-muted-foreground hover:text-foreground underline transition-colors"
      >
        Volver a mis pedidos
      </Link>

      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
        <div>
          <h1 className="t-display text-foreground">{o.reference}</h1>
          <p className="text-sm font-body text-muted-foreground mt-1">{formatDate(o.createdAt)}</p>
        </div>
        <div className="space-y-2">
          <OrderStatusPill status={o.status} />
          <OrderPaymentStatus payment={o.payment} />
          {o.status === "pending" && <OrderReservationStatus reservation={o.reservation} />}
        </div>
      </div>

      <div>
        <ResumePaymentButton order={o} onUnavailable={() => order.refetch()} />
      </div>

      <div className="grid lg:grid-cols-2 gap-6">
        <section
          className="bg-white rounded-xl p-5 space-y-3"
          style={{ boxShadow: "0 20px 40px rgba(48,51,46,0.05)" }}
        >
          <h2 className="font-heading text-lg text-foreground">Resumen del pedido</h2>
          {o.items.map((item) => (
            <div key={item.id} className="flex items-center gap-3">
              <p className="flex-1 text-xs font-body font-medium text-foreground">
                {item.nameSnapshot} ×{item.quantity}
              </p>
              <p className="text-xs font-body text-foreground shrink-0">
                {formatCop(item.unitPriceSnapshot * item.quantity)}
              </p>
            </div>
          ))}
          <Separator />
          <div className="flex justify-between text-xs font-body">
            <span className="text-muted-foreground">Subtotal</span>
            <span>{formatCop(o.subtotal)}</span>
          </div>
          <div className="flex justify-between text-xs font-body">
            <span className="text-muted-foreground">Envío</span>
            <span>{formatCop(o.shippingCost)}</span>
          </div>
          <Separator />
          <div className="flex justify-between font-body">
            <span className="text-sm font-semibold text-foreground">Total</span>
            <span className="text-base font-semibold text-foreground">{formatCop(o.total)}</span>
          </div>
        </section>

        <section
          className="bg-white rounded-xl p-5 space-y-2"
          style={{ boxShadow: "0 20px 40px rgba(48,51,46,0.05)" }}
        >
          <h2 className="font-heading text-lg text-foreground">Dirección de entrega</h2>
          <p className="text-sm font-body text-foreground">{o.shippingAddress.fullName}</p>
          <p className="text-sm font-body text-muted-foreground">{o.shippingAddress.address}</p>
          <p className="text-sm font-body text-muted-foreground">{o.shippingAddress.city}, Colombia</p>
          <p className="text-sm font-body text-muted-foreground">{o.shippingAddress.phone}</p>
          {o.shippingAddress.notes && (
            <p className="text-sm font-body text-muted-foreground">Notas: {o.shippingAddress.notes}</p>
          )}
          <p className="pt-2 text-xs font-body text-muted-foreground">Método: {o.shippingMethod}</p>
        </section>
      </div>
    </div>
  );
}
