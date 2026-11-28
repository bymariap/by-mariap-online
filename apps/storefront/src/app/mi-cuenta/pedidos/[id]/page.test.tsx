import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import OrderDetailPage from "./page";

const { apiGet, apiPost } = vi.hoisted(() => ({ apiGet: vi.fn(), apiPost: vi.fn() }));

vi.mock("next/navigation", () => ({ useParams: () => ({ id: "order-1" }) }));
vi.mock("@/lib/api/client", () => ({ api: { get: apiGet, post: apiPost } }));

const order = {
  id: "order-1", reference: "ORDER-123", status: "paid" as const, customerId: "customer-1",
  guestEmail: null, guestPhone: null, subtotal: 80000, shippingCost: 12000, total: 92000,
  shippingAddress: { fullName: "María Pérez", phone: "3001234567", address: "Calle 10 # 20-30", city: "Medellín", notes: "Portería" },
  shippingMethod: "Envío", items: [{ id: "item-1", productId: "product-1", nameSnapshot: "Masaje facial", quantity: 2, unitPriceSnapshot: 40000 }],
  createdAt: "2026-08-24T00:00:00.000Z", updatedAt: "2026-08-24T00:00:00.000Z",
};

function renderPage(initialError?: Error) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, refetchOnMount: false } } });
  if (initialError) {
    queryClient.getQueryCache().build(queryClient, {
      queryKey: ["me-order", "order-1"],
      queryFn: apiGet,
    }).setState({
      error: initialError,
      errorUpdateCount: 1,
      errorUpdatedAt: Date.now(),
      fetchStatus: "idle",
      status: "error",
    });
  }
  return render(<QueryClientProvider client={queryClient}><OrderDetailPage /></QueryClientProvider>);
}

describe("OrderDetailPage", () => {
  beforeEach(() => apiGet.mockReset());

  it("muestra una carga segura mientras obtiene el pedido", async () => {
    apiGet.mockResolvedValue(order);
    renderPage();

    expect(screen.getByText("Cargando pedido…")).toBeInTheDocument();
    await screen.findByRole("heading", { name: "ORDER-123" });
  });

  it("muestra artículos, totales, dirección y estado obtenidos del detalle protegido", async () => {
    apiGet.mockResolvedValue(order);
    renderPage();

    expect(await screen.findByRole("heading", { name: "ORDER-123" })).toBeInTheDocument();
    expect(screen.getByText("Masaje facial ×2")).toBeInTheDocument();
    expect(screen.getByText("Calle 10 # 20-30")).toBeInTheDocument();
    expect(screen.getByText("Pagado")).toBeInTheDocument();
    expect(apiGet).toHaveBeenCalledWith("/me/orders/order-1");
    expect(screen.getByRole("link", { name: /volver a mis pedidos/i })).toHaveAttribute("href", "/mi-cuenta/pedidos");
  });

  it("muestra una recuperación segura cuando el pedido no existe", async () => {
    renderPage(Object.assign(new Error("Not Found"), { status: 404 }));

    expect(screen.getByText(/no encontramos este pedido/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /volver a mis pedidos/i })).toHaveAttribute("href", "/mi-cuenta/pedidos");
  });

  it("pide iniciar sesión, con retorno al pedido, cuando la sesión expiró", async () => {
    renderPage(Object.assign(new Error("Unauthorized"), { status: 401, body: { code: "SESSION_EXPIRED" } }));

    expect(screen.getByText("Tu sesión expiró. Inicia sesión para ver tu pedido.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /inicia sesión/i })).toHaveAttribute(
      "href",
      `/login?next=${encodeURIComponent("/mi-cuenta/pedidos/order-1")}`,
    );
  });

  it("ofrece completar el pago solo si el pedido sigue pendiente con reserva vigente", async () => {
    const pending = {
      ...order,
      status: "pending" as const,
      payment: { provider: "wompi", status: "pending", providerTxId: null, amount: 92000, currency: "COP", updatedAt: order.updatedAt },
      reservation: { status: "active", expiresAt: new Date(Date.now() + 600_000).toISOString() },
    };
    apiGet.mockResolvedValue(pending);
    renderPage();
    expect(await screen.findByRole("button", { name: /completar pago/i })).toBeEnabled();
  });

  it("oculta completar pago en pedidos pagados", async () => {
    apiGet.mockResolvedValue(order);
    renderPage();
    await screen.findByRole("heading", { name: "ORDER-123" });
    expect(screen.queryByRole("button", { name: /completar pago/i })).not.toBeInTheDocument();
  });

  it("permite reintentar un error temporal", async () => {
    apiGet.mockRejectedValueOnce(new Error("Network error")).mockResolvedValueOnce(order);
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole("button", { name: /reintentar/i }));
    expect(await screen.findByRole("heading", { name: "ORDER-123" })).toBeInTheDocument();
  });

  it.each([
    ["expired", "expired", "Orden vencida", "Pago vencido"],
    ["payment_review", "approved", "Pedido en revisión", "Pago recibido"],
    ["cancelled", "refund_pending", "Cancelado", "Reembolso en proceso"],
    ["cancelled", "refunded", "Cancelado", "Reembolso registrado"],
  ])("separa estado de pedido %s del pago %s", async (status, paymentStatus, orderLabel, paymentLabel) => {
    apiGet.mockResolvedValue({ ...order, status, payment: { provider: "wompi", status: paymentStatus, providerTxId: "tx-1", amount: 92000, currency: "COP", updatedAt: order.updatedAt }, reservation: null });
    renderPage();
    expect(await screen.findByText(orderLabel)).toBeInTheDocument();
    expect(screen.getByText(paymentLabel)).toBeInTheDocument();
    expect(screen.queryByText(/pago no completado/i)).not.toBeInTheDocument();
    expect(apiGet).toHaveBeenCalledWith("/me/orders/order-1");
  });
});
