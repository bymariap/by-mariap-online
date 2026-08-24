import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OrderAdminDTO } from "@bymariap/types";
import { OrderDetailPage } from "@/features/orders/order-detail-page";
import { ordersApi } from "@/features/orders/api";
import { useAuth } from "@/features/auth/auth-context";

vi.mock("@/features/orders/api", () => ({
  ordersApi: { get: vi.fn(), setStatus: vi.fn() },
}));

vi.mock("@/features/auth/auth-context", () => ({ useAuth: vi.fn() }));

const getOrder = vi.mocked(ordersApi.get);
const setStatus = vi.mocked(ordersApi.setStatus);
const mockedUseAuth = vi.mocked(useAuth);

const order: OrderAdminDTO = {
  id: "order-1",
  reference: "BMP-20260823-001",
  status: "paid",
  customerId: "customer-1",
  guestEmail: null,
  guestPhone: null,
  subtotal: 90000,
  shippingCost: 9000,
  total: 99000,
  shippingAddress: {
    fullName: "María Pérez",
    phone: "3001234567",
    address: "Calle 12 # 34-56",
    city: "Bogotá",
    notes: "Dejar en portería",
  },
  shippingMethod: "Envío nacional",
  items: [
    { id: "item-1", productId: "product-1", nameSnapshot: "Vestido Aura", quantity: 2, unitPriceSnapshot: 45000 },
  ],
  createdAt: "2026-08-23T15:00:00.000Z",
  updatedAt: "2026-08-23T15:05:00.000Z",
  customer: { id: "customer-1", fullName: "María Pérez", email: "maria@example.com", phone: "3001234567", kind: "registered" },
  payment: { provider: "wompi", status: "approved", providerTxId: "12345", amount: 99000, currency: "COP", updatedAt: "2026-08-23T15:05:00.000Z" },
  allowedNextStatuses: ["preparing"],
};

