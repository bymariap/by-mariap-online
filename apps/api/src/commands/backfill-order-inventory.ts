import { Prisma, PrismaClient } from "@prisma/client";
import { OrderInventoryService } from "../modules/orders/order-inventory.service";
import { OrderLockService } from "../modules/orders/order-lock.service";
import { OrderInventoryError } from "../modules/orders/order-errors";
import { readReservationTtlMinutes } from "../modules/orders/reservation-config";

export interface BackfillCounts {
  scanned: number;
  consumed: number;
  reserved: number;
  expired: number;
  cancelled: number;
  skipped: number;
  unknown: number;
}

export class BackfillClassificationError extends Error {
  constructor(readonly counts: BackfillCounts, readonly orderIds: string[]) {
    super("Unclassifiable orders; the entire backfill was rolled back");
  }
}

class DryRunRollback extends Error {
  constructor(readonly counts: BackfillCounts) { super("Dry-run rollback"); }
}

export async function backfillOrderInventory(
  prisma: PrismaClient,
  options: { mode: "dry-run" | "apply"; now?: Date },
  inventory = new OrderInventoryService(),
): Promise<BackfillCounts> {
  if (options.mode !== "apply" && options.mode !== "dry-run") throw new Error("Explicit mode required");
  const now = options.now ?? new Date();
  if (!Number.isFinite(now.getTime())) throw new Error("Invalid cutover timestamp");
  const ttlMs = readReservationTtlMinutes() * 60_000;
  const lock = new OrderLockService();
  try {
    return await prisma.$transaction(async (tx) => {
      const counts: BackfillCounts = { scanned: 0, consumed: 0, reserved: 0, expired: 0, cancelled: 0, skipped: 0, unknown: 0 };
      const unknown: string[] = [];
      // Deterministic first-created-first allocation. The maintenance window is
      // mandatory: no checkout, scheduler, webhook or admin writers may run.
      const orders = await tx.order.findMany({ select: { id: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
      for (const { id } of orders) {
        counts.scanned++;
        await lock.lock(tx, id);
        const order = await tx.order.findUniqueOrThrow({ where: { id }, include: { items: true, payment: true, reservations: { select: { id: true } } } });
        const eventKey = `backfill-inventory:v1:${id}`;
        if (order.reservations.length || await tx.orderEvent.findUnique({ where: { idempotencyKey: eventKey } })) {
          counts.skipped++;
          continue;
        }
        const items = order.items.map((item) => ({ orderItemId: item.id, productId: item.productId, quantity: item.quantity }));
        const expiresAt = new Date(order.createdAt.getTime() + ttlMs);
        const consumed = ["paid", "preparing", "shipped", "delivered"].includes(order.status);
        const invalidItems = !items.length || items.some((item) => !Number.isSafeInteger(item.quantity) || item.quantity <= 0);
        const pendingPaymentConflict = order.status === "pending" && order.payment && order.payment.status !== "pending";
        if (
          (!consumed && order.status !== "pending" && order.status !== "cancelled") ||
          (order.status !== "cancelled" && invalidItems) || pendingPaymentConflict ||
          (order.status === "pending" && (order.createdAt > now || !Number.isFinite(expiresAt.getTime())))
        ) {
          counts.unknown++;
          unknown.push(id);
          continue;
        }
        let classification: "consumed" | "reserved" | "expired" | "cancelled";
        if (consumed) {
          // Historical fulfillment already affected the legacy stock. Record
          // ownership only; no reserve/consume stock delta can be reconstructed.
          await tx.inventoryReservation.create({ data: {
            orderId: id, status: "consumed", expiresAt: null, consumedAt: now, items: { create: items },
          } });
          classification = "consumed";
        } else if (order.status === "cancelled") {
          classification = "cancelled";
        } else {
          classification = "expired";
          if (expiresAt > now) {
            // reserve() may throw after a conditional decrement on a later
            // product. A savepoint is required before catching that error.
            await tx.$executeRaw`SAVEPOINT backfill_reservation`;
            try {
              const reservation = await inventory.reserve(tx, id, items, expiresAt);
              if (!reservation) throw new Error(`Missing reservation for ${id}`);
              classification = "reserved";
            } catch (error) {
              await tx.$executeRaw`ROLLBACK TO SAVEPOINT backfill_reservation`;
              if (!(error instanceof OrderInventoryError) || (error.getResponse() as { code?: string }).code !== "OUT_OF_STOCK") throw error;
            } finally {
              await tx.$executeRaw`RELEASE SAVEPOINT backfill_reservation`;
            }
          }
          if (classification === "expired") {
            await tx.order.update({ where: { id }, data: { status: "expired" } });
            await tx.payment.updateMany({ where: { orderId: id }, data: { status: "expired" } });
          }
        }
        counts[classification]++;
        await tx.orderEvent.create({ data: {
          orderId: id, idempotencyKey: eventKey, type: "inventory.backfilled",
          previousStatus: order.status, nextStatus: classification === "expired" ? "expired" : order.status,
          metadata: { classification, cutoverAt: now.toISOString(), ttlMinutes: ttlMs / 60_000, historical: classification === "consumed" },
        } });
      }
      if (unknown.length) throw new BackfillClassificationError(counts, unknown);
      // Execute exactly the same cumulative stock decisions as apply, then
      // roll back rows, movements, statuses and audit markers together.
      if (options.mode === "dry-run") throw new DryRunRollback(counts);
      return counts;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 120_000 });
  } catch (error) {
    if (error instanceof DryRunRollback) return error.counts;
    throw error;
  }
}

export function parseBackfillMode(args: string[]): "dry-run" | "apply" {
  if (args.length === 1 && args[0] === "--dry-run") return "dry-run";
  if (args.length === 1 && args[0] === "--apply") return "apply";
  throw new Error("Usage: backfill-order-inventory --dry-run | --apply (exactly one mode)");
}

// Deliberately no Nest bootstrap: importing AppModule would start cron jobs
// before the cutover has finished classifying historical inventory.
if (require.main === module) {
  void (async () => {
    let prisma: PrismaClient | undefined;
    try {
      const mode = parseBackfillMode(process.argv.slice(2));
      prisma = new PrismaClient();
      const counts = await backfillOrderInventory(prisma, { mode });
      console.log(JSON.stringify({ mode, persisted: mode === "apply", counts }));
    } catch (error) {
      console.error(JSON.stringify({
        persisted: false,
        error: error instanceof Error ? error.message : "Backfill failed",
        ...(error instanceof BackfillClassificationError ? { counts: error.counts, orderIds: error.orderIds } : {}),
      }));
      process.exitCode = 1;
    } finally {
      await prisma?.$disconnect();
    }
  })();
}
