import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, RouterProvider, createMemoryRouter, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OrderPageDTO } from "@bymariap/types";
import { ordersApi } from "@/features/orders/api";
import { OrderStatusBadge } from "@/features/orders/order-status-badge";
import { OrdersPage } from "@/features/orders/orders-page";

vi.mock("@/features/orders/api", () => ({
  ordersApi: { list: vi.fn() },
}));

const list = vi.mocked(ordersApi.list);

const page: OrderPageDTO = {
  items: [
    {
      id: "order-1",
      reference: "BMP-20260823-001",
      status: "paid",
      customer: {
        id: "customer-1",
        fullName: "María Pérez",
        email: "maria@example.com",
        phone: "3001234567",
        kind: "registered",
      },
      payment: {
        provider: "wompi",
        status: "approved",
        providerTxId: "12345",
        amount: 99000,
        currency: "COP",
        updatedAt: "2026-08-23T15:00:00.000Z",
      },
      total: 99000,
      createdAt: "2026-08-23T15:00:00.000Z",
    },
  ],
  total: 21,
  page: 1,
  pageSize: 20,
};

function CurrentLocation() {
  return <output data-testid="current-location">{useLocation().search}</output>;
}

function renderPage(initialEntry = "/pedidos") {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <OrdersPage />
        <CurrentLocation />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("OrdersPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    list.mockResolvedValue(page);
  });

  it("muestra el encabezado, la carga inicial y las columnas del listado", async () => {
    let resolve!: (value: OrderPageDTO) => void;
    list.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));

    renderPage();

    expect(screen.getByRole("heading", { name: "Pedidos" })).toBeInTheDocument();
    expect(screen.getByText("Consulta compras y gestiona su preparación y entrega")).toBeInTheDocument();
    expect(screen.getByLabelText("Cargando pedidos")).toBeInTheDocument();

    resolve(page);
    expect(await screen.findByRole("columnheader", { name: "Referencia" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Estado del pedido" })).toBeInTheDocument();
    expect(screen.getAllByText("María Pérez")).toHaveLength(2);
    expect(screen.getAllByText("Pago aprobado").length).toBeGreaterThan(0);
    const detailLinks = screen.getAllByRole("link", { name: "Ver detalle de BMP-20260823-001" });
    expect(detailLinks).toHaveLength(2);
    expect(detailLinks.every((link) => link.getAttribute("href") === "/pedidos/order-1")).toBe(true);
  });

  it("envía filtros confirmados, reinicia la página y permite limpiarlos", async () => {
    const user = userEvent.setup();
    renderPage();
    expect(await screen.findAllByText("María Pérez")).toHaveLength(2);

    await user.type(screen.getByLabelText("Buscar pedidos"), " María ");
    await user.selectOptions(screen.getByLabelText("Estado del pedido"), "paid");
    await user.type(screen.getByLabelText("Desde"), "2026-08-01");
    await user.type(screen.getByLabelText("Hasta"), "2026-08-23");
    await user.click(screen.getByRole("button", { name: "Aplicar filtros" }));

    await waitFor(() => expect(list).toHaveBeenLastCalledWith({
      search: "María",
      status: "paid",
      from: "2026-08-01",
      to: "2026-08-23",
      page: 1,
      pageSize: 20,
    }));
    expect(screen.getByTestId("current-location")).toHaveTextContent("?search=Mar%C3%ADa&status=paid&from=2026-08-01&to=2026-08-23");

    await user.click(screen.getByRole("button", { name: "Limpiar filtros" }));
    await waitFor(() => expect(list).toHaveBeenLastCalledWith({ page: 1, pageSize: 20 }));
    expect(screen.getByTestId("current-location")).toHaveTextContent("");
  });

  it("restaura filtros y página desde la URL", async () => {
    renderPage("/pedidos?search=Mar%C3%ADa&status=paid&from=2026-08-01&to=2026-08-23&page=2");

    await waitFor(() => expect(list).toHaveBeenLastCalledWith({
      search: "María",
      status: "paid",
      from: "2026-08-01",
      to: "2026-08-23",
      page: 2,
      pageSize: 20,
    }));
    expect(screen.getByLabelText("Buscar pedidos")).toHaveValue("María");
    expect(screen.getByLabelText("Estado del pedido")).toHaveValue("paid");
  });

  it("bloquea un rango de fechas inválido sin consultar de nuevo", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findAllByText("María Pérez");
    const callsBeforeSubmit = list.mock.calls.length;

    await user.type(screen.getByLabelText("Desde"), "2026-08-24");
    await user.type(screen.getByLabelText("Hasta"), "2026-08-23");
    await user.click(screen.getByRole("button", { name: "Aplicar filtros" }));

    expect(screen.getByRole("alert")).toHaveTextContent("La fecha inicial no puede ser posterior a la fecha final.");
    expect(list).toHaveBeenCalledTimes(callsBeforeSubmit);
  });

  it("diferencia una lista vacía y deshabilita la paginación en sus límites", async () => {
    list.mockResolvedValueOnce({ ...page, items: [], total: 0 });
    renderPage();

    expect(await screen.findByText("Aún no hay pedidos para consultar.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Página anterior" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Página siguiente" })).toBeDisabled();
  });

  it("muestra un error recuperable y permite reintentar", async () => {
    const user = userEvent.setup();
    list.mockRejectedValueOnce(new Error("La conexión falló"));
    list.mockResolvedValueOnce(page);
    renderPage();

    expect(await screen.findByText("No pudimos cargar los pedidos.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(await screen.findAllByText("María Pérez")).toHaveLength(2);
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("muestra un pago histórico ausente sin romper tabla ni tarjeta", async () => {
    list.mockResolvedValueOnce({
      ...page,
      items: [{ ...page.items[0], payment: null }],
    });
    renderPage();

    expect(await screen.findAllByText("Pago no disponible")).toHaveLength(2);
  });

  it.each(["expired", "payment_review"] as const)("restaura y envía el filtro nuevo %s", async (status) => {
    const user = userEvent.setup();
    renderPage(`/pedidos?status=${status}`);
    await screen.findAllByText("María Pérez");
    expect(screen.getByLabelText("Estado del pedido")).toHaveValue(status);
    await user.click(screen.getByRole("button", { name: "Aplicar filtros" }));
    expect(list).toHaveBeenLastCalledWith({ status, page: 1, pageSize: 20 });
  });

  it.each([
    ["refund_pending", "Reembolso pendiente"], ["refunded", "Reembolsado"],
  ] as const)("muestra %s en tabla y tarjeta", async (status, label) => {
    list.mockResolvedValueOnce({ ...page, items: [{ ...page.items[0], payment: { ...page.items[0].payment!, status } }] });
    renderPage();
    expect(await screen.findAllByText(label)).toHaveLength(2);
  });

  it.each([
    ["pending", "Esperando pago"],
    ["expired", "Vencido"],
    ["payment_review", "Pago aprobado: revisar inventario"],
    ["paid", "Pagado"],
    ["preparing", "En preparación"],
    ["shipped", "Enviado"],
    ["delivered", "Entregado"],
    ["cancelled", "Cancelado"],
  ] as const)("traduce el estado %s", (status, label) => {
    render(<OrderStatusBadge status={status} />);
    expect(screen.getByText(label)).toBeInTheDocument();
  });
});

describe("OrdersPage url sync", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    list.mockResolvedValue(page);
  });

  function renderRouter(initialEntries: string[]) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const router = createMemoryRouter([{ path: "/pedidos", element: <OrdersPage /> }], { initialEntries });
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    return router;
  }

  it("escribe la búsqueda con replace para no llenar el historial", async () => {
    const user = userEvent.setup();
    const router = renderRouter(["/pedidos"]);
    await screen.findAllByText("BMP-20260823-001");

    await user.type(screen.getByLabelText("Buscar pedidos"), "ana");
    await waitFor(() => expect(router.state.location.search).toBe("?search=ana"));

    expect(router.state.historyAction).toBe("REPLACE");
    expect(router.state.historyAction).not.toBe("PUSH");
  });

  it("resincroniza el borrador cuando la URL cambia externamente y no reescribe la búsqueda", async () => {
    const router = renderRouter(["/pedidos", "/pedidos?search=ana"]);
    expect(screen.getByLabelText("Buscar pedidos")).toHaveValue("ana");
    await act(async () => { await router.navigate(-1); });
    await waitFor(() => expect(router.state.location.search).toBe(""));
    await waitFor(() => expect(screen.getByLabelText("Buscar pedidos")).toHaveValue(""));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 600)); });

    expect(router.state.location.search).toBe("");
    expect(router.state.historyAction).toBe("POP");
    expect(screen.getByLabelText("Buscar pedidos")).toHaveValue("");
  });

  it("limpia el input al navegar a /pedidos sin parámetros", async () => {
    const router = renderRouter(["/pedidos?search=ana"]);
    expect(screen.getByLabelText("Buscar pedidos")).toHaveValue("ana");
    await act(async () => { await router.navigate("/pedidos"); });

    await waitFor(() => expect(screen.getByLabelText("Buscar pedidos")).toHaveValue(""));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 600)); });
    expect(router.state.location.search).toBe("");
    expect(router.state.historyAction).toBe("PUSH");
    expect(router.state.historyAction).not.toBe("REPLACE");
  });
});
