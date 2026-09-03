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
import { OrderInventoryError } from "../orders/order-errors";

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
      data: { status: "cancelled" },
    });
    expect(inventory.releaseActive).toHaveBeenCalledWith(
      db,
      "o1",
      `Payment ${providerStatus.toLowerCase()}`,
      `webhook:wompi:${checksum}`,
    );
    expect(inventory.releaseActive).toHaveBeenCalledTimes(1);
    expect(db.payment.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { orderId: "o1", status: { not: "approved" } },
      data: expect.objectContaining({ status: paymentStatus }),
    }));
  });

  it("does not apply Task 5 late-approval recovery to a cancelled order", async () => {
    const { body } = makeEvent("APPROVED", "BMR-1", "tx_retry");
    const db = webhookDb({
      order: {
        id: "o1",
        reference: "BMR-1",
        status: "cancelled",
        total: 100000,
        items: [{ id: "oi1", productId: "p1", quantity: 1 }],
        reservations: [{ status: "released" }],
      },
    });
    (prisma.$transaction as any).mockImplementationOnce(async (fn: any) => fn(db));

    await svc.processWebhook(body);

    expect(db.order.updateMany).not.toHaveBeenCalled();
    expect(inventory.consumeActive).not.toHaveBeenCalled();
    expect(db.product.update).not.toHaveBeenCalled();
    expect(db.payment.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "approved", providerTxId: "tx_retry" }),
    }));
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
      include: { items: true, reservations: true },
    });
  });

  it.each([
    [9999999, "COP"],
    [10000000, "USD"],
  ])("rejects an approved transaction whose amount or currency does not match", async (amount, currency) => {
    const { body } = makeEvent("APPROVED", "BMR-1", `tx_${currency}`, amount);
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

    await expect(svc.processWebhook(body)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(db.order.updateMany).not.toHaveBeenCalled();
    expect(db.payment.update).not.toHaveBeenCalled();
  });
});

function webhookDb(options: {
  processedAt?: Date | null;
  order?: {
    id: string;
    reference: string;
    status: string;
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
  return {
    $queryRaw: jest.fn().mockResolvedValue([{ acquired: 1 }]),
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
  };
}
