import { mockDeep, mockReset } from "jest-mock-extended";
import {
  BadRequestException,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";
import { PrismaService } from "../../prisma/prisma.service";
import { WompiClient } from "./wompi.client";
import { PaymentsService } from "./payments.service";
import { computeEventSignature } from "./wompi.crypto";
import { OrdersService } from "../orders/orders.service";
import { OrderInventoryService } from "../orders/order-inventory.service";
import { OrderLockService } from "../orders/order-lock.service";
import { OrderInventoryError, outOfStockError } from "../orders/order-errors";

const prisma = mockDeep<PrismaService>();
const wompi = mockDeep<WompiClient>();
const orders = mockDeep<OrdersService>();
const inventory = mockDeep<OrderInventoryService>();
const orderLock = mockDeep<OrderLockService>();
const svc = new PaymentsService(prisma, wompi, orders, inventory, orderLock);

function makeEvent(
  status: string,
  ref = "BMR-1",
  txId = "tx_1",
  amountInCents = 10000000,
) {
  const timestamp = 1700000000;
  process.env.WOMPI_EVENT_SECRET = "evsec";
  const properties = [
    { path: "transaction.id", value: txId },
    { path: "transaction.status", value: status },
    { path: "transaction.amount_in_cents", value: String(amountInCents) },
  ];
  const checksum = computeEventSignature({
    properties,
    timestamp,
    eventSecret: "evsec",
  });
  wompi.getTransaction.mockResolvedValue({
    id: txId,
    reference: ref,
    status: status as any,
    amount_in_cents: amountInCents,
    currency: "COP",
  });
  return {
    body: {
      event: "transaction.updated",
      data: {
        transaction: {
          id: txId,
          reference: ref,
          status,
          amount_in_cents: amountInCents,
          currency: "COP",
        },
      },
      timestamp,
      signature: { checksum, properties: properties.map((p) => p.path) },
    },
    checksum,
  };
}

describe("PaymentsService.createIntent", () => {
  beforeEach(() => {
    mockReset(prisma);
    mockReset(wompi);
    mockReset(orders);
    mockReset(inventory);
    mockReset(orderLock);
    jest.useFakeTimers().setSystemTime(new Date("2026-09-01T12:00:00.000Z"));
  });

  afterEach(() => jest.useRealTimers());

  it("returns intent data for an owned order with a live pending reservation", async () => {
    (orders as any).findPayableByReference.mockResolvedValueOnce({
      id: "o1",
      reference: "BMR-1",
      status: "pending",
      total: 100000,
      payment: { status: "pending" },
      reservation: {
        status: "active",
        expiresAt: "2026-09-01T12:30:00.000Z",
      },
    } as any);
    wompi.buildIntent.mockReturnValueOnce({
      reference: "BMR-1",
      amountInCents: 10000000,
      currency: "COP",
      publicKey: "pk",
      integritySignature: "sig",
    });
    const out = await svc.createIntent("BMR-1", { userId: "u1" });
    expect(out.amountInCents).toBe(10000000);
    expect((orders as any).findPayableByReference).toHaveBeenCalledWith("BMR-1", {
      userId: "u1",
    });
    expect(wompi.buildIntent).toHaveBeenCalledWith({
      reference: "BMR-1",
      amountInCents: 10000000,
    });
  });

  it("rejects intent for a non-pending order", async () => {
    (orders as any).findPayableByReference.mockResolvedValueOnce({
      id: "o1",
      reference: "BMR-1",
      status: "paid",
      total: 100000,
      payment: { status: "pending" },
      reservation: { status: "active", expiresAt: "2026-09-01T12:30:00.000Z" },
    } as any);
    await expect(
      svc.createIntent("BMR-1", { userId: "u1" }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(wompi.buildIntent).not.toHaveBeenCalled();
  });

  it.each([
    ["an expired active reservation", { status: "active", expiresAt: "2026-09-01T11:59:59.999Z" }, "ORDER_EXPIRED"],
    ["a missing reservation", null, "RESERVATION_INACTIVE"],
    ["a released reservation", { status: "released", expiresAt: "2026-09-01T12:30:00.000Z" }, "RESERVATION_INACTIVE"],
  ])("returns 409 %s without building a Wompi intent", async (_case, reservation, code) => {
    (orders as any).findPayableByReference.mockResolvedValueOnce({
      id: "o1",
      reference: "BMR-1",
      status: "pending",
      total: 100000,
      payment: { status: "pending" },
      reservation,
    });

    await expect(svc.createIntent("BMR-1", { userId: "u1" })).rejects.toMatchObject({
      response: expect.objectContaining({ code }),
      status: 409,
    } as Partial<OrderInventoryError>);
    expect(wompi.buildIntent).not.toHaveBeenCalled();
  });

  it.each([
    ["a non-pending payment", "approved"],
    ["a missing payment", null],
  ])("does not build an intent for %s", async (_case, payment) => {
    (orders as any).findPayableByReference.mockResolvedValueOnce({
      id: "o1",
      reference: "BMR-1",
      status: "pending",
      total: 100000,
      payment: payment && { status: payment },
      reservation: { status: "active", expiresAt: "2026-09-01T12:30:00.000Z" },
    });

    await expect(svc.createIntent("BMR-1", { userId: "u1" })).rejects.toBeInstanceOf(BadRequestException);
    expect(wompi.buildIntent).not.toHaveBeenCalled();
  });

  it.each([
    ["a foreign authenticated user", { userId: "u2" }],
    ["a guest with a different token", { guestToken: "wrong-token" }],
    ["a missing order", { userId: "u1" }],
  ])("does not build an intent for %s", async (_case, buyer) => {
    (orders as any).findPayableByReference.mockRejectedValueOnce(new NotFoundException());

    await expect(svc.createIntent("BMR-X", buyer)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect((orders as any).findPayableByReference).toHaveBeenCalledWith("BMR-X", buyer);
    expect(wompi.buildIntent).not.toHaveBeenCalled();
  });

  it("passes a guest token to the same ownership check", async () => {
    (orders as any).findPayableByReference.mockResolvedValueOnce({
      id: "o1",
      reference: "BMR-1",
      status: "pending",
      total: 100000,
      payment: { status: "pending" },
      reservation: { status: "active", expiresAt: "2026-09-01T12:30:00.000Z" },
    } as any);
    wompi.buildIntent.mockReturnValueOnce({
      reference: "BMR-1",
      amountInCents: 10000000,
      currency: "COP",
      publicKey: "pk",
      integritySignature: "sig",
    });

    await svc.createIntent("BMR-1", { guestToken: "guest-token-1" });

    expect((orders as any).findPayableByReference).toHaveBeenCalledWith(
      "BMR-1",
      { guestToken: "guest-token-1" },
    );
  });
});

describe("PaymentsService.processWebhook", () => {
  beforeEach(() => {
    mockReset(prisma);
    mockReset(wompi);
    mockReset(orders);
    mockReset(inventory);
    mockReset(orderLock);
  });

  it("rejects when signature invalid", async () => {
    const { body } = makeEvent("APPROVED");
    body.signature.checksum = "bad";
    await expect(svc.processWebhook(body)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it("accepts the checksum from the Wompi event body without a custom header", async () => {
    const { body } = makeEvent("APPROVED");
    const db = webhookDb();
    (inventory.consumeActive as jest.Mock).mockResolvedValueOnce({
      id: "reservation-1",
      status: "consumed",
    });
    (prisma.$transaction as any).mockImplementationOnce(async (fn: any) => fn(db));

    await svc.processWebhook(body);

    expect(db.order.updateMany).toHaveBeenCalledWith({
      where: { id: "o1", status: "pending" },
      data: { status: "paid" },
    });
  });

  it("locks a pending order and consumes its active reservation without decrementing stock again", async () => {
    const { body, checksum } = makeEvent("APPROVED");
    const db = webhookDb({
      order: {
        id: "o1",
        reference: "BMR-1",
        status: "pending",
        total: 100000,
        items: [{ id: "oi1", productId: "p1", quantity: 2 }],
        reservations: [{ status: "active" }],
      },
    });
    (inventory.consumeActive as jest.Mock).mockResolvedValueOnce({
      id: "reservation-1",
      status: "consumed",
    });
    (prisma.$transaction as any).mockImplementationOnce(async (fn: any) => fn(db));

    await svc.processWebhook(body);
    expect(db.$queryRaw).toHaveBeenCalled();
    expect(orderLock.lock).toHaveBeenCalledWith(db, "o1");
    expect(db.webhookLog.update).toHaveBeenCalledWith({
      where: {
        provider_eventKey: { provider: "wompi", eventKey: checksum },
      },
      data: { processedAt: expect.any(Date) },
    });
    expect(db.order.updateMany).toHaveBeenCalledWith({
      where: { id: "o1", status: "pending" },
      data: { status: "paid" },
    });
    expect(inventory.consumeActive).toHaveBeenCalledWith(
      db,
      "o1",
      `webhook:wompi:${checksum}`,
    );
    expect(db.product.update).not.toHaveBeenCalled();
    expect(db.payment.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { orderId: "o1" },
      data: expect.objectContaining({ status: "approved", providerTxId: "tx_1" }),
    }));
  });

  it("does no work when another delivery already claimed the event", async () => {
    const { body } = makeEvent("APPROVED");
    const db = webhookDb({ processedAt: new Date("2026-08-24T12:00:00.000Z") });
    (prisma.$transaction as any).mockImplementationOnce(async (fn: any) => fn(db));

    await svc.processWebhook(body);

    expect(db.order.findUnique).not.toHaveBeenCalled();
    expect(db.product.update).not.toHaveBeenCalled();
    expect(orderLock.lock).not.toHaveBeenCalled();
    expect(inventory.consumeActive).not.toHaveBeenCalled();
  });

  it.each([
    ["DECLINED", "declined"],
    ["VOIDED", "voided"],
    ["ERROR", "error"],
  ])("maps %s to the matching persisted payment status", async (providerStatus, paymentStatus) => {
    const { body, checksum } = makeEvent(providerStatus);
    const db = webhookDb();
    (prisma.$transaction as any).mockImplementationOnce(async (fn: any) => fn(db));

    await svc.processWebhook(body);

    expect(orderLock.lock).toHaveBeenCalledWith(db, "o1");
    expect(db.order.updateMany).toHaveBeenCalledWith({
      where: { id: "o1", status: "pending" },
      data: {
        status: "cancelled",
        cancellationSource: "provider",
        cancellationReasonCode: `payment_${providerStatus.toLowerCase()}`,
        cancellationNote: null,
        cancelledAt: expect.any(Date),
      },
    });
    expect(inventory.releaseActive).toHaveBeenCalledWith(
      db,
      "o1",
      `payment_${providerStatus.toLowerCase()}`,
      `webhook:wompi:${checksum}`,
    );
    expect(inventory.releaseActive).toHaveBeenCalledTimes(1);
    expect(db.payment.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { orderId: "o1", status: { notIn: ["approved", "refund_pending", "refunded"] } },
      data: expect.objectContaining({ status: paymentStatus }),
    }));
  });

  it.each(["expired", "cancelled"])("reacquires every item on a late approval of %s/provider", async (status) => {
    const { body } = makeEvent("APPROVED", "BMR-1", "tx_retry");
    const db = webhookDb({
      order: {
        id: "o1",
        reference: "BMR-1",
        status,
        cancellationSource: status === "cancelled" ? "provider" : "system",
        cancellationReasonCode: status === "cancelled" ? "payment_declined" : "reservation_timeout",
        cancellationNote: null,
        total: 100000,
        items: [{ id: "oi1", productId: "p1", quantity: 1 }],
        reservations: [{ status: "released" }],
      },
    });
    inventory.tryAcquireConsumed.mockResolvedValueOnce({ id: "recovered", status: "consumed" } as any);
    (prisma.$transaction as any).mockImplementationOnce(async (fn: any) => fn(db));

    await svc.processWebhook(body);

    expect(db.order.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "o1", status },
      data: expect.objectContaining({ status: "paid" }),
    }));
    expect(inventory.tryAcquireConsumed).toHaveBeenCalledWith(db, "o1", [
      { orderItemId: "oi1", productId: "p1", quantity: 1 },
    ], `webhook:wompi:${body.signature.checksum}`);
    expect(inventory.consumeActive).not.toHaveBeenCalled();
    expect(db.product.update).not.toHaveBeenCalled();
    expect(db.payment.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "approved", providerTxId: "tx_retry" }),
    }));
  });

  it.each(["expired", "cancelled"])("rolls back a failed late acquisition for %s before marking payment_review", async (status) => {
    const { body } = makeEvent("APPROVED");
    const db = webhookDb({ order: {
      id: "o1", reference: "BMR-1", status, cancellationSource: "provider", total: 100000,
      cancellationReasonCode: "payment_declined", cancellationNote: null,
      items: [{ id: "oi1", productId: "p1", quantity: 2 }], reservations: [{ status: "released" }],
    } });
    inventory.tryAcquireConsumed.mockRejectedValueOnce(outOfStockError([
      { productId: "p1", productName: "Product", required: 2, available: 1, missing: 1 },
    ]));
    (prisma.$transaction as any).mockImplementationOnce(async (fn: any) => fn(db));

    await svc.processWebhook(body);

    expect(db.$executeRaw.mock.calls.map(([sql]) => sql.join(""))).toEqual([
      "SAVEPOINT wompi_inventory_acquisition",
      "ROLLBACK TO SAVEPOINT wompi_inventory_acquisition",
      "RELEASE SAVEPOINT wompi_inventory_acquisition",
    ]);
    expect(db.$executeRaw.mock.invocationCallOrder[1]).toBeLessThan(db.order.updateMany.mock.invocationCallOrder[0]);
    expect(db.order.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "payment_review" }),
    }));
    expect(db.payment.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "approved" }),
    }));
  });

  it("preserves administrative cancellation and marks an approved payment refund_pending", async () => {
    const { body } = makeEvent("APPROVED");
    const db = webhookDb({ order: {
      id: "o1", reference: "BMR-1", status: "cancelled", cancellationSource: "admin", total: 100000,
      cancellationReasonCode: "customer_request", cancellationNote: "Called support",
      items: [], reservations: [{ status: "released" }],
    } });
    (prisma.$transaction as any).mockImplementationOnce(async (fn: any) => fn(db));

    await svc.processWebhook(body);

    expect(db.order.updateMany).not.toHaveBeenCalled();
    expect(inventory.consumeActive).not.toHaveBeenCalled();
    expect(inventory.tryAcquireConsumed).not.toHaveBeenCalled();
    expect(inventory.releaseActive).not.toHaveBeenCalled();
    expect(db.payment.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "refund_pending" }),
    }));
  });

  it.each(["paid", "preparing", "shipped", "delivered", "payment_review"])("does not repeat inventory reconciliation for an approved payment in %s", async (status) => {
    const { body } = makeEvent("APPROVED", "BMR-1", "tx_second_event");
    const db = webhookDb({ order: {
      id: "o1", reference: "BMR-1", status, total: 100000, items: [],
      payment: { status: "approved" }, reservations: [{ status: "consumed" }],
    } });
    (prisma.$transaction as any).mockImplementationOnce(async (fn: any) => fn(db));
    await svc.processWebhook(body);
    expect(db.order.updateMany).not.toHaveBeenCalled();
    expect(inventory.consumeActive).not.toHaveBeenCalled();
    expect(inventory.tryAcquireConsumed).not.toHaveBeenCalled();
  });

  it.each(["approved", "refund_pending", "refunded"])("a rejection cannot cancel/release an order with payment %s", async (paymentStatus) => {
    const { body } = makeEvent("ERROR");
    const db = webhookDb({ order: {
      id: "o1", reference: "BMR-1", status: "pending", total: 100000, items: [],
      payment: { status: paymentStatus }, reservations: [{ status: "active" }],
    } });
    (prisma.$transaction as any).mockImplementationOnce(async (fn: any) => fn(db));
    await svc.processWebhook(body);
    expect(db.order.updateMany).not.toHaveBeenCalled();
    expect(db.payment.updateMany).not.toHaveBeenCalled();
    expect(inventory.releaseActive).not.toHaveBeenCalled();
  });

  it.each(["refund_pending", "refunded"])("approval does not overwrite payment %s", async (status) => {
    const { body } = makeEvent("APPROVED");
    const db = webhookDb({ order: {
      id: "o1", reference: "BMR-1", status: "cancelled", cancellationSource: "admin", total: 100000,
      cancellationReasonCode: "customer_request", cancellationNote: null,
      items: [], payment: { status }, reservations: [{ status: "returned" }],
    } });
    (prisma.$transaction as any).mockImplementationOnce(async (fn: any) => fn(db));
    await svc.processWebhook(body);
    expect(db.payment.update).not.toHaveBeenCalled();
    expect(db.order.updateMany).not.toHaveBeenCalled();
    expect(inventory.tryAcquireConsumed).not.toHaveBeenCalled();
  });

  it("keeps unexpected acquisition errors retryable instead of marking payment_review", async () => {
    const { body } = makeEvent("APPROVED");
    const db = webhookDb({ order: {
      id: "o1", reference: "BMR-1", status: "expired", total: 100000, items: [], reservations: [],
    } });
    inventory.tryAcquireConsumed.mockRejectedValueOnce(new Error("database failed"));
    (prisma.$transaction as any).mockImplementationOnce(async (fn: any) => fn(db));
    await expect(svc.processWebhook(body)).rejects.toThrow("database failed");
    expect(db.webhookLog.update).not.toHaveBeenCalled();
    expect(db.payment.update).not.toHaveBeenCalled();
  });

  it("puts an approval without an active pending reservation in payment_review", async () => {
    const { body } = makeEvent("APPROVED");
    const db = webhookDb({ order: {
      id: "o1", reference: "BMR-1", status: "pending", total: 100000, items: [], reservations: [],
    } });
    (prisma.$transaction as any).mockImplementationOnce(async (fn: any) => fn(db));
    await svc.processWebhook(body);
    expect(db.order.updateMany).toHaveBeenCalledWith({
      where: { id: "o1", status: "pending" }, data: { status: "payment_review" },
    });
    expect(inventory.tryAcquireConsumed).not.toHaveBeenCalled();
  });

  it("does not downgrade an approved payment when a rejection arrives later", async () => {
    const { body } = makeEvent("DECLINED", "BMR-1", "tx_declined");
    const db = webhookDb({
      order: { id: "o1", reference: "BMR-1", status: "paid", total: 100000, items: [] },
    });
    (prisma.$transaction as any).mockImplementationOnce(async (fn: any) => fn(db));

    await svc.processWebhook(body);

    expect(db.order.updateMany).not.toHaveBeenCalled();
    expect(db.payment.updateMany).not.toHaveBeenCalled();
  });

  it("uses the provider reference instead of an unsigned reference from the event body", async () => {
    const { body } = makeEvent("APPROVED", "BMR-1", "tx_signed");
    body.data.transaction.reference = "BMR-OTHER-SAME-AMOUNT";
    const db = webhookDb();
    (prisma.$transaction as any).mockImplementationOnce(async (fn: any) => fn(db));

    await svc.processWebhook(body);

    expect(wompi.getTransaction).toHaveBeenCalledWith("tx_signed");
    expect(db.order.findUnique).toHaveBeenNthCalledWith(1, {
      where: { reference: "BMR-1" },
      select: { id: true },
    });
    expect(db.order.findUnique).toHaveBeenNthCalledWith(2, {
      where: { id: "o1" },
      include: { items: true, payment: true, reservations: true },
    });
  });

  it.each([
    [9999999, "COP", "AMOUNT_MISMATCH"],
    [10000000, "USD", "CURRENCY_MISMATCH"],
  ])("records and acknowledges a transaction whose amount or currency does not match (%s %s)", async (amount, currency, code) => {
    const { body, checksum } = makeEvent("APPROVED", "BMR-1", `tx_${currency}`, amount);
    body.data.transaction.currency = currency;
    wompi.getTransaction.mockResolvedValueOnce({
      id: `tx_${currency}`,
      reference: "BMR-1",
      status: "APPROVED",
      amount_in_cents: amount,
      currency,
    });
    const db = webhookDb();
    (prisma.$transaction as any).mockImplementationOnce(async (fn: any) => fn(db));

    await expect(svc.processWebhook(body)).resolves.toBeUndefined();
    expect(db.order.updateMany).not.toHaveBeenCalled();
    expect(db.payment.update).not.toHaveBeenCalled();
    expect(db.webhookLog.update).toHaveBeenCalledWith({
      where: { provider_eventKey: { provider: "wompi", eventKey: checksum } },
      data: { processedAt: expect.any(Date), rejectionReason: code },
    });
  });

  it("records and acknowledges a transaction whose reference matches no order", async () => {
    const { body, checksum } = makeEvent("APPROVED", "BMR-NOPE", "tx_unknown");
    const db = webhookDb();
    db.order.findUnique = jest.fn().mockResolvedValue(null);
    (prisma.$transaction as any).mockImplementationOnce(async (fn: any) => fn(db));

    await expect(svc.processWebhook(body)).resolves.toBeUndefined();
    expect(orderLock.lock).not.toHaveBeenCalled();
    expect(db.webhookLog.update).toHaveBeenCalledWith({
      where: { provider_eventKey: { provider: "wompi", eventKey: checksum } },
      data: { processedAt: expect.any(Date), rejectionReason: "UNKNOWN_REFERENCE" },
    });
  });

  it("keeps a failing provider lookup retryable", async () => {
    const { body } = makeEvent("APPROVED");
    wompi.getTransaction.mockReset();
    wompi.getTransaction.mockRejectedValueOnce(new Error("wompi down"));
    await expect(svc.processWebhook(body)).rejects.toThrow("wompi down");
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("records a late approval event when the order was cancelled by an admin", async () => {
    const { body, checksum } = makeEvent("APPROVED", "BMR-1", "tx_late");
    const db = webhookDb({ order: {
      id: "o1", reference: "BMR-1", status: "cancelled", cancellationSource: "admin", total: 100000,
      cancellationReasonCode: "customer_request", cancellationNote: null,
      payment: { status: "pending", providerTxId: "tx_old" },
      items: [], reservations: [{ status: "released" }],
    } });
    (prisma.$transaction as any).mockImplementationOnce(async (fn: any) => fn(db));

    await svc.processWebhook(body);

    expect(db.orderEvent.createMany).toHaveBeenCalledWith({
      data: [{
        orderId: "o1",
        idempotencyKey: `webhook:wompi:${checksum}:event:payment.late_approval`,
        type: "payment.late_approval",
        previousStatus: "cancelled",
        nextStatus: "cancelled",
        metadata: {
          providerTxId: "tx_late",
          previousProviderTxId: "tx_old",
          previousPaymentStatus: "pending",
          paymentStatus: "refund_pending",
        },
      }],
      skipDuplicates: true,
    });
  });

  it.each([
    ["pending", [{ status: "active" }], "paid"],
    ["pending", [], "payment_review"],
  ])("records a payment.approved event for a pending order (case %#)", async (status, reservations, next) => {
    const { body, checksum } = makeEvent("APPROVED", "BMR-1", "tx_ok");
    const db = webhookDb({ order: {
      id: "o1", reference: "BMR-1", status, total: 100000, items: [], reservations,
    } });
    (inventory.consumeActive as jest.Mock).mockResolvedValue({ id: "r1", status: "consumed" });
    (prisma.$transaction as any).mockImplementationOnce(async (fn: any) => fn(db));

    await svc.processWebhook(body);

    expect(db.orderEvent.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({
        orderId: "o1",
        idempotencyKey: `webhook:wompi:${checksum}:event:payment.approved`,
        type: "payment.approved",
        previousStatus: status,
        nextStatus: next,
        metadata: expect.objectContaining({ providerTxId: "tx_ok", previousPaymentStatus: "pending" }),
      })],
      skipDuplicates: true,
    });
  });

  it("records a payment.approved event when an expired order is recovered", async () => {
    const { body } = makeEvent("APPROVED", "BMR-1", "tx_exp");
    const db = webhookDb({ order: {
      id: "o1", reference: "BMR-1", status: "expired", total: 100000, items: [], reservations: [],
    } });
    (inventory.tryAcquireConsumed as jest.Mock).mockResolvedValue({ id: "r1" });
    (prisma.$transaction as any).mockImplementationOnce(async (fn: any) => fn(db));

    await svc.processWebhook(body);

    expect(db.orderEvent.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({
        type: "payment.approved", previousStatus: "expired", nextStatus: "paid",
      })],
      skipDuplicates: true,
    });
  });
});

