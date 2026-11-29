import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import CheckoutPage from "./page";

const { apiGet, apiPost, ApiError, buildWompiRedirectUrl, routerPush, navigate, toastError } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  ApiError: class ApiError extends Error {
    constructor(public status: number, public body: unknown, message: string) {
      super(message);
    }
  },
  buildWompiRedirectUrl: vi.fn(() => "#wompi"),
  routerPush: vi.fn(),
  navigate: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: { error: toastError, info: vi.fn() } }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: routerPush }),
}));
vi.mock("@/lib/cart/hooks", () => ({
  useCart: () => ({
    isLoading: false,
    data: { id: "cart-1", subtotal: 80000, items: [] },
  }),
}));
vi.mock("@/lib/auth/hooks", () => ({
  useMe: () => ({ data: { fullName: "María Pérez", phone: "3001234567" } }),
}));
vi.mock("@/lib/api/client", () => ({
  api: {
    get: apiGet,
    post: apiPost,
  },
  ApiError,
}));
vi.mock("@/lib/wompi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/wompi")>()),
  buildWompiRedirectUrl,
}));

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <CheckoutPage />
    </QueryClientProvider>,
  );
}

async function submitOrder() {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText("Dirección"), "Calle 10 # 20-30");
  await user.click(await screen.findByRole("radio", { name: /medellín/i }));
  await user.click(screen.getByRole("button", { name: "Pagar con Wompi" }));
  return user;
}

const validIntent = {
  reference: "ORDER-123", amountInCents: 9200000, currency: "COP",
  publicKey: "pub_test", integritySignature: "signed-by-backend",
};

function mockOrderLookup(result: unknown = { status: "pending" }) {
  apiGet.mockImplementation((path: string) => path.startsWith("/store/shipping/")
    ? Promise.resolve([{ id: "zone-1", name: "Medellín", priceCop: 12000, isPickup: false }])
    : result instanceof Error ? Promise.reject(result) : Promise.resolve(result));
}

