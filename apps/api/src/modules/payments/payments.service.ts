import {
  BadRequestException,
  Injectable,
  Logger,
  UnauthorizedException,
} from "@nestjs/common";
import { PrismaService } from "../../prisma/prisma.service";
import { WompiClient } from "./wompi.client";
import { computeEventSignature } from "./wompi.crypto";
import { OrderBuyer, OrdersService } from "../orders/orders.service";
import { OrderStatus, PaymentStatus, Prisma } from "@prisma/client";
import { OrderInventoryService } from "../orders/order-inventory.service";
import { OrderLockService } from "../orders/order-lock.service";
import { OrderInventoryError } from "../orders/order-errors";

type WebhookRejectionReason =
  | "UNKNOWN_REFERENCE"
  | "AMOUNT_MISMATCH"
  | "CURRENCY_MISMATCH";

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    private prisma: PrismaService,
    private wompi: WompiClient,
    private orders: OrdersService,
    private inventory: OrderInventoryService,
    private orderLock: OrderLockService,
  ) {}

  async createIntent(orderReference: string, buyer: OrderBuyer) {
    const order = await this.orders.findPayableByReference(orderReference, buyer);
    if (order.status === "expired") {
      throw new OrderInventoryError({
        code: "ORDER_EXPIRED",
        message: "Order has expired",
      });
    }
    if (order.status !== "pending") {
      throw new BadRequestException("Order not pending");
    }
    if (order.payment?.status !== "pending") {
      throw new BadRequestException("Payment not pending");
    }
    const reservation = order.reservation;
    if (!reservation || reservation.status !== "active") {
      throw new OrderInventoryError({
        code: "RESERVATION_INACTIVE",
        message: "Order does not have an active inventory reservation",
      });
    }
    if (!reservation.expiresAt || new Date(reservation.expiresAt).getTime() <= Date.now()) {
      throw new OrderInventoryError({
        code: "ORDER_EXPIRED",
        message: "Order inventory reservation has expired",
      });
    }
    return this.wompi.buildIntent({
      reference: order.reference,
      amountInCents: order.total * 100,
    });
  }

  async processWebhook(body: any): Promise<void> {
    const eventSecret = process.env.WOMPI_EVENT_SECRET;
    if (!eventSecret) throw new Error("WOMPI_EVENT_SECRET not configured");

    const providedChecksum = body.signature?.checksum;
    const properties = (body.signature?.properties ?? []) as string[];
    const propertyValues = properties.map((path) => ({
      path,
      value: String(pickPath(body.data, stripPrefix(path))),
    }));

    const expected = computeEventSignature({
      properties: propertyValues,
      timestamp: body.timestamp,
      eventSecret,
    });

    if (
      typeof providedChecksum !== "string" ||
      expected !== providedChecksum
    ) {
      throw new UnauthorizedException("Invalid Wompi signature");
    }

    const eventTx = body.data?.transaction;
    if (!eventTx?.id) throw new BadRequestException("Malformed event");

    // The standard event signature authenticates the transaction id, status
    // and amount, but not its reference. Resolve the signed id through Wompi
    // and use only the provider response to select and reconcile the order.
    const tx = await this.wompi.getTransaction(String(eventTx.id));
    if (tx.id !== String(eventTx.id) || !tx.reference) {
      throw new BadRequestException("Wompi transaction does not match event");
    }

    const orderRef = tx.reference;
    const wompiStatus = tx.status;

    await this.prisma.$transaction(async (db) => {
      // Serialize deliveries of the same event inside PostgreSQL. A concurrent
      // retry waits for this transaction; if it commits, the retry observes
      // processedAt, and if it rolls back, the retry is free to process it.
      await db.$queryRaw`
        WITH event_lock AS (
          SELECT pg_advisory_xact_lock(
            hashtext('wompi'),
            hashtext(${providedChecksum})
          )
        )
        SELECT 1::int AS "acquired" FROM event_lock
      `;

      const existing = await db.webhookLog.findUnique({
        where: {
          provider_eventKey: { provider: "wompi", eventKey: providedChecksum },
        },
        select: { processedAt: true },
      });
      if (existing?.processedAt) return;
      if (!existing) {
        await db.webhookLog.create({
          data: {
            provider: "wompi",
            eventKey: providedChecksum,
            eventType: body.event ?? "unknown",
            rawPayload: body,
          },
        });
      }

      const orderMatch = await db.order.findUnique({
        where: { reference: orderRef },
        select: { id: true },
      });
      if (!orderMatch) {
        await this.rejectEvent(db, providedChecksum, "UNKNOWN_REFERENCE", tx.id);
        return;
      }

      await this.orderLock.lock(db, orderMatch.id);
      const order = await db.order.findUnique({
        where: { id: orderMatch.id },
        include: { items: true, payment: true, reservations: true },
      });
      if (!order) {
        await this.rejectEvent(db, providedChecksum, "UNKNOWN_REFERENCE", tx.id);
        return;
      }

      if (Number(tx.amount_in_cents) !== order.total * 100) {
        await this.rejectEvent(db, providedChecksum, "AMOUNT_MISMATCH", tx.id);
        return;
      }
      if (tx.currency !== "COP") {
        await this.rejectEvent(db, providedChecksum, "CURRENCY_MISMATCH", tx.id);
        return;
      }

      const causeKey = `webhook:wompi:${providedChecksum}`;
      if (wompiStatus === "APPROVED") {
        await this.reconcileApproved(db, order, tx.id, body, causeKey);
      } else if (isRejectedWompiStatus(wompiStatus)) {
        if (
          order.status === "pending" &&
          !SETTLED_PAYMENT_STATUSES.includes(order.payment?.status as PaymentStatus)
        ) {
          const reason = REJECTED_WOMPI_CANCELLATION_REASON[wompiStatus];
          const cancelled = await db.order.updateMany({
            where: { id: order.id, status: "pending" },
            data: {
              status: "cancelled",
              cancellationSource: "provider",
              cancellationReasonCode: reason,
              cancellationNote: null,
              cancelledAt: new Date(),
            },
          });
          if (cancelled.count === 1) {
            await this.inventory.releaseActive(
              db,
              order.id,
              reason,
              causeKey,
            );
          }
          await db.payment.updateMany({
            where: {
              orderId: order.id,
              status: { notIn: SETTLED_PAYMENT_STATUSES },
            },
            data: {
              status: REJECTED_WOMPI_PAYMENT_STATUS[wompiStatus],
              providerTxId: tx.id,
              rawPayload: body,
            },
          });
        }
      }

      await db.webhookLog.update({
        where: {
          provider_eventKey: { provider: "wompi", eventKey: providedChecksum },
        },
        data: { processedAt: new Date() },
      });
    });
  }

  // Deterministic rejections never succeed on retry: persist the event as
  // processed with its reason so Wompi gets a 2xx and redeliveries short-circuit.
  private async rejectEvent(
    db: Prisma.TransactionClient,
    eventKey: string,
    rejectionReason: WebhookRejectionReason,
    providerTxId: string,
  ): Promise<void> {
    this.logger.warn(
      `Wompi webhook rejected: ${rejectionReason} (transaction ${providerTxId})`,
    );
    await db.webhookLog.update({
      where: { provider_eventKey: { provider: "wompi", eventKey } },
      data: { processedAt: new Date(), rejectionReason },
    });
  }

  private async reconcileApproved(
    db: Prisma.TransactionClient,
    order: Prisma.OrderGetPayload<{
      include: { items: true; payment: true; reservations: true };
    }>,
    providerTxId: string,
    rawPayload: Prisma.InputJsonValue,
    causeKey: string,
  ): Promise<void> {
    const paymentTrace = {
      providerTxId,
      previousProviderTxId: order.payment?.providerTxId ?? null,
      previousPaymentStatus: order.payment?.status ?? null,
    };
    if (
      order.payment?.status === "refund_pending" ||
      order.payment?.status === "refunded"
    ) return;

    // An administrative cancellation always wins, even over an earlier approval.
    if (order.status === "cancelled" && order.cancellationSource === "admin") {
      await db.payment.update({
        where: { orderId: order.id },
        data: { status: "refund_pending", providerTxId, rawPayload },
      });
      await this.recordOrderEvent(db, order, "payment.late_approval", causeKey, order.status, {
        ...paymentTrace,
        paymentStatus: "refund_pending",
      });
      return;
    }
    // In particular, approved + payment_review is already reconciled: a later
    // delivery must not acquire newly available stock without an admin decision.
    if (order.payment?.status === "approved") return;

    let nextOrderStatus: OrderStatus = order.status;
    if (order.status === "pending") {
      const hasActiveReservation = order.reservations.some(
        (reservation) => reservation.status === "active",
      );
      const consumed = hasActiveReservation
        ? await this.inventory.consumeActive(db, order.id, causeKey)
        : null;
      await db.order.updateMany({
        where: { id: order.id, status: "pending" },
        data: { status: consumed ? "paid" : "payment_review" },
      });
      nextOrderStatus = consumed ? "paid" : "payment_review";
    } else if (
      order.status === "expired" ||
      (order.status === "cancelled" && order.cancellationSource === "provider")
    ) {
      // tryAcquireConsumed can lose a later product CAS after earlier decrements.
      // Only OUT_OF_STOCK is recoverable, and only after reverting ALL acquisition
      // effects. Other errors abort the outer transaction and leave the event retryable.
      await db.$executeRaw`SAVEPOINT wompi_inventory_acquisition`;
      let acquired = false;
      try {
        acquired = Boolean(
          await this.inventory.tryAcquireConsumed(
            db,
            order.id,
            order.items.map((item) => ({
              orderItemId: item.id,
              productId: item.productId,
              quantity: item.quantity,
            })),
            causeKey,
          ),
        );
      } catch (error) {
        if (
          !(error instanceof OrderInventoryError) ||
          (error.getResponse() as { code?: string }).code !== "OUT_OF_STOCK"
        ) throw error;
        await db.$executeRaw`ROLLBACK TO SAVEPOINT wompi_inventory_acquisition`;
      }
      await db.$executeRaw`RELEASE SAVEPOINT wompi_inventory_acquisition`;
      await db.order.updateMany({
        where: { id: order.id, status: order.status },
        data: { status: acquired ? "paid" : "payment_review" },
      });
      nextOrderStatus = acquired ? "paid" : "payment_review";
    }

    await db.payment.update({
      where: { orderId: order.id },
      data: { status: "approved", providerTxId, rawPayload },
    });
    await this.recordOrderEvent(db, order, "payment.approved", causeKey, nextOrderStatus, paymentTrace);
  }

  private async recordOrderEvent(
    db: Prisma.TransactionClient,
    order: { id: string; status: OrderStatus },
    type: string,
    causeKey: string,
    nextStatus: OrderStatus,
    metadata: Prisma.InputJsonObject,
  ): Promise<void> {
    await db.orderEvent.createMany({
      data: [
        {
          orderId: order.id,
          idempotencyKey: `${causeKey}:event:${type}`,
          type,
          previousStatus: order.status,
          nextStatus,
          metadata,
        },
      ],
      skipDuplicates: true,
    });
  }
}

const SETTLED_PAYMENT_STATUSES: PaymentStatus[] = [
  "approved",
  "refund_pending",
  "refunded",
];

const REJECTED_WOMPI_PAYMENT_STATUS = {
  DECLINED: "declined",
  VOIDED: "voided",
  ERROR: "error",
} as const satisfies Record<string, PaymentStatus>;

const REJECTED_WOMPI_CANCELLATION_REASON = {
  DECLINED: "payment_declined",
  VOIDED: "payment_voided",
  ERROR: "payment_error",
} as const satisfies Record<keyof typeof REJECTED_WOMPI_PAYMENT_STATUS, string>;

function isRejectedWompiStatus(
  status: string,
): status is keyof typeof REJECTED_WOMPI_PAYMENT_STATUS {
  return status in REJECTED_WOMPI_PAYMENT_STATUS;
}

function stripPrefix(path: string): string {
  // Wompi properties are paths into the event payload below the "data" wrapper, e.g.
  // "transaction.id" → we resolve against body.data so we strip nothing; if your
  // mapping differs, adjust here.
  return path;
}

function pickPath(root: any, path: string): unknown {
  return path
    .split(".")
    .reduce<any>((acc, key) => (acc == null ? acc : acc[key]), root);
}