function webhookDb(options: {
  processedAt?: Date | null;
  order?: {
    id: string;
    reference: string;
    status: string;
    cancellationSource?: string;
    cancellationReasonCode?: string;
    cancellationNote?: string | null;
    payment?: { status: string; providerTxId?: string | null };
    total: number;
    items: Array<{ id: string; productId: string; quantity: number }>;
    reservations?: Array<{ status: string }>;
  };
} = {}) {
  const order = options.order ?? {
    id: "o1",
    reference: "BMR-1",
    status: "pending",
    total: 100000,
    items: [],
    reservations: [{ status: "active" }],
  };
  order.payment ??= { status: "pending" };
  return {
    $queryRaw: jest.fn().mockResolvedValue([{ acquired: 1 }]),
    $executeRaw: jest.fn().mockResolvedValue(0),
    webhookLog: {
      findUnique: jest.fn().mockResolvedValue(
        options.processedAt ? { processedAt: options.processedAt } : null,
      ),
      create: jest.fn().mockResolvedValue({ id: "w1" }),
      update: jest.fn().mockResolvedValue({ id: "w1" }),
    },
    order: {
      findUnique: jest
        .fn()
        .mockResolvedValueOnce({ id: order.id })
        .mockResolvedValue(order),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    payment: {
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    product: { update: jest.fn().mockResolvedValue({}) },
    orderEvent: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
  };
}
