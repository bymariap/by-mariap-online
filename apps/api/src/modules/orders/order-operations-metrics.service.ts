import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../../prisma/prisma.service";

export interface OrderOperationsSnapshot {
  activeReservations: number;
  overdueReservations: number;
  paymentReviewOrders: number;
  refundPendingPayments: number;
  maxPaymentReviewAgeMinutes: number;
  maxRefundPendingAgeMinutes: number;
}

@Injectable()
export class OrderOperationsMetricsService {
  constructor(private readonly prisma: PrismaService) {}
  async snapshot(now = new Date()): Promise<OrderOperationsSnapshot> {
    // Queue rows are not updated by duplicate settled webhooks. Their updatedAt
    // therefore marks entry into the current unresolved state, not order creation.
    const ageMinutes = (since: Date | null) => since
      ? Math.max(0, (now.getTime() - since.getTime()) / 60_000) : 0;
    return this.prisma.$transaction(async (tx) => {
      const activeReservations = await tx.inventoryReservation.count({ where: { status: "active" } });
      const overdueReservations = await tx.inventoryReservation.count({ where: { status: "active", expiresAt: { lte: now } } });
      const review = await tx.order.aggregate({ where: { status: "payment_review" }, _count: true, _min: { updatedAt: true } });
      const refund = await tx.payment.aggregate({ where: { status: "refund_pending" }, _count: true, _min: { updatedAt: true } });
      return {
        activeReservations, overdueReservations,
        paymentReviewOrders: review._count, refundPendingPayments: refund._count,
        maxPaymentReviewAgeMinutes: ageMinutes(review._min.updatedAt),
        maxRefundPendingAgeMinutes: ageMinutes(refund._min.updatedAt),
      };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }
}
