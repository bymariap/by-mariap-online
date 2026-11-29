import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { InventoryShortageLineDTO } from "@bymariap/types";
import {
  inventoryInconsistentError,
  outOfStockError,
} from "./order-errors";

export interface InventoryAllocationItem {
  orderItemId: string;
  productId: string;
  quantity: number;
}

type ReservationWithItems = Prisma.InventoryReservationGetPayload<{
  include: { items: true };
}>;

type ReservationStatus =
  | "active"
  | "consumed"
  | "released"
  | "returned";

type ReservationMovementType =
  | "reservation_created"
  | "reservation_consumed"
  | "reservation_released"
  | "reservation_returned";

interface ProductAllocation {
  productId: string;
  quantity: number;
}

@Injectable()
export class OrderInventoryService {
  async reserve(
    tx: Prisma.TransactionClient,
    orderId: string,
    items: InventoryAllocationItem[],
    expiresAt: Date,
  ): Promise<ReservationWithItems | null> {
    const causeKey = `order:${orderId}:initial-reservation`;
    const eventKey = this.eventKey(causeKey, "inventory.reserved");
    if (await this.hasEvent(tx, eventKey)) {
      return this.findLatestReservation(tx, orderId, [
        "active",
        "consumed",
        "released",
        "returned",
      ]);
    }

    const sortedItems = this.sortItems(items);
    await this.assertAvailable(tx, sortedItems);
    await this.decrementProducts(tx, sortedItems);

    const reservation = await tx.inventoryReservation.create({
      data: {
        orderId,
        status: "active",
        expiresAt,
        items: {
          create: sortedItems.map((item) => ({
            orderItemId: item.orderItemId,
            productId: item.productId,
            quantity: item.quantity,
          })),
        },
      },
      include: { items: true },
    });

    await this.recordMovements(
      tx,
      orderId,
      reservation,
      "reservation_created",
      (quantity) => -quantity,
      "Stock reserved for order",
      causeKey,
      null,
    );
    await this.recordEvent(
      tx,
      orderId,
      "inventory.reserved",
      causeKey,
      reservation.id,
      null,
      null,
    );
    return reservation;
  }

  async consumeActive(
    tx: Prisma.TransactionClient,
    orderId: string,
    causeKey: string,
  ): Promise<ReservationWithItems | null> {
    return this.transition(
      tx,
      orderId,
      "active",
      "consumed",
      "reservation_consumed",
      () => 0,
      "Stock reservation consumed",
      causeKey,
      null,
      false,
    );
  }

  async releaseActive(
    tx: Prisma.TransactionClient,
    orderId: string,
    reason: string,
    causeKey: string,
  ): Promise<ReservationWithItems | null> {
    return this.transition(
      tx,
      orderId,
      "active",
      "released",
      "reservation_released",
      (quantity) => quantity,
      reason,
      causeKey,
      null,
      true,
    );
  }

  async returnConsumed(
    tx: Prisma.TransactionClient,
    orderId: string,
    reason: string,
    actorUserId: string,
    causeKey: string,
  ): Promise<ReservationWithItems | null> {
    return this.transition(
      tx,
      orderId,
      "consumed",
      "returned",
      "reservation_returned",
      (quantity) => quantity,
      reason,
      causeKey,
      actorUserId,
      true,
    );
  }

  async tryAcquireConsumed(
    tx: Prisma.TransactionClient,
    orderId: string,
    items: InventoryAllocationItem[],
    causeKey: string,
  ): Promise<ReservationWithItems | null> {
    const eventKey = this.eventKey(causeKey, "inventory.acquired");
    if (await this.hasEvent(tx, eventKey)) {
      return this.findLatestReservation(tx, orderId, ["consumed"]);
    }

    const sortedItems = this.sortItems(items);
    await this.assertAvailable(tx, sortedItems);
    await this.decrementProducts(tx, sortedItems);

    const reservation = await tx.inventoryReservation.create({
      data: {
        orderId,
        status: "consumed",
        expiresAt: null,
        consumedAt: new Date(),
        items: {
          create: sortedItems.map((item) => ({
            orderItemId: item.orderItemId,
            productId: item.productId,
            quantity: item.quantity,
          })),
        },
      },
      include: { items: true },
    });

    await this.recordMovements(
      tx,
      orderId,
      reservation,
      "reservation_created",
      (quantity) => -quantity,
      "Stock acquired for consumed order",
      causeKey,
      null,
    );
    await this.recordEvent(
      tx,
      orderId,
      "inventory.acquired",
      causeKey,
      reservation.id,
      null,
      null,
    );
    return reservation;
  }

