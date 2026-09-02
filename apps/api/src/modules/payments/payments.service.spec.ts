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

const prisma = mockDeep<PrismaService>();
const wompi = mockDeep<WompiClient>();
const orders = mockDeep<OrdersService>();
const svc = new PaymentsService(prisma, wompi, orders);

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
  });

  it("returns intent data for an owned pending order", async () => {
    orders.findByReference.mockResolvedValueOnce({
      id: "o1",
      reference: "BMR-1",
      status: "pending",
      total: 100000,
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
    expect(orders.findByReference).toHaveBeenCalledWith("BMR-1", {
      userId: "u1",
    });
    expect(wompi.buildIntent).toHaveBeenCalledWith({
      reference: "BMR-1",
      amountInCents: 10000000,
    });
  });

  it("rejects intent for non-pending order", async () => {
    orders.findByReference.mockResolvedValueOnce({
      id: "o1",
      reference: "BMR-1",
      status: "paid",
      total: 100000,
    } as any);
    await expect(
      svc.createIntent("BMR-1", { userId: "u1" }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(wompi.buildIntent).not.toHaveBeenCalled();
  });

  it.each([
    ["a foreign authenticated user", { userId: "u2" }],
    ["a guest with a different token", { guestToken: "wrong-token" }],
    ["a missing order", { userId: "u1" }],
  ])("does not build an intent for %s", async (_case, buyer) => {
    orders.findByReference.mockRejectedValueOnce(new NotFoundException());

    await expect(svc.createIntent("BMR-X", buyer)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(orders.findByReference).toHaveBeenCalledWith("BMR-X", buyer);
    expect(wompi.buildIntent).not.toHaveBeenCalled();
  });

  it("passes a guest token to the same ownership check", async () => {
    orders.findByReference.mockResolvedValueOnce({
      id: "o1",
      reference: "BMR-1",
      status: "pending",
      total: 100000,
    } as any);
    wompi.buildIntent.mockReturnValueOnce({
      reference: "BMR-1",
      amountInCents: 10000000,
      currency: "COP",
      publicKey: "pk",
      integritySignature: "sig",
    });

    await svc.createIntent("BMR-1", { guestToken: "guest-token-1" });

    expect(orders.findByReference).toHaveBeenCalledWith(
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
    (prisma.$transaction as any).mockImplementationOnce(async (fn: any) => fn(db));

    await svc.processWebhook(body);

    expect(db.order.updateMany).toHaveBeenCalledWith({
      where: { id: "o1", status: { in: ["pending", "cancelled"] } },
      data: { status: "paid" },
    });
  });

  it("marks paid and decrements stock atomically", async () => {
    const { body, checksum } = makeEvent("APPROVED");
    const db = webhookDb({
      order: {
        id: "o1",
        reference: "BMR-1",
        status: "pending",
        total: 100000,
        items: [{ id: "oi1", productId: "p1", quantity: 2 }],
      },
    });
    (prisma.$transaction as any).mockImplementationOnce(async (fn: any) => fn(db));

    await svc.processWebhook(body);
    expect(db.$queryRaw).toHaveBeenCalled();
    expect(db.webhookLog.update).toHaveBeenCalledWith({
      where: {
        provider_eventKey: { provider: "wompi", eventKey: checksum },
      },
      data: { processedAt: expect.any(Date) },
    });
    expect(db.order.updateMany).toHaveBeenCalledWith({
      where: { id: "o1", status: { in: ["pending", "cancelled"] } },
      data: { status: "paid" },
    });
    expect(db.product.update).toHaveBeenCalledTimes(1);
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
  });

  it.each([
    ["DECLINED", "declined"],
    ["VOIDED", "voided"],
    ["ERROR", "error"],
  ])("maps %s to the matching persisted payment status", async (providerStatus, paymentStatus) => {
    const { body } = makeEvent(providerStatus);
    const db = webhookDb();
    (prisma.$transaction as any).mockImplementationOnce(async (fn: any) => fn(db));

    await svc.processWebhook(body);

    expect(db.order.updateMany).toHaveBeenCalledWith({
      where: { id: "o1", status: "pending" },
      data: { status: "cancelled" },
    });
    expect(db.payment.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { orderId: "o1", status: { not: "approved" } },
      data: expect.objectContaining({ status: paymentStatus }),
    }));
  });

  it("lets a later APPROVED retry recover a previously cancelled order", async () => {
    const { body } = makeEvent("APPROVED", "BMR-1", "tx_retry");
    const db = webhookDb({
      order: {
        id: "o1",
        reference: "BMR-1",
        status: "cancelled",
        total: 100000,
        items: [{ id: "oi1", productId: "p1", quantity: 1 }],
      },
    });
    (prisma.$transaction as any).mockImplementationOnce(async (fn: any) => fn(db));

    await svc.processWebhook(body);

    expect(db.order.updateMany).toHaveBeenCalledWith({
      where: { id: "o1", status: { in: ["pending", "cancelled"] } },
      data: { status: "paid" },
    });
    expect(db.product.update).toHaveBeenCalledTimes(1);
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
    expect(db.order.findUnique).toHaveBeenCalledWith({
      where: { reference: "BMR-1" },
      include: { items: true },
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
  };
} = {}) {
  const order = options.order ?? {
    id: "o1",
    reference: "BMR-1",
    status: "pending",
    total: 100000,
    items: [],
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
      findUnique: jest.fn().mockResolvedValue(order),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    payment: {
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    product: { update: jest.fn().mockResolvedValue({}) },
  };
}
