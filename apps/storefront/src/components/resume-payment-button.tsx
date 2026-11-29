"use client";

import { useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api/client";
import { endpoints } from "@/lib/api/endpoints";
import { apiErrorCode, apiErrorStatus } from "@/lib/api-errors";
import { redirectToWompi } from "@/lib/payments";
import type { OrderDTO, PaymentIntentDTO } from "@bymariap/types";

/** True while the buyer can still pay this order: pending, unpaid, reservation alive. */
export function canResumePayment(order: OrderDTO, now: Date = new Date()): boolean {
  if (order.status !== "pending" || order.payment?.status !== "pending") return false;
  const reservation = order.reservation;
  if (reservation?.status !== "active" || !reservation.expiresAt) return false;
  return new Date(reservation.expiresAt).getTime() > now.getTime();
}

export function ResumePaymentButton({
  order,
  onUnavailable,
}: {
  order: OrderDTO;
  /** Called when the API says the order can no longer be paid; refetch the order. */
  onUnavailable: () => void | Promise<unknown>;
}) {
  const [busy, setBusy] = useState(false);

  if (!canResumePayment(order)) return null;

  async function resume() {
    if (busy) return;
    setBusy(true);
    try {
      const intent = await api.post<PaymentIntentDTO>(
        endpoints.storePayIntent(order.reference),
      );
      // Keep the button disabled: the browser is navigating to Wompi.
      redirectToWompi(intent, order.reference);
    } catch (error) {
      const code = apiErrorCode(error);
      if (
        apiErrorStatus(error) === 409 &&
        (code === "ORDER_EXPIRED" || code === "RESERVATION_INACTIVE")
      ) {
        await onUnavailable();
      } else {
        toast.error(
          error instanceof Error ? error.message : "No pudimos iniciar el pago",
        );
      }
      setBusy(false);
    }
  }

  return (
    <button
      type="button"
      onClick={resume}
      disabled={busy}
      className="inline-flex h-12 px-8 items-center justify-center rounded-full bg-primary text-primary-foreground font-body text-sm font-medium hover:opacity-90 transition-opacity disabled:opacity-50"
    >
      {busy ? "Redirigiendo…" : "Completar pago"}
    </button>
  );
}