describe("CheckoutPage", () => {
  beforeEach(() => {
    const realWindow = window;
    vi.stubGlobal("window", new Proxy(realWindow, {
      get(target, key) {
        if (key === "location") return { origin: "http://localhost", set href(url: string) { navigate(url); } };
        return Reflect.get(target, key);
      },
    }));
    navigate.mockReset();
    toastError.mockReset();
    apiGet.mockReset();
    apiPost.mockReset();
    buildWompiRedirectUrl.mockClear();
    routerPush.mockReset();
    apiGet.mockResolvedValue([
      { id: "zone-1", name: "Medellín", priceCop: 12000, isPickup: false },
    ]);
    apiPost
      .mockResolvedValueOnce({ id: "order-1", reference: "ORDER-123", status: "pending" })
      .mockResolvedValueOnce({
        reference: "ORDER-123",
        amountInCents: 9200000,
        currency: "COP",
        publicKey: "pub_test",
        integritySignature: "signed-by-backend",
      });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("solicita el intent de pago con POST después de crear la orden", async () => {
    const user = userEvent.setup();
    renderPage();

    await user.clear(screen.getByLabelText("Dirección"));
    await user.type(screen.getByLabelText("Dirección"), "Calle 10 # 20-30");
    await user.click(await screen.findByRole("radio", { name: /medellín/i }));
    await user.click(screen.getByRole("button", { name: "Pagar con Wompi" }));

    await waitFor(() => {
      expect(apiPost).toHaveBeenCalledWith("/store/payments/intent/ORDER-123");
    });
    expect(buildWompiRedirectUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        reference: "ORDER-123",
        integritySignature: "signed-by-backend",
      }),
      expect.stringContaining("/checkout/confirmacion?orderRef=ORDER-123"),
    );
    expect(navigate).toHaveBeenCalledWith("#wompi");
  });

  it("consulta el estado y lleva a confirmación cuando el intent rechaza una orden ya pagada", async () => {
    const user = userEvent.setup();
    apiPost.mockReset();
    apiPost
      .mockResolvedValueOnce({ id: "order-1", reference: "ORDER-123", status: "pending" })
      .mockRejectedValueOnce(new ApiError(400, null, "La orden ya no está pendiente"));
    apiGet.mockReset();
    apiGet
      .mockResolvedValueOnce([
        { id: "zone-1", name: "Medellín", priceCop: 12000, isPickup: false },
      ])
      .mockResolvedValueOnce({ status: "paid" });
    renderPage();

    await user.clear(screen.getByLabelText("Dirección"));
    await user.type(screen.getByLabelText("Dirección"), "Calle 10 # 20-30");
    await user.click(await screen.findByRole("radio", { name: /medellín/i }));
    await user.click(screen.getByRole("button", { name: "Pagar con Wompi" }));

    await waitFor(() => {
      expect(apiGet).toHaveBeenCalledWith("/store/orders/ORDER-123");
    });
    expect(buildWompiRedirectUrl).not.toHaveBeenCalled();
    expect(routerPush).toHaveBeenCalledWith(
      "/checkout/confirmacion?orderRef=ORDER-123",
    );
  });

  it("reintenta solo el intent de una orden que sigue pendiente", async () => {
    const user = userEvent.setup();
    apiPost.mockReset();
    apiPost
      .mockResolvedValueOnce({ id: "order-1", reference: "ORDER-123", status: "pending" })
      .mockRejectedValueOnce(new ApiError(400, null, "La orden sigue pendiente"))
      .mockResolvedValueOnce({
        reference: "ORDER-123",
        amountInCents: 9200000,
        currency: "COP",
        publicKey: "pub_test",
        integritySignature: "signed-by-backend",
      });
    apiGet.mockReset();
    apiGet
      .mockResolvedValueOnce([
        { id: "zone-1", name: "Medellín", priceCop: 12000, isPickup: false },
      ])
      .mockResolvedValue({ status: "pending" });
    renderPage();

    await user.clear(screen.getByLabelText("Dirección"));
    await user.type(screen.getByLabelText("Dirección"), "Calle 10 # 20-30");
    await user.click(await screen.findByRole("radio", { name: /medellín/i }));
    await user.click(screen.getByRole("button", { name: "Pagar con Wompi" }));
    await user.click(await screen.findByRole("button", { name: "Reintentar pago" }));

    await waitFor(() => {
      expect(apiPost).toHaveBeenCalledWith("/store/payments/intent/ORDER-123");
    });
    expect(apiPost.mock.calls.filter(([path]) => path === "/store/orders")).toHaveLength(1);
    expect(apiPost.mock.calls.filter(([path]) => path === "/store/payments/intent/ORDER-123")).toHaveLength(2);
    expect(buildWompiRedirectUrl).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith("#wompi");
  });

  it("conserva la referencia y la recuperación cuando falla la consulta tras un error del intent", async () => {
    const user = userEvent.setup();
    apiPost.mockReset();
    apiPost
      .mockResolvedValueOnce({ id: "order-1", reference: "ORDER-123", status: "pending" })
      .mockRejectedValueOnce(new Error("Network error"));
    apiGet.mockReset();
    apiGet
      .mockResolvedValueOnce([
        { id: "zone-1", name: "Medellín", priceCop: 12000, isPickup: false },
      ])
      .mockRejectedValueOnce(new Error("Offline"));
    renderPage();

    await user.clear(screen.getByLabelText("Dirección"));
    await user.type(screen.getByLabelText("Dirección"), "Calle 10 # 20-30");
    await user.click(await screen.findByRole("radio", { name: /medellín/i }));
    await user.click(screen.getByRole("button", { name: "Pagar con Wompi" }));

    expect(await screen.findByText("Referencia de pedido: ORDER-123")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Volver a consultar" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reintentar pago" })).not.toBeInTheDocument();
    expect(apiPost.mock.calls.filter(([path]) => path === "/store/orders")).toHaveLength(1);
  });

  it.each(["initial", "retry"])("ORDER_EXPIRED en %s impide construir y ejecutar Wompi incluso si la consulta falla", async (phase) => {
    apiPost.mockReset().mockResolvedValueOnce({ id: "order-1", reference: "ORDER-123", status: "pending" });
    const expired = new ApiError(409, { code: "ORDER_EXPIRED" }, "expired");
    if (phase === "retry") apiPost.mockRejectedValueOnce(new Error("temporary"));
    apiPost.mockRejectedValueOnce(expired);
    mockOrderLookup(phase === "retry" ? { status: "pending" } : new Error("offline"));
    renderPage();
    const user = await submitOrder();
    if (phase === "retry") await user.click(await screen.findByRole("button", { name: "Reintentar pago" }));
    expect(await screen.findByText("Orden vencida")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /reintentar pago|pagar con wompi/i })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Volver al carrito" })).toHaveAttribute("href", "/carrito");
    expect(screen.getByRole("link", { name: "Ver productos" })).toHaveAttribute("href", "/productos");
    expect(buildWompiRedirectUrl).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("OUT_OF_STOCK solicita revisar el carrito y no abre Wompi", async () => {
    apiPost.mockReset().mockRejectedValueOnce(new ApiError(409, { code: "OUT_OF_STOCK" }, "stock"));
    renderPage();
    await submitOrder();
    expect(toastError).toHaveBeenCalledWith("Uno de los productos quedó sin stock. Revisa tu carrito.");
    expect(buildWompiRedirectUrl).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("un error temporal conserva referencia y vuelve a consultar sin crear orden ni intent", async () => {
    apiPost.mockReset().mockResolvedValueOnce({ reference: "ORDER-123", status: "pending" }).mockRejectedValueOnce(new Error("offline"));
    mockOrderLookup(new Error("offline"));
    renderPage();
    const user = await submitOrder();
    const consult = await screen.findByRole("button", { name: "Volver a consultar" });
    mockOrderLookup({ status: "pending" });
    await user.click(consult);
    expect(await screen.findByRole("button", { name: "Reintentar pago" })).toBeInTheDocument();
    expect(screen.getByText("Referencia de pedido: ORDER-123")).toBeInTheDocument();
    expect(apiPost).toHaveBeenCalledTimes(2);
    expect(navigate).not.toHaveBeenCalled();
  });

  it.each(["paid", "expired", "payment_review", "cancelled"])("no solicita intent ni abre Wompi para orden creada %s", async (status) => {
    apiPost.mockReset().mockResolvedValueOnce({ reference: "ORDER-123", status }).mockResolvedValueOnce(validIntent);
    mockOrderLookup({ status });
    renderPage();
    await submitOrder();
    expect(apiPost).toHaveBeenCalledTimes(1);
    expect(buildWompiRedirectUrl).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it.each([
    { ...validIntent, integritySignature: "" },
    { ...validIntent, reference: "OTHER" },
    { ...validIntent, amountInCents: 0 },
  ])("no abre Wompi con intent inválido %j", async (intent) => {
    apiPost.mockReset().mockResolvedValueOnce({ reference: "ORDER-123", status: "pending" }).mockResolvedValueOnce(intent);
    mockOrderLookup();
    renderPage();
    await submitOrder();
    await screen.findByRole("button", { name: "Reintentar pago" });
    expect(buildWompiRedirectUrl).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("reconsulta antes de reintentar y no abre Wompi si la orden ya venció", async () => {
    apiPost.mockReset().mockResolvedValueOnce({ reference: "ORDER-123", status: "pending" }).mockRejectedValueOnce(new Error("temporary")).mockResolvedValueOnce(validIntent);
    mockOrderLookup();
    renderPage();
    const user = await submitOrder();
    const retry = await screen.findByRole("button", { name: "Reintentar pago" });
    mockOrderLookup({ status: "expired" });
    await user.click(retry);
    expect(await screen.findByText("Orden vencida")).toBeInTheDocument();
    expect(apiPost).toHaveBeenCalledTimes(2);
    expect(buildWompiRedirectUrl).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });
});
