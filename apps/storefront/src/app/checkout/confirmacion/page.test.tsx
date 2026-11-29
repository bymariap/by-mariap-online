import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ConfirmationPage from "./page";
import type { OrderDTO, PaymentStatus } from "@bymariap/types";

const { apiGet, apiPost, ApiError } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  ApiError: class ApiError extends Error {
    constructor(public status: number, public body: unknown, message: string) {
      super(message);
    }
  },
}));
let searchParams = new URLSearchParams(
  "orderRef=ORDER-123&id=transaction-123&env=test",
);

vi.mock("next/navigation", () => ({
  useSearchParams: () => searchParams,
}));
vi.mock("@/lib/api/client", () => ({
  api: { get: apiGet, post: apiPost },
  ApiError,
}));

const pendingOrder: OrderDTO = {
  id: "order-1",
  reference: "ORDER-123",
  status: "pending" as const,
  customerId: null,
  guestEmail: "private@example.com",
  guestPhone: "3001234567",
  subtotal: 80000,
  shippingCost: 12000,
  total: 92000,
  shippingAddress: { fullName: "María Pérez", phone: "3001234567", address: "Calle privada", city: "Medellín" },
  shippingMethod: "Envío",
  items: [{ id: "item-1", productId: "product-1", nameSnapshot: "Producto privado", quantity: 1, unitPriceSnapshot: 80000 }],
  createdAt: "2026-08-24T00:00:00.000Z",
  updatedAt: "2026-08-24T00:00:00.000Z",
  payment: null,
  reservation: null,
};

function payment(status: PaymentStatus): NonNullable<OrderDTO["payment"]> {
  return { provider: "wompi", status, providerTxId: "tx-1", amount: 92000, currency: "COP", updatedAt: pendingOrder.updatedAt };
}

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ConfirmationPage />
    </QueryClientProvider>,
  );
}

