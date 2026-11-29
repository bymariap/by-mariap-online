import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";
import { randomUUID } from "crypto";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../../prisma/prisma.service";
import { CartService, CartOwner } from "../cart/cart.service";
import { ShippingService } from "../shipping/shipping.service";
import { CreateOrderDto } from "./dto/create-order.dto";
import { OrderStatus } from "@prisma/client";
import { fromZonedTime } from "date-fns-tz";
import type { OrderAdminDTO, OrderDTO, OrderPageDTO } from "@bymariap/types";
import {
  hashGuestAccessToken,
  matchesGuestAccessToken,
} from "./order-access";
import { ListOrdersQueryDto } from "./dto/list-orders-query.dto";
import { OrderInventoryService } from "./order-inventory.service";
import { readReservationTtlMinutes } from "./reservation-config";
import {
  cartChangedError,
  OrderInventoryError,
  outOfStockError,
} from "./order-errors";
import { OrderLockService } from "./order-lock.service";
import { CancelOrderDto } from "./dto/cancel-order.dto";
import { RecordRefundDto } from "./dto/record-refund.dto";

export interface OrderBuyer {
  userId?: string;
  guestToken?: string;
  /** The request carried an invalid or expired access token. */
  sessionExpired?: boolean;
}

@Injectable()
export class OrdersService {
  constructor(
    private prisma: PrismaService,
    private cart: CartService,
    private shipping: ShippingService,
    private inventory: OrderInventoryService,
    private orderLock: OrderLockService,
  ) {}

  private readonly reservationTtlMinutes = readReservationTtlMinutes();

