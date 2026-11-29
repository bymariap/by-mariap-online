import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { ordersApi } from "@/features/orders/api";

vi.mock("@/lib/api", () => ({
  api: {
    get: vi.fn(),
    post: vi.fn(),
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

  it.each(["expired", "payment_review"] as const)(
    "sends the %s lifecycle filter",
    (status) => {
      ordersApi.list({ status });

      expect(api.get).toHaveBeenCalledWith(`/admin/orders?status=${status}`);
    },
  );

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

  it("posts explicit inventory, cancellation, and refund commands with encoded ids", () => {
    ordersApi.allocateInventory("order/1");
    ordersApi.cancel("order/1", {
      reasonCode: "stock_issue",
      note: "Damaged lot",
    });
    ordersApi.recordRefund("order/1", {
      refundReference: "BANK-42",
      note: "Completed externally",
    });

    expect(api.post).toHaveBeenNthCalledWith(
      1,
      "/admin/orders/order%2F1/allocate-inventory",
    );
    expect(api.post).toHaveBeenNthCalledWith(2, "/admin/orders/order%2F1/cancel", {
      reasonCode: "stock_issue",
      note: "Damaged lot",
    });
    expect(api.post).toHaveBeenNthCalledWith(3, "/admin/orders/order%2F1/refund", {
      refundReference: "BANK-42",
      note: "Completed externally",
    });
  });

  it("preserves structured inventory shortage errors from allocation", async () => {
    const error = {
      status: 409,
      body: {
        code: "INVENTORY_SHORTAGE",
        details: {
          shortages: [
            { productId: "p1", productName: "Serum", required: 3, available: 1, missing: 2 },
          ],
        },
      },
    };
    vi.mocked(api.post).mockRejectedValueOnce(error);

    await expect(ordersApi.allocateInventory("order-1")).rejects.toBe(error);
  });
});
