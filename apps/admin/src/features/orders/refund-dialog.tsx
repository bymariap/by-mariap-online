import { FormEvent, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { RecordRefundInput } from "./api";

export function RefundDialog({ open, onOpenChange, onSubmit, isSubmitting, message }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (input: RecordRefundInput) => void;
  isSubmitting: boolean;
  message?: string | null;
}) {
  const initialFocusRef = useRef<HTMLInputElement>(null);
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSubmitting) return;
    const refundReference = reference.trim();
    if (!refundReference) {
      setValidationError("Ingresa la referencia del reembolso realizado.");
      return;
    }
    setValidationError(null);
    const trimmedNote = note.trim();
    onSubmit({ refundReference, ...(trimmedNote ? { note: trimmedNote } : {}) });
  }

  return <Dialog open={open} onOpenChange={onOpenChange} title="Registrar reembolso" initialFocusRef={initialFocusRef} dismissible={!isSubmitting}>
    <form className="space-y-4" onSubmit={submit}>
      <p className="text-sm text-muted-foreground">Registra la referencia del reembolso que ya fue realizado fuera de este panel.</p>
      <div>
        <label className="mb-1 block text-sm font-medium" htmlFor="refund-reference">Referencia del reembolso</label>
        <Input className="min-h-11" ref={initialFocusRef} id="refund-reference" aria-required="true" aria-invalid={Boolean(validationError)} aria-describedby={validationError ? "refund-error" : undefined} value={reference} disabled={isSubmitting} onChange={(event) => { setReference(event.target.value); setValidationError(null); }} />
        {validationError && <p id="refund-error" className="mt-1 text-sm text-destructive" role="alert">{validationError}</p>}
      </div>
      {message && <p role="status" aria-live="polite" className="text-sm">{message}</p>}
      <div>
        <label className="mb-1 block text-sm font-medium" htmlFor="refund-note">Nota del reembolso (opcional)</label>
        <Textarea id="refund-note" value={note} disabled={isSubmitting} onChange={(event) => setNote(event.target.value)} />
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        <Button className="min-h-11" type="button" variant="outline" disabled={isSubmitting} onClick={() => onOpenChange(false)}>Volver</Button>
        <Button className="min-h-11" type="submit" disabled={isSubmitting}>{isSubmitting ? "Registrando…" : "Registrar reembolso"}</Button>
      </div>
    </form>
  </Dialog>;
}
