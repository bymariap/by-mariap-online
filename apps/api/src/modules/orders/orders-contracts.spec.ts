import type {
  OrderAdminDTO,
  OrderPageDTO,
  PaymentSummaryDTO,
} from "@bymariap/types";

describe("shared order contracts", () => {
  it("keeps admin list rows compact and payment data sanitized", () => {
    const payment: PaymentSummaryDTO = {
      provider: "wompi",
      status: "approved",
      providerTxId: "tx-1",
      amount: 120000,
      currency: "COP",
      updatedAt: "2026-08-22T12:00:00.000Z",
    };
    const page: OrderPageDTO = {
      items: [
        {
          id: "order-1",
          reference: "BMR-1",
          status: "paid",
          customer: {
            id: "user-1",
            fullName: "María",
            email: "maria@example.com",
            phone: "3000000000",
            kind: "registered",
          },
          payment,
          total: 120000,
          createdAt: "2026-08-22T12:00:00.000Z",
        },
      ],
      total: 1,
      page: 1,
      pageSize: 20,
    };

    expect(page.items[0]).not.toHaveProperty("items");
    expect(page.items[0].payment).not.toHaveProperty("rawPayload");
  });

  it("allows detail data without exposing the provider payload", () => {
    const detail = {
      payment: {
        provider: "wompi",
        status: "pending",
        providerTxId: null,
        amount: 120000,
        currency: "COP",
        updatedAt: "2026-08-22T12:00:00.000Z",
      },
      allowedNextStatuses: [],
    } as Pick<OrderAdminDTO, "payment" | "allowedNextStatuses">;

    expect(detail.payment).not.toHaveProperty("rawPayload");
  });
});
