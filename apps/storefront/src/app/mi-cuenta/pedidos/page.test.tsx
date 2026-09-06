import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import OrdersPage from "./page";
import { api } from "@/lib/api/client";

vi.mock("@/lib/auth/hooks", () => ({ useMe: () => ({ data: { id: "customer-1" } }) }));
vi.mock("@/lib/api/client", () => ({
  api: {
    get: vi.fn().mockResolvedValue([{
      id: "order-1", reference: "ORDER-123", status: "paid", customerId: "customer-1",
      guestEmail: null, guestPhone: null, subtotal: 80000, shippingCost: 12000, total: 92000,
      shippingAddress: { fullName: "María Pérez", phone: "3001234567", address: "Calle 10", city: "Medellín" },
      shippingMethod: "Envío", items: [], createdAt: "2026-08-24T00:00:00.000Z", updatedAt: "2026-08-24T00:00:00.000Z",
    }]),
  },
}));

it("enlaza cada pedido del historial a su detalle protegido de Mi cuenta", async () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={queryClient}><OrdersPage /></QueryClientProvider>);

  expect(await screen.findByRole("link", { name: "Ver detalle" })).toHaveAttribute("href", "/mi-cuenta/pedidos/order-1");
});

it.each([
  ["expired", "expired", "Orden vencida", "Pago vencido"],
  ["payment_review", "approved", "Pedido en revisión", "Pago recibido"],
  ["cancelled", "refund_pending", "Cancelado", "Reembolso en proceso"],
  ["cancelled", "refunded", "Cancelado", "Reembolso registrado"],
])("muestra por separado pedido %s y pago %s en historial", async (status, paymentStatus, orderLabel, paymentLabel) => {
  vi.mocked(api.get).mockResolvedValueOnce([{ id: "order-1", reference: "ORDER-123", status, total: 92000, createdAt: "2026-08-24T00:00:00.000Z", payment: { status: paymentStatus }, reservation: null }]);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={queryClient}><OrdersPage /></QueryClientProvider>);
  expect(await screen.findByText(orderLabel)).toBeInTheDocument();
  expect(screen.getByText(paymentLabel)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Ver detalle" })).toHaveAttribute("href", "/mi-cuenta/pedidos/order-1");
});
