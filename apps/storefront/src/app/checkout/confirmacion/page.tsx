"use client";

import { Suspense } from "react";
import Link from "next/link";
import CheckCircle from "@material-symbols/svg-300/outlined/check_circle.svg?react";
import Cancel from "@material-symbols/svg-300/outlined/cancel.svg?react";
import Schedule from "@material-symbols/svg-300/outlined/schedule.svg?react";
import { useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api/client";
import { endpoints } from "@/lib/api/endpoints";
import { OrderStatusPill, OrderPaymentStatus, OrderReservationStatus } from "@/components/order-status-pill";
import { Separator } from "@/components/ui/separator";
import { formatCop, formatDate } from "@/lib/format";
import { parseWompiReturnParams } from "@/lib/wompi";
import { ResumePaymentButton } from "@/components/resume-payment-button";
import { SessionExpiredNotice } from "@/components/session-expired-notice";
import { apiErrorCode } from "@/lib/api-errors";
import type { OrderDTO } from "@bymariap/types";

function ConfirmationContent() {
  const sp = useSearchParams();
  const { orderReference: ref } = parseWompiReturnParams(sp);

  const order = useQuery<OrderDTO>({
    queryKey: ["order", ref],
    queryFn: () => api.get<OrderDTO>(endpoints.storeOrder(ref!)),
    enabled: Boolean(ref),
    refetchInterval: (q) => (q.state.data?.status === "pending" ? 3000 : false),
  });

  if (!ref)
    return (
      <div className="container py-20 text-center">
        <p className="text-sm font-body text-muted-foreground">
          Falta la referencia de la orden.
        </p>
      </div>
    );
  if (order.isLoading)
    return (
      <div className="container py-20 text-center">
        <p className="text-sm font-body text-muted-foreground">
          Consultando estado del pago…
        </p>
      </div>
    );
  if (
    order.isError &&
    order.error instanceof ApiError &&
    order.error.status === 401 &&
    apiErrorCode(order.error) === "SESSION_EXPIRED"
  ) {
    return (
      <div className="container">
        <SessionExpiredNotice next={`/checkout/confirmacion?${sp.toString()}`} />
      </div>
    );
  }
  if (order.isError) {
    const isNotFound = order.error instanceof ApiError && order.error.status === 404;

    return (
      <div className="container py-20 text-center">
        <h1 className="t-display text-foreground mb-3">
          {isNotFound ? "No encontramos tu pedido" : "No pudimos consultar tu pedido"}
        </h1>
        <p className="text-sm font-body text-muted-foreground mb-6">
          {isNotFound
            ? "No pudimos encontrar un pedido asociado a esta visita."
            : "Ocurrió un problema al consultar el estado del pago."}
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
            href="/productos"
            className="inline-flex h-12 px-8 items-center justify-center rounded-full border border-border font-body text-sm font-medium hover:bg-muted transition-colors"
          >
            Volver a productos
          </Link>
        </div>
      </div>
    );
  }
  if (!order.data)
    return (
      <div className="container py-20 text-center">
        <p className="text-sm font-body text-muted-foreground">
          No se encontró la orden.
        </p>
      </div>
    );

  const o = order.data;
  const isSuccess = ["paid", "preparing", "shipped", "delivered"].includes(
    o.status,
  );
  const isPending = o.status === "pending";
  const isExpired = o.status === "expired";
  const isReview = o.status === "payment_review";
  const isRefundPending = o.status === "cancelled" && o.payment?.status === "refund_pending";
  const isRefunded = o.status === "cancelled" && o.payment?.status === "refunded";
  const headline = isExpired ? "Orden vencida"
    : isReview ? (o.payment?.status === "approved" ? "Pago recibido, pedido en revisión" : "Pedido en revisión")
    : isRefundPending ? "Orden cancelada; reembolso en proceso"
    : isRefunded ? "Reembolso registrado"
    : isSuccess ? "¡Gracias por tu compra!"
    : isPending ? "Procesando tu pago…" : "Pago no completado";
  const description = isExpired ? "La reserva de tu orden venció. Vuelve a productos para iniciar una nueva compra. No reintentes pagar esta referencia."
    : isReview ? "Estamos revisando la disponibilidad de tu pedido. No necesitas realizar otro pago."
    : isRefundPending ? "Tu pedido permanece cancelado. El reembolso está en proceso; no realices otro pago para esta orden."
    : isRefunded ? "Registramos el reembolso de tu pago. Tu pedido permanece cancelado."
    : isSuccess ? "Tu pedido está confirmado"
    : isPending ? "Estamos esperando la confirmación del pago." : "El pago no fue completado.";

  return (
    <div className="container py-12 max-w-3xl">
      {/* Header */}
      <div className="text-center space-y-3 mb-10" aria-live="polite">
        {isPending || isExpired || isReview || isRefundPending || isRefunded ? (
          <Schedule className="h-14 w-14 mx-auto text-muted-foreground" aria-hidden="true" />
        ) : isSuccess ? (
          <CheckCircle
            className="h-14 w-14 mx-auto text-foreground"
            data-testid="successful-payment-icon"
          />
        ) : (
          <Cancel
            className="h-14 w-14 mx-auto text-destructive"
            data-testid="cancelled-payment-icon"
          />
        )}
        <h1 className="t-display text-foreground">
          {headline}
        </h1>
        <p className="text-sm font-body text-muted-foreground">
          {description}
        </p>
        <OrderStatusPill status={o.status} />
        <OrderPaymentStatus payment={o.payment} />
        {isPending && <OrderReservationStatus reservation={o.reservation} />}
        <p className="text-xs font-body text-muted-foreground">
          Referencia: {o.reference}
        </p>
        <p className="text-xs font-body text-muted-foreground">
          {formatDate(o.createdAt)}
        </p>
      </div>

      {/* Two-column detail */}
      <div className="grid md:grid-cols-2 gap-6 mb-8">
        {/* Order summary */}
        <div
          className="bg-white rounded-xl p-5 space-y-3"
          style={{ boxShadow: "0 20px 40px rgba(48,51,46,0.05)" }}
        >
          <h2 className="font-heading text-lg text-foreground">
            Resumen de tu pedido
          </h2>
          {o.items.map((item) => (
            <div key={item.id} className="flex items-center gap-3">
              <div className="flex-1">
                <p className="text-xs font-body font-medium text-foreground">
                  {item.nameSnapshot} ×{item.quantity}
                </p>
              </div>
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
            <span className="text-base font-semibold text-foreground">
              {formatCop(o.total)}
            </span>
          </div>
        </div>

        {/* Delivery address */}
        <div
          className="bg-white rounded-xl p-5 space-y-2"
          style={{ boxShadow: "0 20px 40px rgba(48,51,46,0.05)" }}
        >
          <h2 className="font-heading text-lg text-foreground">
            Dirección de Entrega
          </h2>
          <p className="text-sm font-body text-foreground">
            {o.shippingAddress?.fullName}
          </p>
          <p className="text-sm font-body text-muted-foreground">
            {o.shippingAddress?.address}
          </p>
          <p className="text-sm font-body text-muted-foreground">
            {o.shippingAddress?.city}, Colombia
          </p>
        </div>
      </div>

      {/* CTAs */}
      <div className="flex flex-col sm:flex-row gap-3 justify-center">
        <ResumePaymentButton order={o} onUnavailable={() => order.refetch()} />
        <Link
          href="/productos"
          className="inline-flex h-12 px-8 items-center justify-center rounded-full bg-primary text-primary-foreground font-body text-sm font-medium hover:opacity-90 transition-opacity"
        >
          Seguir comprando
        </Link>
        <Link
          href="/mi-cuenta/pedidos"
          className="inline-flex h-12 px-8 items-center justify-center rounded-full border border-border font-body text-sm font-medium hover:bg-muted transition-colors"
        >
          Ver mis pedidos
        </Link>
      </div>

      {isPending && (
        <p className="mt-6 text-xs font-body text-muted-foreground text-center">
          Esta página se actualiza automáticamente cada pocos segundos.
        </p>
      )}
    </div>
  );
}

export default function ConfirmationPage() {
  return (
    <Suspense
      fallback={
        <div className="container py-20 text-center">
          <p className="text-sm font-body text-muted-foreground">Cargando…</p>
        </div>
      }
    >
      <ConfirmationContent />
    </Suspense>
  );
}
