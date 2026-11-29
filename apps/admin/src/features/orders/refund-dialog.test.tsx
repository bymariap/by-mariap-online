import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { RefundDialog } from "./refund-dialog";

describe("RefundDialog", () => {
  it("requires a reference, keeps an optional note, and never asks for an upload", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<RefundDialog open onOpenChange={vi.fn()} onSubmit={onSubmit} isSubmitting={false} />);

    await user.click(screen.getByRole("button", { name: "Registrar reembolso" }));
    expect(screen.getByText("Ingresa la referencia del reembolso realizado.")).toBeInTheDocument();
    expect(screen.queryByLabelText(/archivo|comprobante/i)).not.toBeInTheDocument();
    await user.type(screen.getByLabelText("Referencia del reembolso"), "  BANK-42 ");
    expect(onSubmit).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText(/Nota del reembolso/), "  Confirmado por tesorería ");
    await user.click(screen.getByRole("button", { name: "Registrar reembolso" }));
    expect(onSubmit).toHaveBeenCalledWith({ refundReference: "BANK-42", note: "Confirmado por tesorería" });
  });

  it("disables submission while the result is being recorded", () => {
    render(<RefundDialog open onOpenChange={vi.fn()} onSubmit={vi.fn()} isSubmitting />);
    expect(screen.getByRole("button", { name: "Registrando…" })).toBeDisabled();
    expect(screen.getByLabelText("Referencia del reembolso")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cerrar diálogo" })).toBeDisabled();
  });
});
