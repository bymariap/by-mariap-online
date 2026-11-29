import { ReactNode, RefObject, useEffect, useId, useRef } from "react";
import { cn } from "@/lib/utils";

export interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  children: ReactNode;
  className?: string;
  initialFocusRef?: RefObject<HTMLElement | null>;
  dismissible?: boolean;
}

export function Dialog({
  open,
  onOpenChange,
  title,
  children,
  className,
  initialFocusRef,
  dismissible = true,
}: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const lastActiveElement = useRef<HTMLElement | null>(null);
  const titleId = useId();

  // Conditional consumers remove the dialog without a native close event.
  useEffect(() => () => {
    lastActiveElement.current?.focus();
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) {
      lastActiveElement.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      el.showModal();
      queueMicrotask(() => initialFocusRef?.current?.focus());
    }
    if (!open && el.open) el.close();
  }, [open, initialFocusRef]);

  function restoreFocus() {
    lastActiveElement.current?.focus();
    lastActiveElement.current = null;
  }

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(event) => { if (!dismissible) event.preventDefault(); }}
      onClose={() => { restoreFocus(); onOpenChange(false); }}
      className={cn(
        "rounded-lg p-0 backdrop:bg-black/40 w-full max-w-lg",
        className,
      )}
    >
      <div className="p-6 space-y-4">
        <header className="flex justify-between items-center">
          <h2 className="text-lg font-semibold" id={titleId}>{title}</h2>
          <button
            type="button"
            disabled={!dismissible}
            aria-label="Cerrar diálogo"
            onClick={() => onOpenChange(false)}
            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md px-3 text-sm text-muted-foreground hover:bg-muted focus:outline-none focus:ring-2 focus:ring-primary/30"
          >
            Cerrar
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}
