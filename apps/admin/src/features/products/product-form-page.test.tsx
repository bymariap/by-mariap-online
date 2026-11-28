import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProductDTO } from "@bymariap/types";
import { ApiError } from "@/lib/api";
import { productsApi } from "./api";
import { ProductFormPage } from "./product-form-page";

vi.mock("./api", () => ({
  productsApi: { get: vi.fn(), update: vi.fn(), create: vi.fn() },
}));
vi.mock("@/features/categories/api", () => ({
  categoriesApi: { list: vi.fn().mockResolvedValue([]) },
}));
vi.mock("@/components/image-upload", () => ({ ImageUpload: () => null }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const get = vi.mocked(productsApi.get);
const update = vi.mocked(productsApi.update);

const product = {
  id: "p1",
  name: "Vestido Aura",
  slug: "vestido-aura",
  description: null,
  priceCop: 50000,
  stockQuantity: 5,
  imageUrls: [],
  status: "published",
  categories: [],
} as unknown as ProductDTO;

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/products/p1"]}>
        <Routes>
          <Route path="/products/:id" element={<ProductFormPage />} />
          <Route path="/products" element={<p>Listado</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("ProductFormPage stock concurrency", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    get.mockResolvedValue(product);
  });

  it("sends the stock loaded into the form as expectedStockQuantity", async () => {
    update.mockResolvedValue(product);
    const user = userEvent.setup();
    renderPage();
    const stock = (await screen.findAllByRole("spinbutton"))[1];
    await waitFor(() => expect(stock).toHaveValue(5));
    await user.clear(stock);
    await user.type(stock, "8");
    await user.click(screen.getByRole("button", { name: "Guardar" }));
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update.mock.calls[0][0]).toBe("p1");
    expect(update.mock.calls[0][1]).toMatchObject({ stockQuantity: 8, expectedStockQuantity: 5 });
  });

  it("omits stockQuantity and expectedStockQuantity when only other fields change", async () => {
    update.mockResolvedValue(product);
    const user = userEvent.setup();
    renderPage();
    const stock = (await screen.findAllByRole("spinbutton"))[1];
    await waitFor(() => expect(stock).toHaveValue(5));
    const name = screen.getByDisplayValue("Vestido Aura");
    await user.clear(name);
    await user.type(name, "Vestido Nuevo");
    await user.click(screen.getByRole("button", { name: "Guardar" }));
    await waitFor(() => expect(update).toHaveBeenCalled());
    const payload = update.mock.calls[0][1] as Record<string, unknown>;
    expect(payload).toMatchObject({ name: "Vestido Nuevo" });
    expect(payload).not.toHaveProperty("stockQuantity");
    expect(payload).not.toHaveProperty("expectedStockQuantity");
  });

  it("shows the conflict message and reloads the current stock on 409 STOCK_CHANGED", async () => {
    update.mockRejectedValue(
      new ApiError(409, { code: "STOCK_CHANGED", currentStockQuantity: 3 }, "Conflict"),
    );
    const user = userEvent.setup();
    renderPage();
    const stock = (await screen.findAllByRole("spinbutton"))[1];
    await waitFor(() => expect(stock).toHaveValue(5));
    get.mockResolvedValue({ ...product, stockQuantity: 3 });
    await user.clear(stock);
    await user.type(stock, "5");
    await user.click(screen.getByRole("button", { name: "Guardar" }));

    expect(
      await screen.findByText("El stock cambió mientras editabas (ahora hay 3). Revisa el valor y vuelve a guardar."),
    ).toBeInTheDocument();
    await waitFor(() => expect(stock).toHaveValue(3));
    expect(screen.queryByText("Listado")).not.toBeInTheDocument();

    update.mockResolvedValue(product);
    await user.clear(stock);
    await user.type(stock, "4");
    await user.click(screen.getByRole("button", { name: "Guardar" }));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
    expect(update.mock.calls[1][1]).toMatchObject({ stockQuantity: 4, expectedStockQuantity: 3 });
  });
});
