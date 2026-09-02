import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import CheckoutPage from "./page";

const { apiGet, apiPost, ApiError, buildWompiRedirectUrl, routerPush } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  ApiError: class ApiError extends Error {
    constructor(public status: number, public body: unknown, message: string) {
      super(message);
    }
  },
  buildWompiRedirectUrl: vi.fn(() => "#wompi"),
  routerPush: vi.fn(),
}));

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

describe("CheckoutPage", () => {
  beforeEach(() => {
    apiGet.mockReset();
    apiPost.mockReset();
    buildWompiRedirectUrl.mockClear();
    routerPush.mockReset();
    apiGet.mockResolvedValue([
      { id: "zone-1", name: "Medellín", priceCop: 12000, isPickup: false },
    ]);
    apiPost
      .mockResolvedValueOnce({ id: "order-1", reference: "ORDER-123" })
      .mockResolvedValueOnce({
        reference: "ORDER-123",
        amountInCents: 9200000,
        currency: "COP",
        publicKey: "pub_test",
        integritySignature: "signed-by-backend",
      });
  });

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
    expect(window.location.hash).toBe("#wompi");
  });

  it("consulta el estado y lleva a confirmación cuando el intent rechaza una orden ya pagada", async () => {
    const user = userEvent.setup();
    apiPost.mockReset();
    apiPost
      .mockResolvedValueOnce({ id: "order-1", reference: "ORDER-123" })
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
      .mockResolvedValueOnce({ id: "order-1", reference: "ORDER-123" })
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
      .mockResolvedValueOnce({ status: "pending" });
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
  });

  it("conserva la referencia y la recuperación cuando falla la consulta tras un error del intent", async () => {
    const user = userEvent.setup();
    apiPost.mockReset();
    apiPost
      .mockResolvedValueOnce({ id: "order-1", reference: "ORDER-123" })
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
    expect(screen.getByRole("button", { name: "Reintentar pago" })).toBeInTheDocument();
    expect(apiPost.mock.calls.filter(([path]) => path === "/store/orders")).toHaveLength(1);
  });
});
