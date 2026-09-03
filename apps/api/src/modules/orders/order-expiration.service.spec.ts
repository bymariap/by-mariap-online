import { mockDeep } from "jest-mock-extended";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../../prisma/prisma.service";
import { OrderExpirationService } from "./order-expiration.service";
import { OrderInventoryService } from "./order-inventory.service";
import { OrderLockService } from "./order-lock.service";

describe("OrderExpirationService", () => {
  const now = new Date("2026-09-01T12:00:00Z");
  const tx = mockDeep<Prisma.TransactionClient>();
  const prisma = mockDeep<PrismaService>();
  const inventory = mockDeep<OrderInventoryService>();
  const orderLock = mockDeep<OrderLockService>();
  const service = new OrderExpirationService(prisma, inventory, orderLock);
  const reservation = {
    id: "r1", orderId: "o1", status: "active", expiresAt: now,
    createdAt: now, updatedAt: now,
    items: [{ id: "ri1", reservationId: "r1", orderItemId: "oi1", productId: "product-1", quantity: 1 }],
    order: {
      id: "o1", status: "pending",
      payment: { id: "p1", orderId: "o1", status: "pending" },
    },
  };

  beforeEach(() => {
    jest.resetAllMocks();
    prisma.$transaction.mockImplementation(async (work: any) => work(tx));
    tx.$queryRaw.mockResolvedValue([{ id: "r1", orderId: "o1" }]);
    tx.inventoryReservation.findUnique.mockResolvedValue(reservation as any);
    inventory.releaseActive.mockResolvedValue({ ...reservation, status: "released", items: [] } as any);
  });

  it("expires a due pending order, updates payment, releases once and records the system timeout", async () => {
    expect(await service.expireBatch(now)).toEqual({ claimed: 1, expired: 1, released: 1, skipped: 0 });
    expect(orderLock.lock).toHaveBeenCalledWith(tx, "o1");
    expect(orderLock.lock.mock.invocationCallOrder[0]).toBeLessThan(tx.inventoryReservation.findUnique.mock.invocationCallOrder[0]);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
    expect(tx.$queryRaw.mock.invocationCallOrder[1]).toBeLessThan(inventory.releaseActive.mock.invocationCallOrder[0]);
    expect(tx.order.update).toHaveBeenCalledWith({ where: { id: "o1" }, data: { status: "expired" } });
    expect(tx.payment.updateMany).toHaveBeenCalledWith({ where: { orderId: "o1" }, data: { status: "expired" } });
    expect(inventory.releaseActive).toHaveBeenCalledTimes(1);
    expect(inventory.releaseActive).toHaveBeenCalledWith(tx, "o1", "reservation_timeout", "reservation:r1:timeout");
    expect(tx.orderEvent.create).toHaveBeenCalledWith({ data: {
      orderId: "o1", idempotencyKey: "reservation:r1:timeout:event:reservation_timeout",
      type: "reservation_timeout", previousStatus: "pending", nextStatus: "expired",
      actorId: null, metadata: { actor: "system", reservationId: "r1" },
    } });
  });

  it.each([
    ["consumed", { status: "consumed" }],
    ["released", { status: "released" }],
    ["future", { expiresAt: new Date(now.getTime() + 1) }],
    ["no deadline", { expiresAt: null }],
    ["changed order", { order: { ...reservation.order, status: "paid" } }],
    ["approved payment", { order: { ...reservation.order, payment: { status: "approved" } } }],
    ["refund pending", { order: { ...reservation.order, payment: { status: "refund_pending" } } }],
    ["refunded", { order: { ...reservation.order, payment: { status: "refunded" } } }],
  ])("skips %s after locked reread without mutating", async (_name, changes) => {
    tx.inventoryReservation.findUnique.mockResolvedValue({ ...reservation, ...changes } as any);
    expect(await service.expireBatch(now)).toEqual({ claimed: 1, expired: 0, released: 0, skipped: 1 });
    expect(inventory.releaseActive).not.toHaveBeenCalled();
    expect(tx.order.update).not.toHaveBeenCalled();
    expect(tx.payment.updateMany).not.toHaveBeenCalled();
    expect(tx.orderEvent.create).not.toHaveBeenCalled();
  });

  it("skips a deleted reservation", async () => {
    tx.inventoryReservation.findUnique.mockResolvedValue(null);
    expect(await service.expireBatch(now)).toEqual({ claimed: 1, expired: 0, released: 0, skipped: 1 });
  });

  it("does not expire when inventory reports that no active reservation was released", async () => {
    inventory.releaseActive.mockResolvedValue(null);
    expect(await service.expireBatch(now)).toEqual({ claimed: 1, expired: 0, released: 0, skipped: 1 });
    expect(tx.order.update).not.toHaveBeenCalled();
    expect(tx.payment.updateMany).not.toHaveBeenCalled();
  });

  it("returns zero counts when no candidate could be claimed", async () => {
    tx.$queryRaw.mockResolvedValue([]);
    expect(await service.expireBatch(now)).toEqual({ claimed: 0, expired: 0, released: 0, skipped: 0 });
    expect(orderLock.lock).not.toHaveBeenCalled();
  });

  it("propagates transaction failure so a batch is retryable", async () => {
    inventory.releaseActive.mockRejectedValue(new Error("inventory failure"));
    await expect(service.expireBatch(now)).rejects.toThrow("inventory failure");
  });
});
