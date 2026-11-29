import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Fragment, StrictMode } from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OrderAdminDTO, OrderStatus, PaymentStatus } from "@bymariap/types";
import { ApiError } from "@/lib/api";
import { OrderDetailPage } from "@/features/orders/order-detail-page";
import { ordersApi } from "@/features/orders/api";
import { useAuth } from "@/features/auth/auth-context";

vi.mock("@/features/orders/api", () => ({
  ordersApi: { get: vi.fn(), setStatus: vi.fn(), allocateInventory: vi.fn(), cancel: vi.fn(), recordRefund: vi.fn() },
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
  reservation: { status: "consumed", expiresAt: null },
  cancellation: null,
  shortages: [],
  refund: null,
  allowedNextStatuses: ["preparing"],
};

function renderPage(initialEntry = "/pedidos/order-1", strictMode = false) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const Wrapper = strictMode ? StrictMode : Fragment;
  return render(
    <Wrapper>
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route path="/pedidos" element={<p>Listado de pedidos</p>} />
          <Route path="/pedidos/:id" element={<OrderDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
    </Wrapper>,
  );
}

describe("OrderDetailPage", () => {
  beforeEach(() => {
    vi.resetAllMocks();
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

  it("muestra los registros de cancelación y reembolso del pedido", async () => {
    getOrder.mockResolvedValueOnce({
      ...order,
      status: "cancelled",
      allowedNextStatuses: [],
      payment: { ...order.payment!, status: "refunded" },
      cancellation: { source: "admin", reasonCode: "stock_issue", note: "Lote dañado", cancelledAt: "2026-08-24T15:00:00.000Z", cancelledByUserId: "user-77" },
      refund: { reference: "REF-9001", note: "Transferencia manual", recordedByUserId: "user-88", recordedAt: "2026-08-25T15:00:00.000Z" },
    });
    renderPage();
    const cancellation = await screen.findByRole("region", { name: "Cancelación" });
    expect(within(cancellation).getByText("Administración")).toBeInTheDocument();
    expect(within(cancellation).getByText("Problema de inventario")).toBeInTheDocument();
    expect(within(cancellation).getByText("Lote dañado")).toBeInTheDocument();
    expect(within(cancellation).getByText("user-77")).toBeInTheDocument();
    expect(within(cancellation).getByText(/^24\/08\/2026/)).toBeInTheDocument();
    const refund = screen.getByRole("region", { name: "Reembolso" });
    expect(within(refund).getByText("REF-9001")).toBeInTheDocument();
    expect(within(refund).getByText("Transferencia manual")).toBeInTheDocument();
    expect(within(refund).getByText("user-88")).toBeInTheDocument();
    expect(within(refund).getByText(/^25\/08\/2026/)).toBeInTheDocument();
  });

  it("muestra cancelación por vencimiento sin actor ni reembolso", async () => {
    getOrder.mockResolvedValueOnce({
      ...order,
      status: "cancelled",
      allowedNextStatuses: [],
      cancellation: { source: "system", reasonCode: "reservation_timeout", note: null, cancelledAt: "2026-08-24T15:00:00.000Z", cancelledByUserId: null },
    });
    renderPage();
    const cancellation = await screen.findByRole("region", { name: "Cancelación" });
    expect(within(cancellation).getByText("Vencimiento de la reserva")).toBeInTheDocument();
    expect(within(cancellation).queryByText("Cancelado por")).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Reembolso" })).not.toBeInTheDocument();
  });

  it.each([["payment_voided", "Pago anulado"], ["payment_error", "Error en el pago"]])("traduce el motivo %s", async (reasonCode, label) => {
    getOrder.mockResolvedValueOnce({
      ...order,
      status: "cancelled",
      allowedNextStatuses: [],
      cancellation: { source: "provider", reasonCode, note: null, cancelledAt: "2026-08-24T15:00:00.000Z", cancelledByUserId: null },
    });
    renderPage();
    const cancellation = await screen.findByRole("region", { name: "Cancelación" });
    expect(within(cancellation).getByText("Proveedor de pago")).toBeInTheDocument();
    expect(within(cancellation).getByText(label)).toBeInTheDocument();
  });

  it("no muestra bloques de cancelación ni reembolso si no hay datos", async () => {
    renderPage();
    await screen.findByText("Pedido BMP-20260823-001");
    expect(screen.queryByRole("region", { name: "Cancelación" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Reembolso" })).not.toBeInTheDocument();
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

  it("muestra cada faltante que entrega la API y permite volver a verificar inventario", async () => {
    getOrder.mockResolvedValueOnce({
      ...order,
      status: "payment_review",
      allowedNextStatuses: [],
      shortages: [
        { productId: "product-1", productName: "Vestido Aura", required: 2, available: 1, missing: 1 },
        { productId: "product-2", productName: "Blusa Sol", required: 3, available: 0, missing: 3 },
      ],
    });
    mockedUseAuth.mockReturnValue({
      user: { id: "operator-1", email: "operator@example.com", fullName: "Operadora", phone: null, role: { id: "ops", name: "operations" }, specialist: null, permissions: ["orders:write"] },
      loading: false,
      login: vi.fn(),
      logout: vi.fn(),
    });
    renderPage();

    expect(await screen.findByText("Pago aprobado: revisar inventario")).toBeInTheDocument();
    expect(screen.getAllByText("Vestido Aura").length).toBeGreaterThan(0);
    expect(screen.getByText("Blusa Sol")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Actualizar inventario Vestido Aura" })).toHaveAttribute("href", "/products/product-1");
    expect(screen.getByRole("link", { name: "Actualizar inventario Vestido Aura" })).toHaveAttribute("target", "_blank");
    expect(screen.getByRole("button", { name: "Asignar inventario y continuar" })).toBeInTheDocument();
  });

  it.each(["cancel", "refund"] as const)("foco inicial y cierre correcto del diálogo %s", async (kind) => {
    const user = userEvent.setup();
    const auth = mockedUseAuth();
    mockedUseAuth.mockReturnValue({ ...auth, user: { ...auth.user!, permissions: ["*"] } });
    if (kind === "refund") getOrder.mockResolvedValueOnce({ ...order, status: "cancelled", payment: { ...order.payment!, status: "refund_pending" }, allowedNextStatuses: [] });
    renderPage("/pedidos/order-1", true);
    const trigger = await screen.findByRole("button", { name: kind === "cancel" ? "Cancelar pedido" : "Registrar reembolso" });
    await user.click(trigger);
    await waitFor(() => expect(screen.getByLabelText(kind === "cancel" ? "Motivo de cancelación" : "Referencia del reembolso")).toHaveFocus());
    await user.click(screen.getByRole("button", { name: "Volver" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it.each([
    ["expired", "Pago vencido"], ["cancelled", "Pago cancelado"],
    ["refund_pending", "Reembolso pendiente"], ["refunded", "Reembolsado"],
  ] as const)("traduce el estado de pago %s", async (status, label) => {
    getOrder.mockResolvedValueOnce({ ...order, payment: { ...order.payment!, status } });
    renderPage();
    expect(await screen.findByText(label)).toBeInTheDocument();
  });

  it.each(["cancel", "refund"] as const)("%s confirma por GET, invalida listado y bloquea controles hasta recargar", async (kind) => {
    const user = userEvent.setup();
    const auth = mockedUseAuth();
    mockedUseAuth.mockReturnValue({ ...auth, user: { ...auth.user!, permissions: ["*"] } });
    const source = kind === "cancel" ? order : { ...order, status: "cancelled" as const, payment: { ...order.payment!, status: "refund_pending" as const }, allowedNextStatuses: [] };
    const confirmed = { ...order, status: "cancelled" as const, payment: { ...order.payment!, status: "refunded" as const }, allowedNextStatuses: [] };
    getOrder.mockResolvedValueOnce(source);
    let finishGet!: (value: OrderAdminDTO) => void;
    getOrder.mockImplementationOnce(() => new Promise((resolve) => { finishGet = resolve; }));
    const mutation = vi.mocked(kind === "cancel" ? ordersApi.cancel : ordersApi.recordRefund);
    let finishCommand!: (value: OrderAdminDTO) => void;
    mutation.mockImplementationOnce(() => new Promise((resolve) => { finishCommand = resolve; }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(["orders"], { items: [] });
    render(<QueryClientProvider client={client}><MemoryRouter initialEntries={["/pedidos/order-1"]}><Routes><Route path="/pedidos/:id" element={<OrderDetailPage />} /></Routes></MemoryRouter></QueryClientProvider>);
    const label = kind === "cancel" ? "Cancelar pedido" : "Registrar reembolso";
    await user.click(await screen.findByRole("button", { name: label }));
    const dialog = within(screen.getByRole("dialog"));
    if (kind === "refund") await user.type(dialog.getByLabelText("Referencia del reembolso"), " BANK-77 ");
    await user.click(dialog.getByRole("button", { name: kind === "cancel" ? "Confirmar cancelación" : label }));
    expect(dialog.getByRole("button", { name: "Cerrar diálogo" })).toBeDisabled();
    expect(dialog.getByRole("status")).toHaveAttribute("aria-live", "polite");
    expect(mutation).toHaveBeenCalledWith("order-1", kind === "cancel" ? { reasonCode: "customer_request" } : { refundReference: "BANK-77" });
    finishCommand(confirmed);
    await waitFor(() => expect(getOrder).toHaveBeenCalledTimes(2));
    expect(client.getQueryState(["orders"])?.isInvalidated).toBe(true);
    expect(screen.getByRole("button", { name: label })).toBeDisabled();
    expect(screen.queryByText("Reembolsado")).not.toBeInTheDocument();
    finishGet(confirmed);
    expect(await screen.findByText("Reembolsado")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: label })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("heading", { name: "Gestión de entrega" })).toHaveFocus());
  });

  const states: Array<{ status: OrderStatus; payment: PaymentStatus; next: OrderStatus[]; fulfillment?: string; cancel?: boolean; allocate?: boolean; refund?: boolean }> = [
    { status: "pending", payment: "pending", next: [], cancel: true },
    { status: "payment_review", payment: "approved", next: [], cancel: true, allocate: true },
    { status: "paid", payment: "approved", next: ["preparing"], fulfillment: "Marcar en preparación", cancel: true },
    { status: "preparing", payment: "approved", next: ["shipped"], fulfillment: "Marcar como enviado", cancel: true },
    { status: "shipped", payment: "approved", next: ["delivered"], fulfillment: "Marcar como entregado" },
    { status: "cancelled", payment: "refund_pending", next: [], refund: true },
    { status: "delivered", payment: "approved", next: [] },
    { status: "expired", payment: "pending", next: [] },
    { status: "cancelled", payment: "voided", next: [] },
    { status: "cancelled", payment: "refunded", next: [] },
  ];

  describe.each(["orders:write:status", "orders:write:cancel", "orders:write:refund", "orders:write", "*", "orders:read"])("permiso %s", (permission) => {
    it.each(states)("acciones para $status / $payment", async (state) => {
      const auth = mockedUseAuth();
      mockedUseAuth.mockReturnValue({ ...auth, user: { ...auth.user!, permissions: [permission] } });
      getOrder.mockResolvedValueOnce({ ...order, status: state.status, payment: { ...order.payment!, status: state.payment }, allowedNextStatuses: state.next });
      renderPage();
      await screen.findByRole("heading", { name: /Pedido BMP/ });
      const broad = permission === "orders:write" || permission === "*";
      const wanted = [
        ...(state.fulfillment && (broad || permission === "orders:write:status") ? [state.fulfillment] : []),
        ...(state.allocate && (broad || permission === "orders:write:status") ? ["Asignar inventario y continuar"] : []),
        ...(state.cancel && (broad || permission === "orders:write:cancel") ? ["Cancelar pedido"] : []),
        ...(state.refund && (broad || permission === "orders:write:refund") ? ["Registrar reembolso"] : []),
      ];
      expect(screen.queryAllByRole("button").map((button) => button.textContent)).toEqual(wanted);
    });
  });

  it("mantiene todas las líneas del conflicto real aunque falle el refetch, bloquea reenvíos y recarga sin optimismo", async () => {
    const user = userEvent.setup();
    const shortages = [
      { productId: "p-a", productName: "Vestido nuevo", required: 4, available: 1, missing: 3 },
      { productId: "p-b", productName: "Blusa nueva", required: 2, available: 0, missing: 2 },
    ];
    const review = { ...order, status: "payment_review" as const, shortages: [], allowedNextStatuses: [] };
    getOrder.mockResolvedValue(review);
    const allocate = vi.mocked(ordersApi.allocateInventory);
    let reject!: (error: unknown) => void;
    allocate.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
    renderPage();
    const button = await screen.findByRole("button", { name: "Asignar inventario y continuar" });
    await user.click(button);
    expect(button).toBeDisabled();
    expect(screen.getByText("Pago aprobado: revisar inventario")).toBeInTheDocument();
    getOrder.mockRejectedValueOnce(new Error("refetch failed"));
    reject(new ApiError(409, { code: "INVENTORY_SHORTAGE", details: { shortages } }, "shortage"));
    const retry = await screen.findByRole("button", { name: "Volver a verificar y continuar" });
    await waitFor(() => expect(retry).toBeEnabled());
    expect(getOrder).toHaveBeenCalledTimes(2);
    for (const [name, values] of [["Vestido nuevo", ["4", "1", "3"]], ["Blusa nueva", ["2", "0", "2"]]] as const) {
      const line = within(screen.getByRole("region", { name }));
      expect(line.getByText("Requerido")).toBeInTheDocument();
      expect(line.getByText("Disponible")).toBeInTheDocument();
      expect(line.getByText("Faltante")).toBeInTheDocument();
      for (const value of values) expect(line.getAllByText(value).length).toBeGreaterThan(0);
      expect(line.getByRole("link")).toHaveAttribute("rel", "noreferrer");
    }
    // Ignore the command response; only the following GET authorizes paid UI.
    allocate.mockResolvedValueOnce(order);
    getOrder.mockResolvedValueOnce({ ...review, shortages: [shortages[1]] });
    await user.click(retry);
    await waitFor(() => expect(getOrder).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Vestido nuevo" })).not.toBeInTheDocument());
    expect(screen.getByRole("region", { name: "Blusa nueva" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Marcar en preparación" })).not.toBeInTheDocument();
    getOrder.mockResolvedValueOnce(order);
    await waitFor(() => expect(retry).toBeEnabled());
    await user.click(retry);
    expect(await screen.findByRole("button", { name: "Marcar en preparación" })).toBeInTheDocument();
    expect(allocate).toHaveBeenCalledWith("order-1");
  });

  it("no arrastra los faltantes de un conflicto al navegar a otro pedido", async () => {
    const user = userEvent.setup();
    const review = { ...order, status: "payment_review" as const, allowedNextStatuses: [] };
    getOrder.mockResolvedValueOnce(review)
      .mockRejectedValueOnce(new Error("refetch failed"))
      .mockResolvedValueOnce({ ...review, id: "order-2", reference: "SECOND", shortages: [] });
    vi.mocked(ordersApi.allocateInventory).mockRejectedValueOnce(new ApiError(409, {
      code: "INVENTORY_SHORTAGE",
      details: { shortages: [{ productId: "p-old", productName: "Faltante anterior", required: 2, available: 0, missing: 2 }] },
    }, "shortage"));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><MemoryRouter initialEntries={["/pedidos/order-1"]}>
      <Link to="/pedidos/order-2">Otro pedido</Link>
      <Routes><Route path="/pedidos/:id" element={<OrderDetailPage />} /></Routes>
    </MemoryRouter></QueryClientProvider>);
    await user.click(await screen.findByRole("button", { name: "Asignar inventario y continuar" }));
    await screen.findByRole("region", { name: "Faltante anterior" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Volver a verificar y continuar" })).toBeEnabled());
    await user.click(screen.getByRole("link", { name: "Otro pedido" }));
    await screen.findByRole("heading", { name: "Pedido SECOND" });
    expect(screen.queryByRole("region", { name: "Faltante anterior" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Asignar inventario y continuar" })).toBeEnabled();
  });

  it.each([
    ["cancel", "Cancelar pedido", "CANCELLATION_NOT_ALLOWED"],
    ["cancel", "Cancelar pedido", "UNKNOWN_CONFLICT"],
    ["refund", "Registrar reembolso", "REFUND_NOT_PENDING"],
    ["refund", "Registrar reembolso", "REFUND_ALREADY_RECORDED"],
  ] as const)("recarga tras %s desactualizado: %s / %s", async (command, label, code) => {
    const user = userEvent.setup();
    const auth = mockedUseAuth();
    mockedUseAuth.mockReturnValue({ ...auth, user: { ...auth.user!, permissions: ["*"] } });
    getOrder.mockResolvedValueOnce(command === "cancel" ? order : { ...order, status: "cancelled", payment: { ...order.payment!, status: "refund_pending" }, allowedNextStatuses: [] });
    getOrder.mockResolvedValueOnce({ ...order, status: "delivered", allowedNextStatuses: [] });
    vi.mocked(command === "cancel" ? ordersApi.cancel : ordersApi.recordRefund).mockRejectedValueOnce(new ApiError(409, { code }, "conflict"));
    renderPage();
    await user.click(await screen.findByRole("button", { name: label }));
    const dialog = within(screen.getByRole("dialog", { name: label }));
    if (command === "refund") await user.type(dialog.getByLabelText("Referencia del reembolso"), "BANK-1");
    await user.click(dialog.getByRole("button", { name: command === "cancel" ? "Confirmar cancelación" : label }));
    await waitFor(() => expect(getOrder).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(/cambió|actualiz/i);
    expect(screen.queryByRole("button", { name: label })).not.toBeInTheDocument();
  });

  it("expone cancelación y reembolso solo en los estados y permisos autorizados", async () => {
    getOrder.mockResolvedValueOnce({ ...order, status: "pending", allowedNextStatuses: [] });
    mockedUseAuth.mockReturnValue({
      user: { id: "operator-1", email: "operator@example.com", fullName: "Operadora", phone: null, role: { id: "ops", name: "operations" }, specialist: null, permissions: ["orders:write:cancel"] },
      loading: false,
      login: vi.fn(), logout: vi.fn(),
    });
    const pending = renderPage();
    expect(await screen.findByRole("button", { name: "Cancelar pedido" })).toBeInTheDocument();
    pending.unmount();

    getOrder.mockResolvedValueOnce({ ...order, status: "cancelled", allowedNextStatuses: [], payment: { ...order.payment!, status: "refund_pending" } });
    mockedUseAuth.mockReturnValue({
      user: { id: "operator-1", email: "operator@example.com", fullName: "Operadora", phone: null, role: { id: "ops", name: "operations" }, specialist: null, permissions: ["*"] },
      loading: false,
      login: vi.fn(), logout: vi.fn(),
    });
    renderPage();
    expect(await screen.findByRole("button", { name: "Registrar reembolso" })).toBeInTheDocument();
  });
});
