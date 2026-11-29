import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { CancelOrderDialog } from "./cancel-order-dialog";

describe("CancelOrderDialog", () => {
  it("uses complete Spanish reason labels and requires a note only for Otro motivo", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<CancelOrderDialog open onOpenChange={vi.fn()} onSubmit={onSubmit} isSubmitting={false} />);

    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Solicitud del cliente", "Problema de inventario", "Problema de pago",
      "Pedido duplicado", "Riesgo de fraude", "Otro motivo",
    ]);
    await user.selectOptions(screen.getByLabelText("Motivo de cancelación"), "other");
    await user.click(screen.getByRole("button", { name: "Confirmar cancelación" }));
    expect(screen.getByText("Describe el motivo de la cancelación.")).toBeInTheDocument();

    expect(onSubmit).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText(/Nota del motivo/), "  Pedido duplicado por teléfono ");
    await user.click(screen.getByRole("button", { name: "Confirmar cancelación" }));
    expect(onSubmit).toHaveBeenCalledWith({ reasonCode: "other", note: "Pedido duplicado por teléfono" });
  });

  it("disables controls while submitting and exposes an accessible labelled dialog", () => {
    render(<CancelOrderDialog open onOpenChange={vi.fn()} onSubmit={vi.fn()} isSubmitting />);

    expect(screen.getByRole("dialog", { name: "Cancelar pedido" })).toBeInTheDocument();
    expect(screen.getByLabelText("Motivo de cancelación")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancelando…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cerrar diálogo" })).toBeDisabled();
  });
});
