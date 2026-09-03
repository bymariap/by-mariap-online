import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../../prisma/prisma.service";
import { OrderInventoryService } from "./order-inventory.service";
import { OrderLockService } from "./order-lock.service";

export interface ExpirationCounts {
  claimed: number;
  expired: number;
  released: number;
  skipped: number;
}

@Injectable()
export class OrderExpirationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly inventory: OrderInventoryService,
    private readonly orderLock: OrderLockService,
  ) {}

  async expireBatch(now = new Date()): Promise<ExpirationCounts> {
    return this.prisma.$transaction(async (tx) => {
      // Claim the SAME advisory lock used by every order writer, without waiting.
      // Row-locking a reservation first would invert the webhook's lock order.
      // MATERIALIZED bounds lock attempts to 50, even with a volatile function.
      const claimed = await tx.$queryRaw<Array<{ id: string; orderId: string }>>`
        WITH candidates AS MATERIALIZED (
          SELECT id, "orderId" FROM "InventoryReservation"
          WHERE status = 'active' AND "expiresAt" <= ${now}
          ORDER BY "expiresAt", id
          LIMIT 50
        )
        SELECT id, "orderId" FROM candidates
        WHERE pg_try_advisory_xact_lock(hashtext('order'), hashtext("orderId"))
      `;
      const counts: ExpirationCounts = {
        claimed: claimed.length, expired: 0, released: 0, skipped: 0,
      };

      type RecheckedReservation = Prisma.InventoryReservationGetPayload<{
        include: { items: true; order: { include: { payment: true } } };
      }>;
      const rechecked: Array<{
        candidate: { id: string; orderId: string };
        reservation: RecheckedReservation | null;
      }> = [];
      for (const candidate of claimed) {
        await this.orderLock.lock(tx, candidate.orderId);
        const reservation = await tx.inventoryReservation.findUnique({
          where: { id: candidate.id },
          include: { items: true, order: { include: { payment: true } } },
        });
        rechecked.push({ candidate, reservation });
      }

      // Every batch locks the complete product union before the first release.
      // PostgreSQL's ORDER BY gives all concurrent batches one global row-lock
      // order, independent of their interleaved reservation expiry order.
      const productIds = [...new Set(rechecked.flatMap(({ reservation }) =>
        reservation?.items.map(({ productId }) => productId) ?? [],
      ))];
      if (productIds.length > 0) {
        await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM "Product"
          WHERE id IN (${Prisma.join(productIds)})
          ORDER BY id
          FOR UPDATE
        `;
      }

      for (const { candidate, reservation } of rechecked) {
        const paymentStatus = reservation?.order.payment?.status;
        if (
          !reservation || reservation.status !== "active" ||
          !reservation.expiresAt || reservation.expiresAt > now ||
          reservation.order.status !== "pending" ||
          paymentStatus === "approved" || paymentStatus === "refund_pending" ||
          paymentStatus === "refunded"
        ) {
          counts.skipped++;
          continue;
        }
        const causeKey = `reservation:${reservation.id}:timeout`;
        const released = await this.inventory.releaseActive(
          tx, candidate.orderId, "reservation_timeout", causeKey,
        );
        if (!released) {
          counts.skipped++;
          continue;
        }
        await tx.order.update({
          where: { id: candidate.orderId }, data: { status: "expired" },
        });
        await tx.payment.updateMany({
          where: { orderId: candidate.orderId }, data: { status: "expired" },
        });
        await tx.orderEvent.create({ data: {
          orderId: candidate.orderId,
          idempotencyKey: `${causeKey}:event:reservation_timeout`,
          type: "reservation_timeout", previousStatus: "pending", nextStatus: "expired",
          actorId: null, metadata: { actor: "system", reservationId: reservation.id },
        } });
        counts.expired++;
        counts.released++;
      }
      return counts;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 30_000 });
  }
}
