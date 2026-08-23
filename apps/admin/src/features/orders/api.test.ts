import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { ordersApi } from "@/features/orders/api";

vi.mock("@/lib/api", () => ({
  api: {
    get: vi.fn(),
    patch: vi.fn(),
  },
}));

describe("ordersApi", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("serializes encoded search, status, date and pagination filters", () => {
    ordersApi.list({
      search: "María & hijo",
      status: "paid",
      from: "2026-08-01",
      to: "2026-08-23",
      page: 2,
      pageSize: 50,
    });

    expect(api.get).toHaveBeenCalledWith(
      "/admin/orders?search=Mar%C3%ADa+%26+hijo&status=paid&from=2026-08-01&to=2026-08-23&page=2&pageSize=50",
    );
  });

  it("omits empty filters", () => {
    ordersApi.list({ search: "   " });

    expect(api.get).toHaveBeenCalledWith("/admin/orders");
  });

  it("requests a detail by id", () => {
    ordersApi.get("order/with spaces");

    expect(api.get).toHaveBeenCalledWith("/admin/orders/order%2Fwith%20spaces");
  });

  it("sends the requested fulfillment status in a PATCH body", () => {
    ordersApi.setStatus("order-1", "shipped");

    expect(api.patch).toHaveBeenCalledWith("/admin/orders/order-1/status", {
      status: "shipped",
    });
  });
});
