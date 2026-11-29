import { FormEvent, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { CancelOrderInput } from "./api";

export const cancellationReasons = [
  { value: "customer_request", label: "Solicitud del cliente" },
  { value: "stock_issue", label: "Problema de inventario" },
  { value: "payment_issue", label: "Problema de pago" },
  { value: "duplicate_order", label: "Pedido duplicado" },
  { value: "fraud_risk", label: "Riesgo de fraude" },
  { value: "other", label: "Otro motivo" },
] as const;

// Includes codes written by the system/provider, which admins cannot select.
export const cancellationReasonLabels: Record<string, string> = {
  ...Object.fromEntries(cancellationReasons.map((reason) => [reason.value, reason.label])),
  reservation_timeout: "Vencimiento de la reserva",
  payment_declined: "Pago rechazado",
  payment_voided: "Pago anulado",
  payment_error: "Error en el pago",
};

export function CancelOrderDialog({ open, onOpenChange, onSubmit, isSubmitting, message }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (input: CancelOrderInput) => void;
  isSubmitting: boolean;
  message?: string | null;
}) {
  const initialFocusRef = useRef<HTMLSelectElement>(null);
  const [reasonCode, setReasonCode] = useState<(typeof cancellationReasons)[number]["value"]>("customer_request");
  const [note, setNote] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSubmitting) return;
    const trimmedNote = note.trim();
    if (reasonCode === "other" && !trimmedNote) {
      setValidationError("Describe el motivo de la cancelación.");
      return;
    }
    setValidationError(null);
    onSubmit({ reasonCode, ...(trimmedNote ? { note: trimmedNote } : {}) });
  }

  return <Dialog open={open} onOpenChange={onOpenChange} title="Cancelar pedido" initialFocusRef={initialFocusRef} dismissible={!isSubmitting}>
    <form className="space-y-4" onSubmit={submit}>
      <p className="text-sm text-muted-foreground">Esta acción no se puede deshacer. El sistema confirmará si el pedido aún puede cancelarse.</p>
      <div>
        <label className="mb-1 block text-sm font-medium" htmlFor="cancellation-reason">Motivo de cancelación</label>
        <Select className="min-h-11" ref={initialFocusRef} id="cancellation-reason" value={reasonCode} disabled={isSubmitting} onChange={(event) => { setReasonCode(event.target.value as typeof reasonCode); setValidationError(null); }}>
          {cancellationReasons.map((reason) => <option key={reason.value} value={reason.value}>{reason.label}</option>)}
        </Select>
      </div>
      <div>
        <label className="mb-1 block text-sm font-medium" htmlFor="cancellation-note">Nota del motivo{reasonCode === "other" ? " (obligatoria)" : " (opcional)"}</label>
        <Textarea id="cancellation-note" aria-required={reasonCode === "other"} aria-invalid={Boolean(validationError)} aria-describedby={validationError ? "cancellation-error" : undefined} value={note} disabled={isSubmitting} onChange={(event) => { setNote(event.target.value); setValidationError(null); }} />
        {validationError && <p id="cancellation-error" className="mt-1 text-sm text-destructive" role="alert">{validationError}</p>}
      </div>
      {message && <p role="status" aria-live="polite" className="text-sm">{message}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button className="min-h-11" type="button" variant="outline" disabled={isSubmitting} onClick={() => onOpenChange(false)}>Volver</Button>
        <Button className="min-h-11" type="submit" variant="destructive" disabled={isSubmitting}>{isSubmitting ? "Cancelando…" : "Confirmar cancelación"}</Button>
      </div>
    </form>
  </Dialog>;
}