describe("ConfirmationPage", () => {
  beforeEach(() => {
    apiGet.mockReset();
    searchParams = new URLSearchParams(
      "orderRef=ORDER-123&id=transaction-123&env=test",
    );
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("vuelve a consultar cada 3000 ms mientras el pedido sigue pendiente", async () => {
    vi.useFakeTimers();
    apiGet.mockResolvedValue(pendingOrder);
    renderPage();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByText("Procesando tu pago…")).toBeInTheDocument();
    expect(apiGet).toHaveBeenCalledTimes(1);
    expect(apiGet).toHaveBeenCalledWith("/store/orders/ORDER-123");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(apiGet).toHaveBeenCalledTimes(2);
  });

  it.each(["paid", "preparing", "shipped", "delivered", "cancelled"] as const)("deja de consultar cuando el pedido está %s", async (status) => {
    vi.useFakeTimers();
    apiGet.mockResolvedValue({ ...pendingOrder, status });
    renderPage();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(9000);
    });
    expect(apiGet).toHaveBeenCalledTimes(1);
  });

  it("usa una señal de cancelación, no un icono de éxito, cuando el pago no se completa", async () => {
    apiGet.mockResolvedValue({ ...pendingOrder, status: "cancelled" });
    renderPage();

    expect(await screen.findByText("Pago no completado")).toBeInTheDocument();
    expect(screen.getByTestId("cancelled-payment-icon")).toBeInTheDocument();
    expect(screen.queryByTestId("successful-payment-icon")).not.toBeInTheDocument();
  });

  it("oculta los datos y ofrece una salida segura cuando no existe o no pertenece al visitante", async () => {
    apiGet.mockRejectedValue(new ApiError(404, null, "Not Found"));
    renderPage();

    expect(await screen.findByText(/no pudimos encontrar un pedido asociado/i)).toBeInTheDocument();
    expect(screen.queryByText("Producto privado")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /volver a productos/i })).toHaveAttribute("href", "/productos");
  });

  it("pide iniciar sesión, con retorno a la misma URL, cuando la sesión expiró", async () => {
    apiGet.mockRejectedValue(new ApiError(401, { code: "SESSION_EXPIRED" }, "Unauthorized"));
    renderPage();

    expect(await screen.findByText("Tu sesión expiró. Inicia sesión para ver tu pedido.")).toBeInTheDocument();
    expect(screen.queryByText(/no encontramos tu pedido/i)).not.toBeInTheDocument();
    const link = screen.getByRole("link", { name: /inicia sesión/i });
    expect(link).toHaveAttribute(
      "href",
      `/login?next=${encodeURIComponent("/checkout/confirmacion?orderRef=ORDER-123&id=transaction-123&env=test")}`,
    );
  });

  it("ofrece completar el pago de un pedido pendiente con reserva vigente", async () => {
    apiGet.mockResolvedValue({
      ...pendingOrder,
      payment: payment("pending"),
      reservation: { status: "active", expiresAt: new Date(Date.now() + 600_000).toISOString() },
    });
    renderPage();

    expect(await screen.findByRole("button", { name: /completar pago/i })).toBeEnabled();
  });

  it("no ofrece completar el pago cuando el pedido ya no está pendiente o la reserva venció", async () => {
    apiGet.mockResolvedValue({
      ...pendingOrder,
      status: "expired",
      payment: payment("pending"),
      reservation: { status: "released", expiresAt: new Date(Date.now() + 600_000).toISOString() },
    });
    renderPage();

    await screen.findByRole("heading", { name: "Orden vencida" });
    expect(screen.queryByRole("button", { name: /completar pago/i })).not.toBeInTheDocument();
  });

  it("vuelve a consultar el pedido cuando el pago ya no está disponible", async () => {
    apiGet.mockResolvedValueOnce({
      ...pendingOrder,
      payment: payment("pending"),
      reservation: { status: "active", expiresAt: new Date(Date.now() + 600_000).toISOString() },
    }).mockResolvedValue({ ...pendingOrder, status: "expired", payment: payment("pending"), reservation: null });
    apiPost.mockRejectedValue(new ApiError(409, { code: "ORDER_EXPIRED" }, "Conflict"));
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole("button", { name: /completar pago/i }));

    expect(await screen.findByRole("heading", { name: "Orden vencida" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /completar pago/i })).not.toBeInTheDocument();
  });

  it("permite reintentar un error temporal de consulta", async () => {
    apiGet.mockRejectedValueOnce(new Error("Network error")).mockResolvedValueOnce(pendingOrder);
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole("button", { name: /reintentar/i }));
    expect(await screen.findByText("Procesando tu pago…")).toBeInTheDocument();
  });

  it.each([
    { status: "expired", paymentStatus: "expired", heading: "Orden vencida" },
    { status: "payment_review", paymentStatus: "approved", heading: "Pago recibido, pedido en revisión" },
    { status: "cancelled", paymentStatus: "refund_pending", heading: "Orden cancelada; reembolso en proceso" },
    { status: "cancelled", paymentStatus: "refunded", heading: "Reembolso registrado" },
    ...(["paid", "preparing", "shipped", "delivered"] as const).map((status) => ({ status, paymentStatus: "approved" as const, heading: "¡Gracias por tu compra!" })),
  ] as const)("distingue $status + $paymentStatus y detiene polling después de pending", async ({ status, paymentStatus, heading }) => {
    vi.useFakeTimers();
    apiGet.mockResolvedValueOnce(pendingOrder).mockResolvedValue({ ...pendingOrder, status, payment: payment(paymentStatus) });
    renderPage();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(screen.getByRole("heading", { name: "Procesando tu pago…" })).toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(3001); });
    expect(screen.getByRole("heading", { name: heading })).toBeInTheDocument();
    expect(screen.queryByText("Pago no completado")).not.toBeInTheDocument();
    expect(screen.queryByTestId("cancelled-payment-icon")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /reintentar.*pago/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/se actualiza automáticamente/)).not.toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(9000); });
    expect(apiGet).toHaveBeenCalledTimes(2);
  });

  it("muestra el plazo de reserva del backend sin asumir que el pago fue recibido", async () => {
    apiGet.mockResolvedValue({ ...pendingOrder, payment: payment("pending"), reservation: { status: "active", expiresAt: "2026-09-04T18:30:00.000Z" } });
    renderPage();
    expect(await screen.findByText(/Reserva vigente hasta/)).toBeInTheDocument();
    expect(screen.getByText(/Reserva vigente hasta/).querySelector("time")).toHaveAttribute("dateTime", "2026-09-04T18:30:00.000Z");
    expect(screen.queryByTestId("successful-payment-icon")).not.toBeInTheDocument();
  });
});
