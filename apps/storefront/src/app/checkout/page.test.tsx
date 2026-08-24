import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import CheckoutPage from "./page";

const { apiPost, buildWompiRedirectUrl } = vi.hoisted(() => ({
  apiPost: vi.fn(),
  buildWompiRedirectUrl: vi.fn(() => "#wompi"),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));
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
    get: vi.fn().mockResolvedValue([{ id: "zone-1", name: "Medellín", priceCop: 12000, isPickup: false }]),
    post: apiPost,
  },
  ApiError: class ApiError extends Error {},
}));
vi.mock("@/lib/wompi", () => ({ buildWompiRedirectUrl }));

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
    apiPost.mockReset();
    buildWompiRedirectUrl.mockClear();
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
      expect.stringContaining("/checkout/confirmacion?id=ORDER-123"),
    );
    expect(window.location.hash).toBe("#wompi");
  });
});