  async createFromCart(owner: CartOwner, dto: CreateOrderDto) {
    const cartHandle = owner.userId
      ? await this.cart.getForUser(owner.userId)
      : await this.cart.getForGuest(owner.guestToken!);

    if (!owner.userId) {
      if (!dto.guestEmail || !dto.guestPhone) {
        throw new BadRequestException(
          "guestEmail and guestPhone required for guest checkout",
        );
      }
    }

    const zone = await this.shipping.findById(dto.shippingZoneId);

    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        WITH cart_lock AS (
          SELECT pg_advisory_xact_lock(
            hashtext('cart'),
            hashtext(${cartHandle.id})
          )
        )
        SELECT 1::int AS "acquired" FROM cart_lock
      `;
      const cart = await tx.cart.findFirst({
        where: owner.userId
          ? { id: cartHandle.id, customerId: owner.userId }
          : { id: cartHandle.id, guestToken: owner.guestToken },
        include: {
          items: {
            include: { product: { select: { name: true } } },
            orderBy: { id: "asc" },
          },
        },
      });
      if (!cart) throw new NotFoundException();
      if (cart.items.length === 0) {
        throw new BadRequestException("Cart is empty");
      }

      const subtotal = cart.items.reduce(
        (sum, item) => sum + item.quantity * item.unitPriceSnapshot,
        0,
      );
      const shippingCost = zone.priceCop;
      const total = subtotal + shippingCost;
      const reference = `BMR-${randomUUID().slice(0, 8).toUpperCase()}`;
      const now = new Date();
      const expiresAt = new Date(
        now.getTime() + this.reservationTtlMinutes * 60 * 1000,
      );

      const order = await tx.order.create({
        data: {
          reference,
          customerId: owner.userId,
          guestEmail: owner.userId ? null : dto.guestEmail!,
          guestPhone: owner.userId ? null : dto.guestPhone!,
          guestAccessTokenHash: owner.userId
            ? null
            : hashGuestAccessToken(owner.guestToken!),
          subtotal,
          shippingCost,
          total,
          status: "pending",
          shippingAddress:
            dto.shippingAddress as unknown as Prisma.InputJsonValue,
          shippingMethod: zone.name,
          items: {
            create: cart.items.map((it) => ({
              productId: it.productId,
              nameSnapshot: it.product.name,
              quantity: it.quantity,
              unitPriceSnapshot: it.unitPriceSnapshot,
            })),
          },
        },
        include: { items: true },
      });

      const payment = await tx.payment.create({
        data: {
          orderId: order.id,
          provider: "wompi",
          status: "pending",
          amount: total,
          currency: "COP",
        },
      });

      const reservation = await this.inventory.reserve(
        tx,
        order.id,
        order.items.map((item) => ({
          orderItemId: item.id,
          productId: item.productId,
          quantity: item.quantity,
        })),
        expiresAt,
      );

      for (const item of cart.items) {
        const claimed = await tx.cartItem.deleteMany({
          where: {
            id: item.id,
            cartId: cart.id,
            productId: item.productId,
            quantity: item.quantity,
            unitPriceSnapshot: item.unitPriceSnapshot,
          },
        });
        if (claimed.count !== 1) throw cartChangedError(item.id);
      }

      return this.shape({
        ...order,
        payment,
        reservations: reservation ? [reservation] : [],
      });
    });
  }

  async findByReference(reference: string, buyer: OrderBuyer) {
    return this.findBuyerOrder({ reference }, buyer);
  }

  /**
   * Reads only the fields needed to create a payment intent, after applying
   * the same ownership check used by all buyer order reads.
   */
  async findPayableByReference(reference: string, buyer: OrderBuyer) {
    const ownership = await this.prisma.order.findUnique({
      where: { reference },
      select: { customerId: true, guestAccessTokenHash: true },
    });
    this.assertBuyerAccess(ownership, buyer);

    const order = await this.prisma.order.findUnique({
      where: { reference },
      select: {
        id: true,
        reference: true,
        status: true,
        total: true,
        payment: { select: { status: true } },
        reservations: {
          orderBy: { createdAt: "desc" },
          take: 1,
          select: { status: true, expiresAt: true },
        },
      },
    });
    if (!order) throw new NotFoundException();

    return {
      id: order.id,
      reference: order.reference,
      status: order.status,
      total: order.total,
      payment: order.payment ? { status: order.payment.status } : null,
      reservation: order.reservations[0] ?? null,
    };
  }

  async findMineById(id: string, userId: string) {
    return this.findBuyerOrder({ id }, { userId });
  }

  async listForUser(userId: string) {
    const rows = await this.prisma.order.findMany({
      where: { customerId: userId },
      include: this.buyerOrderRelations,
      orderBy: { createdAt: "desc" },
    });
    return rows.map((o) => this.shape(o));
  }

  async listAdmin(dto: ListOrdersQueryDto): Promise<OrderPageDTO> {
    const page = dto.page ?? 1;
    const pageSize = dto.pageSize ?? 20;
    const guestOrderIds = dto.search
      ? await this.findGuestFullNameOrderIds(dto.search)
      : [];
    const where = this.buildAdminWhere(dto, guestOrderIds);
    const select = {
      id: true,
      reference: true,
      status: true,
      total: true,
      createdAt: true,
      guestEmail: true,
      guestPhone: true,
      shippingAddress: true,
      customer: {
        select: { id: true, fullName: true, email: true, phone: true },
      },
      payment: {
        select: {
          provider: true,
          status: true,
          providerTxId: true,
          amount: true,
          currency: true,
          updatedAt: true,
        },
      },
    } satisfies Prisma.OrderSelect;
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.order.findMany({
        where,
        select,
        skip: (page - 1) * pageSize,
        take: pageSize,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      }),
      this.prisma.order.count({ where }),
    ]);

    return {
      items: rows.map((order) => this.shapeAdminListRow(order)),
      total,
      page,
      pageSize,
    };
  }

  async findAdminById(id: string): Promise<OrderAdminDTO> {
    const order = await this.prisma.order.findUnique({
      where: { id },
      select: {
        id: true,
        reference: true,
        status: true,
        customerId: true,
        guestEmail: true,
        guestPhone: true,
        subtotal: true,
        shippingCost: true,
        total: true,
        shippingAddress: true,
        shippingMethod: true,
        cancellationSource: true,
        cancellationReasonCode: true,
        cancellationNote: true,
        cancelledAt: true,
        cancelledByUserId: true,
        createdAt: true,
        updatedAt: true,
        items: {
          select: {
            id: true,
            productId: true,
            nameSnapshot: true,
            quantity: true,
            unitPriceSnapshot: true,
          },
        },
        customer: {
          select: { id: true, fullName: true, email: true, phone: true },
        },
        payment: {
          select: {
            provider: true,
            status: true,
            providerTxId: true,
            amount: true,
            currency: true,
            updatedAt: true,
            refund: {
              select: {
                reference: true,
                note: true,
                recordedByUserId: true,
                recordedAt: true,
              },
            },
          },
        },
        reservations: {
          orderBy: { createdAt: "desc" },
          take: 1,
          select: { status: true, expiresAt: true },
        },
      },
    });
    if (!order) throw new NotFoundException();
    const shortages = order.status === "payment_review"
      ? await this.inventory.getShortages(
          this.prisma as unknown as Prisma.TransactionClient,
          order.items.map((item) => ({
            orderItemId: item.id,
            productId: item.productId,
            quantity: item.quantity,
          })),
        )
      : [];
    return this.shapeAdminDetail(order, shortages);
  }

  async updateStatus(id: string, next: OrderStatus) {
    const order = await this.prisma.order.findUnique({
      where: { id },
      select: { id: true, status: true },
    });
    if (!order) throw new NotFoundException();
    if (!isValidAdminTransition(order.status, next)) {
      throw new ConflictException(
        `Invalid transition ${order.status} → ${next}`,
      );
    }
    const updated = await this.prisma.order.updateMany({
      where: { id, status: order.status },
      data: { status: next },
    });
    if (updated.count === 0) {
      throw new ConflictException("Order status changed before this update");
    }
    return this.findAdminById(id);
  }

  async allocateInventory(id: string, actorId: string): Promise<OrderAdminDTO> {
    try {
      await this.prisma.$transaction(async (tx) => {
        const { order, items } = await this.readAllocatableOrder(tx, id);
        const shortages = await this.inventory.getShortages(tx, items);
        if (shortages.length > 0) throw outOfStockError(shortages);

        await this.inventory.tryAcquireConsumed(
          tx,
          order.id,
          items,
          `admin-allocate-inventory:${order.id}`,
        );
        const updated = await tx.order.updateMany({
          where: { id: order.id, status: "payment_review" },
          data: { status: "paid" },
        });
        if (updated.count !== 1) {
          throw new ConflictException({
            code: "INVALID_ORDER_TRANSITION",
            message: "Order status changed before inventory allocation",
          });
        }
        await tx.orderEvent.createMany({
          data: [
            {
              orderId: order.id,
              idempotencyKey: `admin-allocate-inventory:${order.id}:event:order.paid`,
              type: "order.paid",
              previousStatus: "payment_review",
              nextStatus: "paid",
              actorId,
              metadata: { source: "admin_inventory_allocation" },
            },
          ],
          skipDuplicates: true,
        });
      });
    } catch (error) {
      if (error instanceof OrderInventoryError) {
        const response = error.getResponse() as {
          code?: string;
        };
        if (response.code === "OUT_OF_STOCK") {
          const shortages = await this.prisma.$transaction(async (tx) => {
            const { items } = await this.readAllocatableOrder(tx, id);
            return this.inventory.getShortages(tx, items);
          });
          throw new ConflictException({
            code: "INVENTORY_SHORTAGE",
            message: "Insufficient stock for one or more products",
            details: { shortages },
          });
        }
      }
      throw error;
    }
    return this.findAdminById(id);
  }

  private async readAllocatableOrder(
    tx: Prisma.TransactionClient,
    id: string,
  ) {
    await this.orderLock.lock(tx, id);
    const order = await tx.order.findUnique({
      where: { id },
      select: {
        id: true,
        status: true,
        items: {
          select: { id: true, productId: true, quantity: true },
          orderBy: { id: "asc" },
        },
        payment: { select: { status: true } },
      },
    });
    if (!order) throw new NotFoundException();
    if (
      order.status !== "payment_review" ||
      order.payment?.status !== "approved"
    ) {
      throw new ConflictException({
        code: "INVALID_ORDER_TRANSITION",
        message: "Inventory can only be allocated to an approved payment_review order",
      });
    }
    return {
      order,
      items: order.items.map((item) => ({
        orderItemId: item.id,
        productId: item.productId,
        quantity: item.quantity,
      })),
    };
  }

  async cancelAdmin(
    id: string,
    dto: CancelOrderDto,
    actorId: string,
  ): Promise<OrderAdminDTO> {
    await this.prisma.$transaction(async (tx) => {
      await this.orderLock.lock(tx, id);
      const order = await tx.order.findUnique({
        where: { id },
        select: {
          id: true,
          status: true,
          payment: { select: { status: true } },
        },
      });
      if (!order) throw new NotFoundException();
      if (!ADMIN_CANCELLABLE_STATUSES.includes(order.status)) {
        throw new ConflictException({
          code: "CANCELLATION_NOT_ALLOWED",
          message: "This order cannot be cancelled",
          details: { status: order.status },
        });
      }

      const causeKey = `admin-cancel:${id}`;
      const reason = `Administrative cancellation: ${dto.reasonCode}`;
      const cancellationNote = dto.note?.trim() || null;
      const cancelledAt = new Date();
      if (order.status === "pending") {
        await this.inventory.releaseActive(tx, id, reason, causeKey);
      } else if (order.status === "paid" || order.status === "preparing") {
        await this.inventory.returnConsumed(tx, id, reason, actorId, causeKey);
      }

      await tx.payment.update({
        where: { orderId: id },
        data: {
          status: order.status === "pending" ? "cancelled" : "refund_pending",
        },
      });
      // Fulfillment uses an optimistic update rather than the shared lock.
      // Losing its CAS must roll back stock/payment changes made above.
      const cancelled = await tx.order.updateMany({
        where: { id, status: order.status },
        data: {
          status: "cancelled",
          cancellationSource: "admin",
          cancellationReasonCode: dto.reasonCode,
          cancellationNote,
          cancelledByUserId: actorId,
          cancelledAt,
        },
      });
      if (cancelled.count !== 1) {
        throw new ConflictException({
          code: "CANCELLATION_NOT_ALLOWED",
          message: "Order status changed before cancellation",
        });
      }
      await tx.orderEvent.createMany({
        data: [
          {
            orderId: id,
            idempotencyKey: `${causeKey}:event:order.cancelled`,
            type: "order.cancelled",
            previousStatus: order.status,
            nextStatus: "cancelled",
            actorId,
            metadata: {
              source: "admin",
              reasonCode: dto.reasonCode,
              note: cancellationNote,
            },
          },
        ],
        skipDuplicates: true,
      });
    });
    return this.findAdminById(id);
  }

  /**
   * Records the outcome of a refund completed outside this application.
   * It intentionally does not call Wompi or move money.
   */
  async recordRefund(
    id: string,
    dto: RecordRefundDto,
    actorId: string,
  ): Promise<OrderAdminDTO> {
    await this.prisma.$transaction(async (tx) => {
      await this.orderLock.lock(tx, id);
      const order = await tx.order.findUnique({
        where: { id },
        select: {
          id: true,
          status: true,
          payment: {
            select: {
              id: true,
              status: true,
              refund: { select: { id: true } },
            },
          },
        },
      });
      if (!order) throw new NotFoundException();
      if (order.payment?.refund) {
        throw new ConflictException({
          code: "REFUND_ALREADY_RECORDED",
          message: "A completed refund is already recorded for this payment",
        });
      }
      if (order.status !== "cancelled" || order.payment?.status !== "refund_pending") {
        throw new ConflictException({
          code: "REFUND_NOT_PENDING",
          message: "Only cancelled orders with a refund_pending payment can record a refund",
        });
      }

      const now = new Date();
      await tx.paymentRefund.create({
        data: {
          paymentId: order.payment.id,
          reference: dto.refundReference,
          note: dto.note,
          recordedByUserId: actorId,
          recordedAt: now,
        },
      });
      await tx.payment.update({
        where: { id: order.payment.id },
        data: { status: "refunded" },
      });
      await tx.orderEvent.createMany({
        data: [
          {
            orderId: id,
            idempotencyKey: `admin-record-refund:${order.payment.id}:event:payment.refunded`,
            type: "payment.refunded",
            previousStatus: "cancelled",
            nextStatus: "cancelled",
            actorId,
            metadata: { source: "manual_external_refund" },
          },
        ],
        skipDuplicates: true,
      });
    });
    return this.findAdminById(id);
  }

  private buildAdminWhere(
    dto: ListOrdersQueryDto,
    guestOrderIds: string[],
  ): Prisma.OrderWhereInput {
    const where: Prisma.OrderWhereInput = {};
    if (dto.status) where.status = dto.status;

    if (dto.from || dto.to) {
      const createdAt: Prisma.DateTimeFilter = {};
      if (dto.from) {
        createdAt.gte = fromZonedTime(`${dto.from}T00:00:00`, "America/Bogota");
      }
      if (dto.to) {
        const dayStart = fromZonedTime(`${dto.to}T00:00:00`, "America/Bogota");
        createdAt.lte = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000 - 1);
      }
      where.createdAt = createdAt;
    }

    const search = dto.search;
    if (search) {
      where.OR = [
        { reference: { contains: search, mode: "insensitive" } },
        { guestEmail: { contains: search, mode: "insensitive" } },
        { guestPhone: { contains: search, mode: "insensitive" } },
        {
          customer: {
            is: {
              OR: [
                { fullName: { contains: search, mode: "insensitive" } },
                { email: { contains: search, mode: "insensitive" } },
                { phone: { contains: search, mode: "insensitive" } },
              ],
            },
          },
        },
        { id: { in: guestOrderIds } },
      ];
    }
    return where;
  }

  private async findGuestFullNameOrderIds(search: string): Promise<string[]> {
    const literalPattern = `%${search.replace(/[\\%_]/g, "\\$&")}%`;
    const rows = await this.prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT "id"
      FROM "Order"
      WHERE "customerId" IS NULL
        AND "shippingAddress" ->> 'fullName' ILIKE ${literalPattern} ESCAPE '\\'
    `);
    return rows.map((row) => row.id);
  }

  private shapeAdminListRow(order: any): OrderPageDTO["items"][number] {
    return {
      id: order.id,
      reference: order.reference,
      status: order.status,
      customer: this.shapeAdminCustomer(order),
      payment: this.shapeAdminPayment(order.payment),
      total: order.total,
      createdAt: order.createdAt.toISOString(),
    };
  }

  private shapeAdminDetail(
    order: any,
    shortages: OrderAdminDTO["shortages"] = [],
  ): OrderAdminDTO {
    return {
      id: order.id,
      reference: order.reference,
      status: order.status,
      customerId: order.customerId,
      guestEmail: order.guestEmail,
      guestPhone: order.guestPhone,
      subtotal: order.subtotal,
      shippingCost: order.shippingCost,
      total: order.total,
      shippingAddress: order.shippingAddress,
      shippingMethod: order.shippingMethod,
      items: order.items.map((item: any) => ({
        id: item.id,
        productId: item.productId,
        nameSnapshot: item.nameSnapshot,
        quantity: item.quantity,
        unitPriceSnapshot: item.unitPriceSnapshot,
      })),
      createdAt: order.createdAt.toISOString(),
      updatedAt: order.updatedAt.toISOString(),
      customer: this.shapeAdminCustomer(order),
      payment: this.shapeAdminPayment(order.payment),
      reservation: this.shapeReservation(order.reservations?.[0]),
      cancellation: this.shapeCancellation(order),
      shortages,
      refund: this.shapeRefund(order.payment?.refund),
      allowedNextStatuses: ADMIN_TRANSITIONS[order.status as OrderStatus],
    };
  }

  private shapeAdminCustomer(order: any) {
    if (order.customer) {
      return {
        id: order.customer.id,
        fullName: order.customer.fullName,
        email: order.customer.email,
        phone: order.customer.phone,
        kind: "registered" as const,
      };
    }
    return {
      id: null,
      fullName: order.shippingAddress?.fullName ?? "Guest",
      email: order.guestEmail,
      phone: order.guestPhone,
      kind: "guest" as const,
    };
  }

  private shapeAdminPayment(payment: any) {
    if (!payment) return null;

    return {
      provider: payment.provider,
      status: payment.status,
      providerTxId: payment.providerTxId,
      amount: payment.amount,
      currency: payment.currency,
      updatedAt: payment.updatedAt.toISOString(),
    };
  }

  private shape(order: any): OrderDTO {
    return {
      id: order.id,
      reference: order.reference,
      status: order.status,
      customerId: order.customerId,
      guestEmail: order.guestEmail,
      guestPhone: order.guestPhone,
      subtotal: order.subtotal,
      shippingCost: order.shippingCost,
      total: order.total,
      shippingAddress: order.shippingAddress,
      shippingMethod: order.shippingMethod,
      items: order.items.map((it: any) => ({
        id: it.id,
        productId: it.productId,
        nameSnapshot: it.nameSnapshot,
        quantity: it.quantity,
        unitPriceSnapshot: it.unitPriceSnapshot,
      })),
      payment: this.shapeAdminPayment(order.payment),
      reservation: this.shapeReservation(order.reservations?.[0]),
      createdAt: order.createdAt.toISOString(),
      updatedAt: order.updatedAt.toISOString(),
    };
  }

  private async findBuyerOrder(
    where: Prisma.OrderWhereUniqueInput,
    buyer: OrderBuyer,
  ) {
    const ownership = await this.prisma.order.findUnique({
      where,
      select: { customerId: true, guestAccessTokenHash: true },
    });
    this.assertBuyerAccess(ownership, buyer);

    const order = await this.prisma.order.findUnique({
      where,
      include: this.buyerOrderRelations,
    });
    if (!order) throw new NotFoundException();
    return this.shape(order);
  }

  private assertBuyerAccess(
    order: { customerId: string | null; guestAccessTokenHash: string | null } | null,
    buyer: OrderBuyer,
  ): asserts order is NonNullable<typeof order> {
    const allowed = order
      ? order.customerId
        ? order.customerId === buyer.userId
        : matchesGuestAccessToken(
            buyer.guestToken,
            order.guestAccessTokenHash,
          )
      : false;
    if (!order || !allowed) {
      // With an expired token every denial answers the same way, whether or
      // not the order exists, so the response is not an existence oracle.
      if (buyer.sessionExpired) {
        throw new UnauthorizedException({
          code: "SESSION_EXPIRED",
          message: "Session expired",
        });
      }
      throw new NotFoundException();
    }
  }

  private readonly buyerOrderRelations = {
    items: true,
    payment: {
      select: {
        provider: true,
        status: true,
        providerTxId: true,
        amount: true,
        currency: true,
        updatedAt: true,
      },
    },
    reservations: {
      orderBy: { createdAt: "desc" },
      take: 1,
      select: { status: true, expiresAt: true },
    },
  } satisfies Prisma.OrderInclude;

  private shapeReservation(reservation: any) {
    if (!reservation) return null;
    return {
      status: reservation.status,
      expiresAt: reservation.expiresAt?.toISOString() ?? null,
    };
  }

  private shapeCancellation(order: any) {
    if (!order.cancellationSource || !order.cancelledAt) return null;
    return {
      source: order.cancellationSource,
      reasonCode: order.cancellationReasonCode,
      note: order.cancellationNote,
      cancelledAt: order.cancelledAt.toISOString(),
      cancelledByUserId: order.cancelledByUserId,
    };
  }

  private shapeRefund(refund: any) {
    if (!refund) return null;
    return {
      reference: refund.reference,
      note: refund.note,
      recordedByUserId: refund.recordedByUserId,
      recordedAt: refund.recordedAt.toISOString(),
    };
  }
}

const ADMIN_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  pending: [],
  paid: ["preparing"],
  preparing: ["shipped"],
  shipped: ["delivered"],
  delivered: [],
  cancelled: [],
  expired: [],
  payment_review: [],
};

const ADMIN_CANCELLABLE_STATUSES: OrderStatus[] = [
  "pending",
  "paid",
  "preparing",
  "payment_review",
];

export function isValidAdminTransition(
  from: OrderStatus,
  to: OrderStatus,
): boolean {
  return ADMIN_TRANSITIONS[from].includes(to);
}
