import { mockDeep } from "jest-mock-extended";
import { PrismaService } from "../../prisma/prisma.service";
import { OrderOperationsMetricsService } from "./order-operations-metrics.service";

describe("OrderOperationsMetricsService", () => {
  const now = new Date("2026-09-04T12:00:00Z");
  function setup(reviewAt: Date | null, refundAt: Date | null) {
    const prisma = mockDeep<PrismaService>();
    prisma.inventoryReservation.count.mockResolvedValueOnce(7).mockResolvedValueOnce(2);
    prisma.order.aggregate.mockResolvedValue({ _count: 3, _min: { updatedAt: reviewAt } } as never);
    prisma.payment.aggregate.mockResolvedValue({ _count: 4, _min: { updatedAt: refundAt } } as never);
    prisma.$transaction.mockImplementation(async (fn: any) => fn(prisma));
    return { prisma, service: new OrderOperationsMetricsService(prisma) };
  }

  it("reports counts and maximum queue ages without returning personal data", async () => {
    const { prisma, service } = setup(new Date("2026-09-04T10:30:00Z"), new Date("2026-09-04T11:45:00Z"));
    expect(await service.snapshot(now)).toEqual({ activeReservations: 7, overdueReservations: 2, paymentReviewOrders: 3, refundPendingPayments: 4, maxPaymentReviewAgeMinutes: 90, maxRefundPendingAgeMinutes: 15 });
    expect(prisma.inventoryReservation.count).toHaveBeenNthCalledWith(1, { where: { status: "active" } });
    expect(prisma.inventoryReservation.count).toHaveBeenNthCalledWith(2, { where: { status: "active", expiresAt: { lte: now } } });
    expect(prisma.order.aggregate).toHaveBeenCalledWith({ where: { status: "payment_review" }, _count: true, _min: { updatedAt: true } });
    expect(prisma.payment.aggregate).toHaveBeenCalledWith({ where: { status: "refund_pending" }, _count: true, _min: { updatedAt: true } });
  });

  it("uses zero ages for empty queues and clamps clock skew", async () => {
    const { service } = setup(null, new Date("2026-09-04T12:01:00Z"));
    expect(await service.snapshot(now)).toMatchObject({ maxPaymentReviewAgeMinutes: 0, maxRefundPendingAgeMinutes: 0 });
  });
});