function renderPage(initialEntry = "/pedidos/order-1") {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route path="/pedidos" element={<p>Listado de pedidos</p>} />
          <Route path="/pedidos/:id" element={<OrderDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("OrderDetailPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getOrder.mockResolvedValue(order);
    mockedUseAuth.mockReturnValue({
      user: { id: "operator-1", email: "operator@example.com", fullName: "Operadora", phone: null, role: { id: "ops", name: "operations" }, specialist: null, permissions: ["orders:read", "orders:write:status"] },
      loading: false,
      login: vi.fn(),
      logout: vi.fn(),
    });
  });

  it("muestra datos operativos reales, totales y progreso sin fechas inventadas", async () => {
    renderPage();

    expect(await screen.findByRole("heading", { name: "Pedido BMP-20260823-001" })).toBeInTheDocument();
    expect(screen.getByText("Vestido Aura")).toBeInTheDocument();
    expect(screen.getByText(/2 × \$\s?45\.000/)).toBeInTheDocument();
    expect(screen.getAllByText(/\$\s?90\.000/).length).toBeGreaterThan(0);
    expect(screen.getByText(/\$\s?9\.000/)).toBeInTheDocument();
    expect(screen.getAllByText(/\$\s?99\.000/).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("María Pérez")).toBeInTheDocument();
    expect(screen.getByText("maria@example.com")).toBeInTheDocument();
    expect(screen.getByText("Dejar en portería")).toBeInTheDocument();
    expect(screen.getByText("Pago aprobado")).toBeInTheDocument();
    expect(screen.getByText("Wompi")).toBeInTheDocument();
    expect(screen.getByText("Marcar en preparación")).toBeInTheDocument();
    expect(screen.queryByText(/23 de agosto.*preparación/i)).not.toBeInTheDocument();
  });

  it("muestra el siguiente paso exclusivamente cuando la API lo autoriza", async () => {
    getOrder.mockResolvedValueOnce({ ...order, status: "preparing", allowedNextStatuses: ["shipped"] });
    renderPage();

    expect(await screen.findByRole("button", { name: "Marcar como enviado" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Preparar pedido" })).not.toBeInTheDocument();
    expect(screen.queryByText("Cancelar pedido")).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  });

  it("no expone acciones para estados inesperados ni terminales", async () => {
    getOrder.mockResolvedValueOnce({ ...order, status: "delivered", allowedNextStatuses: ["cancelled"] });
    renderPage();

    await screen.findAllByText("Entregado");
    expect(screen.queryByRole("button", { name: /pedido|enviado|entregado/i })).not.toBeInTheDocument();
    expect(screen.queryByText("Cancelar pedido")).not.toBeInTheDocument();
  });

  it("deshabilita la transición en curso, anuncia éxito y refresca el detalle", async () => {
    const user = userEvent.setup();
    let resolve!: (value: OrderAdminDTO) => void;
    setStatus.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    getOrder.mockResolvedValueOnce(order).mockResolvedValueOnce({ ...order, status: "preparing", allowedNextStatuses: ["shipped"] });
    renderPage();

    const button = await screen.findByRole("button", { name: "Marcar en preparación" });
    await user.click(button);
    expect(button).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent("Actualizando pedido…");

    resolve({ ...order, status: "preparing", allowedNextStatuses: ["shipped"] });
    expect(await screen.findByRole("status")).toHaveTextContent("Pedido actualizado.");
    await waitFor(() => expect(getOrder).toHaveBeenCalledTimes(2));
    expect(setStatus).toHaveBeenCalledWith("order-1", "preparing");
  });

  it("diferencia acceso denegado, inexistencia y error recuperable", async () => {
    getOrder.mockRejectedValueOnce({ status: 403 });
    renderPage();
    expect(await screen.findByText("No tienes permiso para ver este pedido.")).toBeInTheDocument();

    getOrder.mockRejectedValueOnce({ status: 404 });
    renderPage();
    expect(await screen.findByText("No encontramos este pedido.")).toBeInTheDocument();

    getOrder.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(order);
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Reintentar" }));
    expect(await screen.findByText("Vestido Aura")).toBeInTheDocument();
  });

  it("ante un conflicto informa el cambio y recarga sin repetir la transición", async () => {
    const user = userEvent.setup();
    setStatus.mockRejectedValueOnce({ status: 409 });
    getOrder.mockResolvedValueOnce(order).mockResolvedValueOnce({ ...order, status: "preparing", allowedNextStatuses: ["shipped"] });
    renderPage();

    await user.click(await screen.findByRole("button", { name: "Marcar en preparación" }));
    expect(await screen.findByRole("status")).toHaveTextContent("El pedido cambió mientras lo revisabas.");
    await waitFor(() => expect(getOrder).toHaveBeenCalledTimes(2));
    expect(setStatus).toHaveBeenCalledTimes(1);
  });

  it("presenta la compra invitada, el pago pendiente y el estado cancelado sin inventar hitos", async () => {
    getOrder.mockResolvedValueOnce({
      ...order,
      status: "pending",
      customerId: null,
      guestEmail: "invitada@example.com",
      guestPhone: "3107654321",
      customer: { id: null, fullName: "Ana Invitada", email: "invitada@example.com", phone: "3107654321", kind: "guest" },
      payment: { ...order.payment!, status: "pending", providerTxId: null },
      allowedNextStatuses: [],
    });
    renderPage();
    expect(await screen.findByText("Compra como invitado")).toBeInTheDocument();
    expect(screen.getByText("Esperando confirmación de Wompi para iniciar la preparación.")).toBeInTheDocument();
    expect(screen.getByText("Pago pendiente")).toBeInTheDocument();

    getOrder.mockResolvedValueOnce({ ...order, status: "cancelled", allowedNextStatuses: [] });
    renderPage();
    expect(await screen.findByText("Este pedido fue cancelado.")).toBeInTheDocument();
    expect(screen.queryByText(/\d{1,2} de agosto.*cancelado/i)).not.toBeInTheDocument();
  });

  it("ofrece únicamente la acción de entrega autorizada", async () => {
    getOrder.mockResolvedValueOnce({ ...order, status: "shipped", allowedNextStatuses: ["delivered"] });
    renderPage();
    expect(await screen.findByRole("button", { name: "Marcar como entregado" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Marcar como enviado" })).not.toBeInTheDocument();
  });

  it("muestra el error de mutación y refresca el detalle sin repetir la transición", async () => {
    const user = userEvent.setup();
    setStatus.mockRejectedValueOnce(new Error("offline"));
    getOrder.mockResolvedValueOnce(order).mockResolvedValueOnce(order);
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Marcar en preparación" }));
    expect(await screen.findByRole("status")).toHaveTextContent("No pudimos actualizar el pedido.");
    await waitFor(() => expect(getOrder).toHaveBeenCalledTimes(2));
    expect(setStatus).toHaveBeenCalledTimes(1);
  });

  it("devuelve al listado filtrado y usa el fallback seguro en un 404", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    getOrder.mockResolvedValueOnce(order);
    const filtered = render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[{ pathname: "/pedidos/order-1", state: { backTo: "/pedidos?status=paid&page=2" } }]}>
          <Routes><Route path="/pedidos/:id" element={<OrderDetailPage />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect((await screen.findByRole("link", { name: "Volver al listado" })).getAttribute("href")).toBe("/pedidos?status=paid&page=2");
    filtered.unmount();

    getOrder.mockRejectedValueOnce({ status: 404 });
    renderPage();
    expect((await screen.findByRole("link", { name: "Volver al listado" })).getAttribute("href")).toBe("/pedidos");
  });

  it("muestra solo el resumen seguro de pago, sin payload crudo", async () => {
    getOrder.mockResolvedValueOnce({ ...order, rawPayload: "secret-payment-payload" } as OrderAdminDTO);
    renderPage();
    expect(await screen.findByText("Transacción")).toBeInTheDocument();
    expect(screen.getByText("12345")).toBeInTheDocument();
    expect(screen.queryByText("secret-payment-payload")).not.toBeInTheDocument();
  });

  it("tolera un pago ausente sin intentar leer sus campos", async () => {
    getOrder.mockResolvedValueOnce({ ...order, payment: null } as unknown as OrderAdminDTO);
    renderPage();
    expect(await screen.findByText("Pago no disponible.")).toBeInTheDocument();
    expect(screen.queryByText("Wompi")).not.toBeInTheDocument();
  });

  it("oculta la transición a quien solo puede leer y explica el 403 de mutación", async () => {
    mockedUseAuth.mockReturnValue({
      user: { id: "reader-1", email: "reader@example.com", fullName: "Consulta", phone: null, role: { id: "reader", name: "reader" }, specialist: null, permissions: ["orders:read"] },
      loading: false,
      login: vi.fn(),
      logout: vi.fn(),
    });
    renderPage();
    await screen.findByText("Gestión de entrega");
    expect(screen.queryByRole("button", { name: "Marcar en preparación" })).not.toBeInTheDocument();

    mockedUseAuth.mockReturnValue({
      user: { id: "writer-1", email: "writer@example.com", fullName: "Operadora", phone: null, role: { id: "ops", name: "operations" }, specialist: null, permissions: ["orders:write:status"] },
      loading: false,
      login: vi.fn(),
      logout: vi.fn(),
    });
    setStatus.mockRejectedValueOnce({ status: 403 });
    const user = userEvent.setup();
    const privileged = renderPage();
    await user.click(await screen.findByRole("button", { name: "Marcar en preparación" }));
    expect(await screen.findByRole("status")).toHaveTextContent("No tienes permiso para actualizar el estado del pedido.");
    privileged.unmount();
  });
});
