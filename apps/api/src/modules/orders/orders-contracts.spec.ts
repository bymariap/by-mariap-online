import type {
  InventoryShortageLineDTO,
  OrderAdminDTO,
  OrderPageDTO,
  OrderReservationSummaryDTO,
  OrderCancellationSummaryDTO,
  PaymentSummaryDTO,
  PaymentRefundSummaryDTO,
} from "@bymariap/types";

describe("shared order contracts", () => {
  it.each(["expired", "payment_review"] as const)(
    "models %s as a terminal admin lifecycle state without fulfillment transitions",
    (status) => {
      const detail: Pick<OrderAdminDTO, "status" | "allowedNextStatuses"> = {
        status,
        allowedNextStatuses: [],
      };

      expect(detail).toEqual({ status, allowedNextStatuses: [] });
    },
  );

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
    expect(detail.payment).not.toHaveProperty("idempotencyKey");
  });

  it("models reservation, cancellation, shortages, and refund evidence without internal payloads", () => {
    const reservation: OrderReservationSummaryDTO = {
      status: "active",
      expiresAt: "2026-09-01T12:30:00.000Z",
    };
    const cancellation: OrderCancellationSummaryDTO = {
      source: "provider",
      reasonCode: "payment_declined",
      note: null,
      cancelledAt: "2026-09-01T12:01:00.000Z",
      cancelledByUserId: null,
    };
    const shortages: InventoryShortageLineDTO[] = [
      {
        productId: "product-1",
        productName: "Serum",
        required: 3,
        available: 1,
        missing: 2,
      },
    ];
    const refund: PaymentRefundSummaryDTO = {
      reference: "refund-1",
      note: "Customer request",
      recordedByUserId: "admin-1",
      recordedAt: "2026-09-01T12:02:00.000Z",
    };
    const detail: Pick<
      OrderAdminDTO,
      "payment" | "reservation" | "cancellation" | "shortages" | "refund"
    > = {
      payment: {
        provider: "wompi",
        status: "refunded",
        providerTxId: "tx-1",
        amount: 120000,
        currency: "COP",
        updatedAt: "2026-09-01T12:02:00.000Z",
      },
      reservation,
      cancellation,
      shortages,
      refund,
    };

    expect(detail.reservation).toEqual(reservation);
    expect(detail.cancellation).not.toHaveProperty("rawPayload");
    expect(detail.cancellation).not.toHaveProperty("idempotencyKey");
    expect(detail.shortages[0]).toEqual({
      productId: "product-1",
      productName: "Serum",
      required: 3,
      available: 1,
      missing: 2,
    });
    expect(detail.refund).not.toHaveProperty("rawPayload");
    expect(detail.refund).not.toHaveProperty("idempotencyKey");
  });
});