  async getShortages(
    tx: Prisma.TransactionClient,
    items: InventoryAllocationItem[],
  ): Promise<InventoryShortageLineDTO[]> {
    const allocations = this.groupByProduct(items);
    const products = await tx.product.findMany({
      where: { id: { in: allocations.map((item) => item.productId) } },
      select: { id: true, name: true, stockQuantity: true },
    });
    const productsById = new Map(products.map((product) => [product.id, product]));

    return allocations.flatMap((allocation) => {
      const product = productsById.get(allocation.productId);
      const available = product?.stockQuantity ?? 0;
      if (available >= allocation.quantity) return [];
      return [
        {
          productId: allocation.productId,
          productName: product?.name ?? allocation.productId,
          required: allocation.quantity,
          available,
          missing: allocation.quantity - available,
        },
      ];
    });
  }

  private async transition(
    tx: Prisma.TransactionClient,
    orderId: string,
    fromStatus: ReservationStatus,
    toStatus: ReservationStatus,
    movementType: "reservation_consumed" | "reservation_released" | "reservation_returned",
    delta: (quantity: number) => number,
    reason: string,
    causeKey: string,
    actorId: string | null,
    restoresStock: boolean,
  ): Promise<ReservationWithItems | null> {
    const eventType = `inventory.${toStatus}`;
    const eventKey = this.eventKey(causeKey, eventType);
    if (await this.hasEvent(tx, eventKey)) {
      return this.findLatestReservation(tx, orderId, [toStatus]);
    }

    const reservation = await this.findLatestReservation(tx, orderId, [
      fromStatus,
    ]);
    if (!reservation) return null;

    const transitionedAt = new Date();
    const transitionAudit = this.transitionAuditData(toStatus, transitionedAt, reason);
    const changed = await tx.inventoryReservation.updateMany({
      where: { id: reservation.id, status: fromStatus },
      data: {
        status: toStatus,
        expiresAt: null,
        ...transitionAudit,
      },
    });
    if (changed.count !== 1) return null;

    const transitioned = {
      ...reservation,
      status: toStatus,
      expiresAt: null,
      ...transitionAudit,
    } as ReservationWithItems;
    if (restoresStock) {
      await this.incrementProducts(tx, transitioned.items);
    }
    await this.recordMovements(
      tx,
      orderId,
      transitioned,
      movementType,
      delta,
      reason,
      causeKey,
      actorId,
    );
    await this.recordEvent(
      tx,
      orderId,
      eventType,
      causeKey,
      reservation.id,
      reason,
      actorId,
    );
    return transitioned;
  }

  private async assertAvailable(
    tx: Prisma.TransactionClient,
    items: InventoryAllocationItem[],
  ): Promise<void> {
    const shortages = await this.getShortages(tx, items);
    if (shortages.length > 0) throw outOfStockError(shortages);
  }

  private async decrementProducts(
    tx: Prisma.TransactionClient,
    items: InventoryAllocationItem[],
  ): Promise<void> {
    for (const allocation of this.groupByProduct(items)) {
      const updated = await tx.product.updateMany({
        where: {
          id: allocation.productId,
          stockQuantity: { gte: allocation.quantity },
        },
        data: { stockQuantity: { decrement: allocation.quantity } },
      });
      if (updated.count !== 1) {
        const shortages = await this.getShortages(
          tx,
          items.filter((item) => item.productId === allocation.productId),
        );
        throw outOfStockError(
          shortages.length > 0
            ? shortages
            : [
                {
                  productId: allocation.productId,
                  productName: allocation.productId,
                  required: allocation.quantity,
                  available: 0,
                  missing: allocation.quantity,
                },
              ],
        );
      }
    }
  }

  private async incrementProducts(
    tx: Prisma.TransactionClient,
    items: ReservationWithItems["items"],
  ): Promise<void> {
    for (const allocation of this.groupByProduct(items)) {
      const updated = await tx.product.updateMany({
        where: { id: allocation.productId },
        data: { stockQuantity: { increment: allocation.quantity } },
      });
      if (updated.count !== 1) {
        throw inventoryInconsistentError(allocation.productId);
      }
    }
  }

  private async recordMovements(
    tx: Prisma.TransactionClient,
    orderId: string,
    reservation: ReservationWithItems,
    type: ReservationMovementType,
    delta: (quantity: number) => number,
    reason: string,
    causeKey: string,
    actorId: string | null,
  ): Promise<void> {
    const items = [...reservation.items].sort(
      (left, right) =>
        left.productId.localeCompare(right.productId) ||
        left.orderItemId.localeCompare(right.orderItemId),
    );
    await tx.inventoryMovement.createMany({
      data: items.map((item) => ({
        productId: item.productId,
        orderId,
        orderItemId: item.orderItemId,
        reservationId: reservation.id,
        type,
        quantity: item.quantity,
        delta: delta(item.quantity),
        idempotencyKey: `${causeKey}:movement:${type}:${item.id}`,
        actorId,
        reason,
        metadata: { reservationId: reservation.id },
      })),
      skipDuplicates: true,
    });
  }

  private async recordEvent(
    tx: Prisma.TransactionClient,
    orderId: string,
    type: string,
    causeKey: string,
    reservationId: string,
    reason: string | null,
    actorId: string | null,
  ): Promise<void> {
    await tx.orderEvent.createMany({
      data: [
        {
          orderId,
          idempotencyKey: this.eventKey(causeKey, type),
          type,
          actorId,
          metadata: {
            reservationId,
            ...(reason === null ? {} : { reason }),
          },
        },
      ],
      skipDuplicates: true,
    });
  }

  private async hasEvent(
    tx: Prisma.TransactionClient,
    idempotencyKey: string,
  ): Promise<boolean> {
    return Boolean(
      await tx.orderEvent.findUnique({
        where: { idempotencyKey },
        select: { id: true },
      }),
    );
  }

  private findLatestReservation(
    tx: Prisma.TransactionClient,
    orderId: string,
    statuses: ReservationStatus[],
  ): Promise<ReservationWithItems | null> {
    return tx.inventoryReservation.findFirst({
      where: { orderId, status: { in: statuses } },
      orderBy: { createdAt: "desc" },
      include: { items: true },
    });
  }

  private groupByProduct(
    items: Array<{ productId: string; quantity: number }>,
  ): ProductAllocation[] {
    const quantities = new Map<string, number>();
    for (const item of items) {
      quantities.set(
        item.productId,
        (quantities.get(item.productId) ?? 0) + item.quantity,
      );
    }
    return [...quantities.entries()]
      .map(([productId, quantity]) => ({ productId, quantity }))
      .sort((left, right) => left.productId.localeCompare(right.productId));
  }

  private sortItems(items: InventoryAllocationItem[]): InventoryAllocationItem[] {
    return [...items].sort(
      (left, right) =>
        left.productId.localeCompare(right.productId) ||
        left.orderItemId.localeCompare(right.orderItemId),
    );
  }

  private eventKey(causeKey: string, type: string): string {
    return `${causeKey}:event:${type}`;
  }

  private transitionAuditData(
    toStatus: ReservationStatus,
    transitionedAt: Date,
    reason: string,
  ) {
    if (toStatus === "consumed") return { consumedAt: transitionedAt };
    if (toStatus === "released") {
      return { releasedAt: transitionedAt, releaseReason: reason };
    }
    if (toStatus === "returned") {
      return { returnedAt: transitionedAt, releaseReason: reason };
    }
    return {};
  }
}
