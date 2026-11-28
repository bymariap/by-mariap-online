import { mockDeep, mockReset } from "jest-mock-extended";
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";
import { PrismaService } from "../../prisma/prisma.service";
import { CartService } from "../cart/cart.service";
import { ShippingService } from "../shipping/shipping.service";
import { OrdersService } from "./orders.service";
import { OrderInventoryService } from "./order-inventory.service";
import { OrderLockService } from "./order-lock.service";
import { outOfStockError } from "./order-errors";
import { hashGuestAccessToken } from "./order-access";
import { ListOrdersQueryDto } from "./dto/list-orders-query.dto";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

const prisma = mockDeep<PrismaService>();
const cart = mockDeep<CartService>();
const shipping = mockDeep<ShippingService>();
const inventory = mockDeep<OrderInventoryService>();
const orderLock = mockDeep<OrderLockService>();
const svc = new OrdersService(prisma, cart, shipping, inventory, orderLock);

const dto = {
  shippingZoneId: "z1",
  shippingAddress: {
    fullName: "Cliente",
    phone: "300",
    address: "Cl 1",
    city: "Medellín",
    notes: undefined,
  },
} as any;

describe("OrdersService.createFromCart", () => {
  beforeEach(() => {
    mockReset(prisma);
    mockReset(cart);
    mockReset(shipping);
    mockReset(inventory);
    jest.useFakeTimers().setSystemTime(new Date("2026-09-01T12:00:00.000Z"));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("creates the order, pending payment and active reservation in one transaction before clearing the cart", async () => {
    cart.getForUser.mockResolvedValueOnce({
      id: "c1",
      items: [
        {
          id: "ci1",
          productId: "p1",
          productName: "X",
          productSlug: "x",
          productImageUrl: null,
          quantity: 9,
          unitPriceSnapshot: 50000,
          lineTotal: 450000,
        },
      ],
      subtotal: 450000,
    } as any);
    shipping.findById.mockResolvedValueOnce({
      id: "z1",
      name: "Z",
      cities: [],
      priceCop: 10000,
      isPickup: false,
      createdAt: new Date(),
    } as any);
    const orderCreate = jest.fn().mockResolvedValueOnce({
      id: "o1",
      reference: "BMR-…",
      status: "pending",
      customerId: "u1",
      guestEmail: null,
      guestPhone: null,
      subtotal: 100000,
      shippingCost: 10000,
      total: 110000,
      shippingAddress: dto.shippingAddress,
      shippingMethod: "Z",
      items: [
        {
          id: "oi1",
          productId: "p1",
          nameSnapshot: "X",
          quantity: 2,
          unitPriceSnapshot: 50000,
        },
      ],
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const paymentCreate = jest.fn().mockResolvedValueOnce({
      provider: "wompi",
      status: "pending",
      providerTxId: null,
      amount: 110000,
      currency: "COP",
      updatedAt: new Date("2026-09-01T12:00:00.000Z"),
    });
    const deleteMany = jest.fn().mockResolvedValueOnce({ count: 1 });
    const tx = {
      $queryRaw: jest.fn().mockResolvedValueOnce([{ acquired: 1 }]),
      cart: {
        findFirst: jest.fn().mockResolvedValueOnce({
          id: "c1",
          customerId: "u1",
          guestToken: null,
          items: [
            {
              id: "ci1",
              productId: "p1",
              quantity: 2,
              unitPriceSnapshot: 50000,
              product: { name: "X" },
            },
          ],
        }),
      },
      order: { create: orderCreate },
      payment: { create: paymentCreate },
      cartItem: { deleteMany },
    };
    (inventory.reserve as jest.Mock).mockResolvedValueOnce({
      id: "reservation-1",
      orderId: "o1",
      status: "active",
      expiresAt: new Date("2026-09-01T12:30:00.000Z"),
      createdAt: new Date("2026-09-01T12:00:00.000Z"),
      updatedAt: new Date("2026-09-01T12:00:00.000Z"),
      items: [
        {
          id: "reservation-item-1",
          reservationId: "reservation-1",
          orderItemId: "oi1",
          productId: "p1",
          quantity: 2,
        },
      ],
    } as any);
    (prisma.$transaction as any).mockImplementationOnce(async (fn: any) =>
      fn(tx),
    );

    const out = await svc.createFromCart(
      { userId: "u1", guestToken: null },
      dto,
    );
    expect(out.subtotal).toBe(100000);
    expect(out.shippingCost).toBe(10000);
    expect(out.total).toBe(110000);
    expect(out.status).toBe("pending");
    expect(out.payment).toMatchObject({ status: "pending", amount: 110000 });
    expect(out.reservation).toEqual({
      status: "active",
      expiresAt: "2026-09-01T12:30:00.000Z",
    });
    expect(orderCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ guestAccessTokenHash: null }),
      }),
    );
    expect(paymentCreate).toHaveBeenCalledWith({
      data: {
        orderId: "o1",
        provider: "wompi",
        status: "pending",
        amount: 110000,
        currency: "COP",
      },
    });
    expect(inventory.reserve).toHaveBeenCalledWith(
      tx,
      "o1",
      [{ orderItemId: "oi1", productId: "p1", quantity: 2 }],
      new Date("2026-09-01T12:30:00.000Z"),
    );
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.cart.findFirst).toHaveBeenCalledWith({
      where: { id: "c1", customerId: "u1" },
      include: {
        items: {
          include: { product: { select: { name: true } } },
          orderBy: { id: "asc" },
        },
      },
    });
    expect(prisma.product.findMany).not.toHaveBeenCalled();
    expect(paymentCreate.mock.invocationCallOrder[0]).toBeLessThan(
      (inventory.reserve as jest.Mock).mock.invocationCallOrder[0],
    );
    expect(
      (inventory.reserve as jest.Mock).mock.invocationCallOrder[0],
    ).toBeLessThan(deleteMany.mock.invocationCallOrder[0]);
    expect(deleteMany).toHaveBeenCalledWith({
      where: {
        id: "ci1",
        cartId: "c1",
        productId: "p1",
        quantity: 2,
        unitPriceSnapshot: 50000,
      },
    });
  });

  it("stores a hash of the guest token instead of the raw token", async () => {
    const guestDto = {
      ...dto,
      guestEmail: "guest@example.com",
      guestPhone: "3000000000",
    };
    cart.getForGuest.mockResolvedValueOnce({
      id: "c1",
      items: [
        {
          id: "ci1",
          productId: "p1",
          productName: "X",
          productSlug: "x",
          productImageUrl: null,
          quantity: 1,
          unitPriceSnapshot: 50000,
          lineTotal: 50000,
        },
      ],
      subtotal: 50000,
    } as any);
    shipping.findById.mockResolvedValueOnce({
      id: "z1",
      name: "Z",
      cities: [],
      priceCop: 10000,
      isPickup: false,
      createdAt: new Date(),
    } as any);
    const orderCreate = jest.fn().mockResolvedValueOnce({
      id: "o1",
      reference: "BMR-GUEST",
      status: "pending",
      customerId: null,
      guestEmail: guestDto.guestEmail,
      guestPhone: guestDto.guestPhone,
      subtotal: 50000,
      shippingCost: 10000,
      total: 60000,
      shippingAddress: dto.shippingAddress,
      shippingMethod: "Z",
      items: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    (prisma.$transaction as any).mockImplementationOnce(async (fn: any) =>
      fn({
        $queryRaw: jest.fn().mockResolvedValueOnce([{ acquired: 1 }]),
        cart: {
          findFirst: jest.fn().mockResolvedValueOnce({
            id: "c1",
            customerId: null,
            guestToken: "guest-token-1",
            items: [
              {
                id: "ci1",
                productId: "p1",
                quantity: 1,
                unitPriceSnapshot: 50000,
                product: { name: "X" },
              },
            ],
          }),
        },
        order: { create: orderCreate },
        payment: {
          create: jest.fn().mockResolvedValueOnce({
            provider: "wompi",
            status: "pending",
            providerTxId: null,
            amount: 60000,
            currency: "COP",
            updatedAt: new Date("2026-08-22T12:00:00.000Z"),
          }),
        },
        cartItem: { deleteMany: jest.fn().mockResolvedValueOnce({ count: 1 }) },
      }),
    );

    await svc.createFromCart(
      { userId: null, guestToken: "guest-token-1" },
      guestDto,
    );

    const createData = orderCreate.mock.calls[0][0].data;
    expect(createData.guestAccessTokenHash).toBe(
      hashGuestAccessToken("guest-token-1"),
    );
    expect(JSON.stringify(createData)).not.toContain("guest-token-1");
  });

  it("returns a structured 409 when a snapshotted cart item changed before checkout claimed it", async () => {
    cart.getForUser.mockResolvedValueOnce({ id: "c1", items: [] } as any);
    shipping.findById.mockResolvedValueOnce({
      id: "z1",
      name: "Z",
      cities: [],
      priceCop: 10000,
      isPickup: false,
      createdAt: new Date(),
    } as any);
    const tx = {
      $queryRaw: jest.fn().mockResolvedValueOnce([{ acquired: 1 }]),
      cart: {
        findFirst: jest.fn().mockResolvedValueOnce({
          id: "c1",
          customerId: "u1",
          guestToken: null,
          items: [
            {
              id: "ci1",
              productId: "p1",
              quantity: 1,
              unitPriceSnapshot: 50000,
              product: { name: "X" },
            },
          ],
        }),
      },
      order: {
        create: jest.fn().mockResolvedValueOnce({
          id: "o1",
          reference: "BMR-CHANGED",
          status: "pending",
          customerId: "u1",
          guestEmail: null,
          guestPhone: null,
          subtotal: 50000,
          shippingCost: 10000,
          total: 60000,
          shippingAddress: dto.shippingAddress,
          shippingMethod: "Z",
          items: [
            {
              id: "oi1",
              productId: "p1",
              nameSnapshot: "X",
              quantity: 1,
              unitPriceSnapshot: 50000,
            },
          ],
          createdAt: new Date(),
          updatedAt: new Date(),
        }),
      },
      payment: {
        create: jest.fn().mockResolvedValueOnce({
          provider: "wompi",
          status: "pending",
          providerTxId: null,
          amount: 60000,
          currency: "COP",
          updatedAt: new Date(),
        }),
      },
      cartItem: { deleteMany: jest.fn().mockResolvedValueOnce({ count: 0 }) },
    };
    (inventory.reserve as jest.Mock).mockResolvedValueOnce({
      id: "reservation-1",
      status: "active",
      expiresAt: new Date("2026-09-01T12:30:00.000Z"),
      items: [],
    });
    (prisma.$transaction as any).mockImplementationOnce(async (fn: any) =>
      fn(tx),
    );

    await expect(
      svc.createFromCart({ userId: "u1", guestToken: null }, dto),
    ).rejects.toMatchObject({
      status: 409,
      response: {
        code: "CART_CHANGED",
        message: "Cart changed during checkout",
        details: { itemId: "ci1" },
      },
    });
  });

  it("rejects when the cart becomes empty before its transaction acquires the lock", async () => {
    cart.getForUser.mockResolvedValueOnce({
      id: "c1",
      items: [
        {
          id: "stale-ci1",
          productId: "p1",
          productName: "X",
          quantity: 1,
          unitPriceSnapshot: 50000,
          lineTotal: 50000,
        },
      ],
      subtotal: 50000,
    } as any);
    shipping.findById.mockResolvedValueOnce({
      id: "z1",
      name: "Z",
      cities: [],
      priceCop: 10000,
      isPickup: false,
      createdAt: new Date(),
    } as any);
    const orderCreate = jest.fn();
    (prisma.$transaction as any).mockImplementationOnce(async (fn: any) =>
      fn({
        $queryRaw: jest.fn().mockResolvedValueOnce([{ acquired: 1 }]),
        cart: {
          findFirst: jest.fn().mockResolvedValueOnce({
            id: "c1",
            customerId: "u1",
            guestToken: null,
            items: [],
          }),
        },
        order: { create: orderCreate },
      }),
    );

    await expect(
      svc.createFromCart({ userId: "u1", guestToken: null }, dto),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(orderCreate).not.toHaveBeenCalled();
  });

  it("returns the reservation's 409 OUT_OF_STOCK and leaves cart cleanup to a successful transaction", async () => {
    cart.getForUser.mockResolvedValueOnce({
      id: "c1",
      items: [
        {
          id: "ci1",
          productId: "p1",
          productName: "X",
          productSlug: "x",
          productImageUrl: null,
          quantity: 1,
          unitPriceSnapshot: 50000,
          lineTotal: 50000,
        },
        {
          id: "ci2",
          productId: "p2",
          productName: "Y",
          productSlug: "y",
          productImageUrl: null,
          quantity: 2,
          unitPriceSnapshot: 40000,
          lineTotal: 80000,
        },
      ],
      subtotal: 130000,
    } as any);
    shipping.findById.mockResolvedValueOnce({
      id: "z1",
      name: "Z",
      cities: [],
      priceCop: 10000,
      isPickup: false,
      createdAt: new Date(),
    } as any);
    const tx = {
      $queryRaw: jest.fn().mockResolvedValueOnce([{ acquired: 1 }]),
      cart: {
        findFirst: jest.fn().mockResolvedValueOnce({
          id: "c1",
          customerId: "u1",
          guestToken: null,
          items: [
            {
              id: "ci1",
              productId: "p1",
              quantity: 1,
              unitPriceSnapshot: 50000,
              product: { name: "X" },
            },
            {
              id: "ci2",
              productId: "p2",
              quantity: 2,
              unitPriceSnapshot: 40000,
              product: { name: "Y" },
            },
          ],
        }),
      },
      order: {
        create: jest.fn().mockResolvedValueOnce({
          id: "o1",
          reference: "BMR-RACE",
          status: "pending",
          customerId: "u1",
          guestEmail: null,
          guestPhone: null,
          subtotal: 130000,
          shippingCost: 10000,
          total: 140000,
          shippingAddress: dto.shippingAddress,
          shippingMethod: "Z",
          items: [
            {
              id: "oi1",
              productId: "p1",
              nameSnapshot: "X",
              quantity: 1,
              unitPriceSnapshot: 50000,
            },
            {
              id: "oi2",
              productId: "p2",
              nameSnapshot: "Y",
              quantity: 2,
              unitPriceSnapshot: 40000,
            },
          ],
          createdAt: new Date(),
          updatedAt: new Date(),
        }),
      },
      payment: {
        create: jest.fn().mockResolvedValueOnce({
          provider: "wompi",
          status: "pending",
          providerTxId: null,
          amount: 140000,
          currency: "COP",
          updatedAt: new Date(),
        }),
      },
      cartItem: { deleteMany: jest.fn() },
    };
    (inventory.reserve as jest.Mock).mockRejectedValueOnce(
      outOfStockError([
        {
          productId: "p2",
          productName: "Y",
          required: 2,
          available: 1,
          missing: 1,
        },
      ]),
    );
    (prisma.$transaction as any).mockImplementationOnce(async (fn: any) =>
      fn(tx),
    );

    await expect(
      svc.createFromCart({ userId: "u1", guestToken: null }, dto),
    ).rejects.toMatchObject({
      status: 409,
      response: expect.objectContaining({ code: "OUT_OF_STOCK" }),
    });
    expect(inventory.reserve).toHaveBeenCalledWith(
      tx,
      "o1",
      [
        { orderItemId: "oi1", productId: "p1", quantity: 1 },
        { orderItemId: "oi2", productId: "p2", quantity: 2 },
      ],
      new Date("2026-09-01T12:30:00.000Z"),
    );
    expect(tx.cartItem.deleteMany).not.toHaveBeenCalled();
    expect(prisma.product.findMany).not.toHaveBeenCalled();
  });

  it("requires guest_email + guest_phone when no logged user", async () => {
    cart.getForGuest.mockResolvedValueOnce({
      id: "c1",
      items: [
        {
          id: "ci1",
          productId: "p1",
          productName: "X",
          productSlug: "x",
          productImageUrl: null,
          quantity: 1,
          unitPriceSnapshot: 50000,
          lineTotal: 50000,
        },
      ],
      subtotal: 50000,
    } as any);
    shipping.findById.mockResolvedValueOnce({
      id: "z1",
      name: "Z",
      cities: [],
      priceCop: 10000,
      isPickup: false,
      createdAt: new Date(),
    } as any);
    await expect(
      svc.createFromCart({ userId: null, guestToken: "g1" }, dto),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

const adminOrder = {
  id: "o1",
  reference: "BMR-1",
  status: "paid",
  customerId: "u1",
  guestEmail: null,
  guestPhone: null,
  guestAccessTokenHash: "must-not-leak",
  subtotal: 100000,
  shippingCost: 10000,
  total: 110000,
  shippingAddress: { fullName: "María Pérez", address: "Calle 1" },
  shippingMethod: "Entrega",
  items: [
    {
      id: "oi1",
      productId: "p1",
      nameSnapshot: "Crema",
      quantity: 1,
      unitPriceSnapshot: 100000,
    },
  ],
  customer: {
    id: "u1",
    fullName: "María Pérez",
    email: "maria@example.com",
    phone: "3000000000",
  },
  payment: {
    provider: "wompi",
    status: "approved",
    providerTxId: "tx-1",
    amount: 110000,
    currency: "COP",
    rawPayload: { secret: "must-not-leak" },
    updatedAt: new Date("2026-08-22T12:00:00.000Z"),
  },
  createdAt: new Date("2026-08-22T12:00:00.000Z"),
  updatedAt: new Date("2026-08-22T13:00:00.000Z"),
};

describe("ListOrdersQueryDto", () => {
  it.each(["expired", "payment_review"])(
    "accepts the %s lifecycle status",
    async (status) => {
      const dto = plainToInstance(ListOrdersQueryDto, { status });

      expect(await validate(dto)).toHaveLength(0);
    },
  );

  it.each([
    [{ page: "0" }],
    [{ pageSize: "101" }],
    [{ pageSize: "nope" }],
    [{ from: "2026-08-23", to: "2026-08-22" }],
  ])("rejects invalid pagination and date ranges: %j", async (input) => {
    const dto = plainToInstance(ListOrdersQueryDto, input);
    expect(await validate(dto)).not.toHaveLength(0);
  });

  it("normalizes surrounding whitespace and treats an empty search as absent", async () => {
    const trimmed = plainToInstance(ListOrdersQueryDto, {
      search: "  María  ",
    });
    const empty = plainToInstance(ListOrdersQueryDto, { search: "   " });

    expect(trimmed.search).toBe("María");
    expect(await validate(trimmed)).toHaveLength(0);
    expect(empty.search).toBeUndefined();
    expect(await validate(empty)).toHaveLength(0);
  });

  it("rejects a search longer than 100 characters", async () => {
    const dto = plainToInstance(ListOrdersQueryDto, {
      search: "a".repeat(101),
    });

    expect(await validate(dto)).not.toHaveLength(0);
  });
});

describe("OrdersService.listAdmin", () => {
  beforeEach(() => mockReset(prisma));

  it("uses defaults and returns compact paginated rows", async () => {
    (prisma.$transaction as any).mockResolvedValueOnce([[adminOrder], 1]);

    const out = await svc.listAdmin({} as any);

    expect(out).toEqual({
      items: [
        {
          id: "o1",
          reference: "BMR-1",
          status: "paid",
          customer: {
            id: "u1",
            fullName: "María Pérez",
            email: "maria@example.com",
            phone: "3000000000",
            kind: "registered",
          },
          payment: {
            provider: "wompi",
            status: "approved",
            providerTxId: "tx-1",
            amount: 110000,
            currency: "COP",
            updatedAt: "2026-08-22T12:00:00.000Z",
          },
          total: 110000,
          createdAt: "2026-08-22T12:00:00.000Z",
        },
      ],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    expect(out.items[0]).not.toHaveProperty("items");
    expect(out.items[0]).not.toHaveProperty("shippingAddress");
    expect(out.items[0].payment).not.toHaveProperty("rawPayload");
  });

  it("uses an ILIKE guest-name match and shares all filters between rows and count", async () => {
    (prisma.$transaction as any).mockResolvedValueOnce([[], 0]);
    (prisma.$queryRaw as any).mockResolvedValueOnce([{ id: "guest-1" }]);
    const query = {
      page: 2,
      pageSize: 10,
      status: "paid",
      search: "MARÍA",
      from: "2026-08-21",
      to: "2026-08-22",
    } as any;

    await svc.listAdmin(query);

    expect((prisma.$queryRaw as jest.Mock).mock.calls[0][0]).toMatchObject({
      strings: expect.arrayContaining([expect.stringContaining("ILIKE")]),
      values: ["%MARÍA%"],
    });

    const where = {
      status: "paid",
      createdAt: {
        gte: new Date("2026-08-21T05:00:00.000Z"),
        lte: new Date("2026-08-23T04:59:59.999Z"),
      },
      OR: [
        { reference: { contains: "MARÍA", mode: "insensitive" } },
        { guestEmail: { contains: "MARÍA", mode: "insensitive" } },
        { guestPhone: { contains: "MARÍA", mode: "insensitive" } },
        {
          customer: {
            is: {
              OR: [
                { fullName: { contains: "MARÍA", mode: "insensitive" } },
                { email: { contains: "MARÍA", mode: "insensitive" } },
                { phone: { contains: "MARÍA", mode: "insensitive" } },
              ],
            },
          },
        },
        { id: { in: ["guest-1"] } },
      ],
    };
    expect(prisma.order.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where,
        skip: 10,
        take: 10,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      }),
    );
    expect(prisma.order.count).toHaveBeenCalledWith({ where });
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Array));
  });

  it("returns a historical admin row with a null payment instead of failing", async () => {
    (prisma.$transaction as any).mockResolvedValueOnce([
      [{ ...adminOrder, payment: null }],
      1,
    ]);

    const out = await svc.listAdmin({} as any);

    expect(out.items[0].payment).toBeNull();
  });

  it("escapes ILIKE wildcards so guest-name searches retain literal contains semantics", async () => {
    (prisma.$transaction as any).mockResolvedValueOnce([[], 0]);
    (prisma.$queryRaw as any).mockResolvedValueOnce([]);

    await svc.listAdmin({ search: "50%_\\off" } as any);

    expect((prisma.$queryRaw as jest.Mock).mock.calls[0][0]).toMatchObject({
      strings: expect.arrayContaining([
        expect.stringContaining("ILIKE"),
        expect.stringContaining("ESCAPE '\\'"),
      ]),
      values: ["%50\\%\\_\\\\off%"],
    });
  });
});

describe("OrdersService.findAdminById", () => {
  beforeEach(() => {
    mockReset(prisma);
    mockReset(inventory);
  });

  it("returns registered customer, safe detail data, and its next fulfillment status", async () => {
    (prisma.order as any).findUnique.mockResolvedValueOnce({
      ...adminOrder,
    });
    const out = await svc.findAdminById("o1");

    expect(out.customer).toEqual({
      id: "u1",
      fullName: "María Pérez",
      email: "maria@example.com",
      phone: "3000000000",
      kind: "registered",
    });
    expect(out.payment).toEqual({
      provider: "wompi",
      status: "approved",
      providerTxId: "tx-1",
      amount: 110000,
      currency: "COP",
      updatedAt: "2026-08-22T12:00:00.000Z",
    });
    expect(out.items).toEqual(adminOrder.items);
    expect(out.shippingAddress).toEqual(adminOrder.shippingAddress);
    expect(out.allowedNextStatuses).toEqual(["preparing"]);
    expect(out).not.toHaveProperty("guestAccessTokenHash");
    expect(out.payment).not.toHaveProperty("rawPayload");
  });

  it("serializes contract summaries with ISO dates and never leaks internal payment data", async () => {
    (prisma.order as any).findUnique.mockResolvedValueOnce({
      ...adminOrder,
      cancellationSource: "provider",
      cancellationReasonCode: "payment_declined",
      cancellationNote: null,
      cancelledAt: new Date("2026-09-01T12:01:00.000Z"),
      cancelledByUserId: null,
      reservations: [
        {
          status: "active",
          expiresAt: new Date("2026-09-01T12:30:00.000Z"),
        },
      ],
      payment: {
        ...adminOrder.payment,
        status: "refunded",
        refund: {
          reference: "refund-1",
          note: "Customer request",
          recordedByUserId: "admin-1",
          recordedAt: new Date("2026-09-01T12:02:00.000Z"),
          rawPayload: { secret: "must-not-leak" },
        },
      },
    });

    const out = await svc.findAdminById("o1");

    expect(out.reservation).toEqual({
      status: "active",
      expiresAt: "2026-09-01T12:30:00.000Z",
    });
    expect(out.cancellation).toEqual({
      source: "provider",
      reasonCode: "payment_declined",
      note: null,
      cancelledAt: "2026-09-01T12:01:00.000Z",
      cancelledByUserId: null,
    });
    expect(out.shortages).toEqual([]);
    expect(out.refund).toEqual({
      reference: "refund-1",
      note: "Customer request",
      recordedByUserId: "admin-1",
      recordedAt: "2026-09-01T12:02:00.000Z",
    });
    expect(out).not.toHaveProperty("guestAccessTokenHash");
    expect(out.payment).not.toHaveProperty("rawPayload");
    expect(out.refund).not.toHaveProperty("rawPayload");
  });

  it("returns every current inventory shortage for a payment review order", async () => {
    (prisma.order as any).findUnique.mockResolvedValueOnce({
      ...adminOrder,
      status: "payment_review",
    });
    (inventory.getShortages as jest.Mock).mockResolvedValueOnce([
      { productId: "p1", productName: "Crema", required: 3, available: 1, missing: 2 },
      { productId: "p2", productName: "Serum", required: 2, available: 0, missing: 2 },
    ]);

    const out = await svc.findAdminById("o1");

    expect(out.shortages).toEqual([
      { productId: "p1", productName: "Crema", required: 3, available: 1, missing: 2 },
      { productId: "p2", productName: "Serum", required: 2, available: 0, missing: 2 },
    ]);
    expect(inventory.getShortages).toHaveBeenCalledWith(prisma, [
      { orderItemId: "oi1", productId: "p1", quantity: 1 },
    ]);
  });

  it.each(["released", "returned"])(
    "returns the latest %s reservation instead of filtering away its history",
    async (status) => {
      (prisma.order as any).findUnique.mockResolvedValueOnce({
        ...adminOrder,
        reservations: [
          {
            status,
            expiresAt: new Date("2026-09-01T12:30:00.000Z"),
          },
        ],
      });

      const out = await svc.findAdminById("o1");

      expect(out.reservation).toEqual({
        status,
        expiresAt: "2026-09-01T12:30:00.000Z",
      });
      expect(prisma.order.findUnique).toHaveBeenCalledWith({
        where: { id: "o1" },
        select: expect.objectContaining({
          reservations: {
            orderBy: { createdAt: "desc" },
            take: 1,
            select: { status: true, expiresAt: true },
          },
        }),
      });
    },
  );

  it("builds guest identity from the shipping name and returns 404 when absent", async () => {
    (prisma.order as any).findUnique.mockResolvedValueOnce({
      ...adminOrder,
      customerId: null,
      customer: null,
      guestEmail: "guest@example.com",
      guestPhone: "3110000000",
    });
    expect((await svc.findAdminById("o1")).customer).toEqual({
      id: null,
      fullName: "María Pérez",
      email: "guest@example.com",
      phone: "3110000000",
      kind: "guest",
    });

    (prisma.order as any).findUnique.mockResolvedValueOnce(null);
    await expect(svc.findAdminById("missing")).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it("returns null payment data for a historical order without a payment row", async () => {
    (prisma.order as any).findUnique.mockResolvedValueOnce({
      ...adminOrder,
      payment: null,
    });

    expect((await svc.findAdminById("o1")).payment).toBeNull();
  });
});

describe("OrdersService buyer access", () => {
  beforeEach(() => {
    mockReset(prisma);
    mockReset(cart);
    mockReset(shipping);
  });

  const buyerOrder = {
    id: "o1",
    customerId: "u1",
    guestAccessTokenHash: null,
    items: [],
    shippingAddress: {},
    status: "pending",
    reference: "BMR-1",
    subtotal: 0,
    shippingCost: 0,
    total: 0,
    shippingMethod: "X",
    guestEmail: null,
    guestPhone: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  it("returns only payment-intent data to the authenticated owner", async () => {
    (prisma.order as any).findUnique
      .mockResolvedValueOnce({ customerId: "u1", guestAccessTokenHash: null })
      .mockResolvedValueOnce({
        ...buyerOrder,
        total: 100000,
        payment: { status: "pending", rawPayload: { secret: "nope" } },
        reservations: [{ status: "active", expiresAt: new Date("2026-09-01T12:30:00.000Z") }],
      });

    await expect(svc.findPayableByReference("BMR-1", { userId: "u1" })).resolves.toEqual({
      id: "o1",
      reference: "BMR-1",
      status: "pending",
      total: 100000,
      payment: { status: "pending" },
      reservation: { status: "active", expiresAt: new Date("2026-09-01T12:30:00.000Z") },
    });
  });

  it("returns an order by reference to its authenticated owner", async () => {
    (prisma.order as any).findUnique
      .mockResolvedValueOnce({
        customerId: "u1",
        guestAccessTokenHash: null,
      })
      .mockResolvedValueOnce(buyerOrder);

    const out = await svc.findByReference("BMR-1", { userId: "u1" });

    expect(out.id).toBe("o1");
    expect(out).not.toHaveProperty("guestAccessTokenHash");
    expect(prisma.order.findUnique).toHaveBeenNthCalledWith(1, {
      where: { reference: "BMR-1" },
      select: { customerId: true, guestAccessTokenHash: true },
    });
    expect(prisma.order.findUnique).toHaveBeenNthCalledWith(2, {
      where: { reference: "BMR-1" },
      include: expect.objectContaining({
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
        reservations: expect.objectContaining({
          select: { status: true, expiresAt: true },
        }),
      }),
    });
  });

  it.each(["released", "returned"])(
    "returns the latest %s reservation to an authenticated buyer",
    async (status) => {
      (prisma.order as any).findUnique
        .mockResolvedValueOnce({
          customerId: "u1",
          guestAccessTokenHash: null,
        })
        .mockResolvedValueOnce({
          ...buyerOrder,
          reservations: [
            {
              status,
              expiresAt: new Date("2026-09-01T12:30:00.000Z"),
            },
          ],
        });

      const out = await svc.findByReference("BMR-1", { userId: "u1" });

      expect(out.reservation).toEqual({
        status,
        expiresAt: "2026-09-01T12:30:00.000Z",
      });
      expect(prisma.order.findUnique).toHaveBeenNthCalledWith(2, {
        where: { reference: "BMR-1" },
        include: expect.objectContaining({
          reservations: {
            orderBy: { createdAt: "desc" },
            take: 1,
            select: { status: true, expiresAt: true },
          },
        }),
      });
    },
  );

  it("hides an order by reference from another user", async () => {
    (prisma.order as any).findUnique.mockResolvedValueOnce({
      customerId: "u1",
      guestAccessTokenHash: null,
    });

    await expect(
      svc.findByReference("BMR-1", { userId: "u2" }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.order.findUnique).toHaveBeenCalledTimes(1);
    expect(prisma.order.findUnique).toHaveBeenCalledWith({
      where: { reference: "BMR-1" },
      select: { customerId: true, guestAccessTokenHash: true },
    });
  });

  it("answers SESSION_EXPIRED when a registered order is read with an expired session", async () => {
    (prisma.order as any).findUnique.mockResolvedValueOnce({
      customerId: "u1",
      guestAccessTokenHash: null,
    });

    const err = await svc
      .findByReference("BMR-1", { sessionExpired: true })
      .catch((e) => e);

    expect(err).toBeInstanceOf(UnauthorizedException);
    expect(err.getResponse()).toMatchObject({ code: "SESSION_EXPIRED" });
  });

  it("answers SESSION_EXPIRED for unknown and guest orders too, so existence is not revealed", async () => {
    (prisma.order as any).findUnique.mockResolvedValueOnce(null);
    await expect(
      svc.findByReference("BMR-X", { sessionExpired: true }),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    (prisma.order as any).findUnique.mockResolvedValueOnce({
      customerId: null,
      guestAccessTokenHash: hashGuestAccessToken("guest-token-1"),
    });
    await expect(
      svc.findByReference("BMR-1", { sessionExpired: true }),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    (prisma.order as any).findUnique.mockResolvedValueOnce(null);
    await expect(
      svc.findPayableByReference("BMR-X", { sessionExpired: true }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it("keeps 404 for unknown orders without an expired session", async () => {
    (prisma.order as any).findUnique.mockResolvedValueOnce(null);
    await expect(
      svc.findByReference("BMR-X", {}),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it("still lets a matching guest cookie read when the session is expired", async () => {
    (prisma.order as any).findUnique
      .mockResolvedValueOnce({
        customerId: null,
        guestAccessTokenHash: hashGuestAccessToken("guest-token-1"),
      })
      .mockResolvedValueOnce({ ...buyerOrder, customerId: null });
    const out = await svc.findByReference("BMR-1", {
      guestToken: "guest-token-1",
      sessionExpired: true,
    });
    expect(out.id).toBe("o1");
  });

  it("answers SESSION_EXPIRED on the payment intent ownership check", async () => {
    (prisma.order as any).findUnique.mockResolvedValueOnce({
      customerId: "u1",
      guestAccessTokenHash: null,
    });
    await expect(
      svc.findPayableByReference("BMR-1", { sessionExpired: true }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it("returns a guest order only when the cookie token matches", async () => {
    (prisma.order as any).findUnique.mockResolvedValueOnce({
      customerId: null,
      guestAccessTokenHash: hashGuestAccessToken("guest-token-1"),
    }).mockResolvedValueOnce({
      ...buyerOrder,
      customerId: null,
      guestEmail: "guest@example.com",
      guestAccessTokenHash: hashGuestAccessToken("guest-token-1"),
    });

    const out = await svc.findByReference("BMR-1", {
      guestToken: "guest-token-1",
    });

    expect(out.id).toBe("o1");
  });

  it.each([
    ["a different guest token", "guest-token-2", hashGuestAccessToken("guest-token-1")],
    ["no guest token", undefined, hashGuestAccessToken("guest-token-1")],
    ["a historical order without a hash", "guest-token-1", null],
  ])("hides a guest order for %s", async (_case, guestToken, storedHash) => {
    (prisma.order as any).findUnique.mockResolvedValueOnce({
      customerId: null,
      guestAccessTokenHash: storedHash,
    });

    await expect(
      svc.findByReference("BMR-1", { guestToken }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.order.findUnique).toHaveBeenCalledTimes(1);
  });

  it("returns an order by id only to the authenticated owner", async () => {
    (prisma.order as any).findUnique
      .mockResolvedValueOnce({
        customerId: "u1",
        guestAccessTokenHash: null,
      })
      .mockResolvedValueOnce(buyerOrder);
    const out = await svc.findMineById("o1", "u1");
    expect(out.id).toBe("o1");
    expect(prisma.order.findUnique).toHaveBeenNthCalledWith(1, {
      where: { id: "o1" },
      select: { customerId: true, guestAccessTokenHash: true },
    });
    expect(prisma.order.findUnique).toHaveBeenNthCalledWith(2, {
      where: { id: "o1" },
      include: expect.objectContaining({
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
        reservations: expect.objectContaining({
          select: { status: true, expiresAt: true },
        }),
      }),
    });
  });

  it("hides an order id from another authenticated user", async () => {
    (prisma.order as any).findUnique.mockResolvedValueOnce({
      customerId: "u1",
      guestAccessTokenHash: null,
    });
    await expect(svc.findMineById("o1", "u2")).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(prisma.order.findUnique).toHaveBeenCalledTimes(1);
    expect(prisma.order.findUnique).toHaveBeenCalledWith({
      where: { id: "o1" },
      select: { customerId: true, guestAccessTokenHash: true },
    });
  });
});

describe("OrdersService.updateStatus", () => {
  beforeEach(() => mockReset(prisma));

  const baseOrder = {
    id: "o1",
    items: [],
    shippingAddress: {},
    status: "pending",
    reference: "r",
    subtotal: 0,
    shippingCost: 0,
    total: 0,
    shippingMethod: "X",
    guestEmail: null,
    guestPhone: null,
    customerId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  it("moves paid to preparing with compare-and-set and returns freshly shaped admin detail", async () => {
    (prisma.order as any).findUnique
      .mockResolvedValueOnce({ ...baseOrder, status: "paid" })
      .mockResolvedValueOnce({ ...adminOrder, status: "preparing" });
    (prisma.order as any).updateMany.mockResolvedValueOnce({ count: 1 });

    const out = await svc.updateStatus("o1", "preparing");

    expect(prisma.order.updateMany).toHaveBeenCalledWith({
      where: { id: "o1", status: "paid" },
      data: { status: "preparing" },
    });
    expect(out.status).toBe("preparing");
    expect(out.allowedNextStatuses).toEqual(["shipped"]);
  });

  it.each([
    ["preparing", "shipped", ["delivered"]],
    ["shipped", "delivered", []],
  ])(
    "moves %s to %s through the admin fulfillment path",
    async (from, to, expectedNextStatuses) => {
      (prisma.order as any).findUnique
        .mockResolvedValueOnce({ ...baseOrder, status: from })
        .mockResolvedValueOnce({ ...adminOrder, status: to });
      (prisma.order as any).updateMany.mockResolvedValueOnce({ count: 1 });

      const out = await svc.updateStatus("o1", to as any);

      expect(out.status).toBe(to);
      expect(out.allowedNextStatuses).toEqual(expectedNextStatuses);
    },
  );

  it.each([
    ["pending", "paid"],
    ["paid", "cancelled"],
    ["preparing", "paid"],
    ["shipped", "preparing"],
    ["delivered", "shipped"],
  ])("rejects admin transition %s → %s", async (from, to) => {
    (prisma.order as any).findUnique.mockResolvedValueOnce({
      ...baseOrder,
      status: from,
    });

    await expect(svc.updateStatus("o1", to as any)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(prisma.order.updateMany).not.toHaveBeenCalled();
  });

  it("returns conflict when a concurrent update makes the compare-and-set stale", async () => {
    (prisma.order as any).findUnique.mockResolvedValueOnce({
      ...baseOrder,
      status: "paid",
    });
    (prisma.order as any).updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(svc.updateStatus("o1", "preparing")).rejects.toBeInstanceOf(
      ConflictException,
    );
  });
});

describe("OrdersService.cancelAdmin", () => {
  beforeEach(() => {
    mockReset(prisma);
    mockReset(inventory);
    mockReset(orderLock);
  });

  function transactionWith(status: string, paymentStatus: string) {
    const tx = {
      order: {
        findUnique: jest.fn().mockResolvedValue({
          id: "o1",
          status,
          payment: { status: paymentStatus },
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      payment: { update: jest.fn().mockResolvedValue({}) },
      orderEvent: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
    };
    (prisma.$transaction as any).mockImplementationOnce(async (work: any) => work(tx));
    (prisma.order as any).findUnique.mockResolvedValueOnce({
      ...adminOrder,
      status: "cancelled",
      cancellationSource: "admin",
      cancellationReasonCode: "customer_request",
      cancellationNote: null,
      cancelledAt: new Date("2026-09-01T12:00:00.000Z"),
      cancelledByUserId: "admin-1",
    });
    return tx;
  }

  it("locks and rereads a pending order before cancelling payment and releasing active stock", async () => {
    const tx = transactionWith("pending", "pending");

    await svc.cancelAdmin(
      "o1",
      { reasonCode: "customer_request" },
      "admin-1",
    );

    expect(orderLock.lock).toHaveBeenCalledWith(tx, "o1");
    expect(tx.order.findUnique).toHaveBeenCalledWith({
      where: { id: "o1" },
      select: {
        id: true,
        status: true,
        payment: { select: { status: true } },
      },
    });
    expect(inventory.releaseActive).toHaveBeenCalledWith(
      tx,
      "o1",
      "Administrative cancellation: customer_request",
      "admin-cancel:o1",
    );
    expect(inventory.returnConsumed).not.toHaveBeenCalled();
    expect(tx.payment.update).toHaveBeenCalledWith({
      where: { orderId: "o1" },
      data: { status: "cancelled" },
    });
  });

  it.each(["paid", "preparing"])(
    "returns consumed stock and requests a refund for a %s order",
    async (status) => {
      const tx = transactionWith(status, "approved");

      await svc.cancelAdmin(
        "o1",
        { reasonCode: "stock_issue", note: "  Damaged lot  " },
        "admin-1",
      );

      expect(inventory.returnConsumed).toHaveBeenCalledWith(
        tx,
        "o1",
        "Administrative cancellation: stock_issue",
        "admin-1",
        "admin-cancel:o1",
      );
      expect(inventory.releaseActive).not.toHaveBeenCalled();
      expect(tx.payment.update).toHaveBeenCalledWith({
        where: { orderId: "o1" },
        data: { status: "refund_pending" },
      });
      expect(tx.order.updateMany).toHaveBeenCalledWith({
        where: { id: "o1", status },
        data: {
          status: "cancelled",
          cancellationSource: "admin",
          cancellationReasonCode: "stock_issue",
          cancellationNote: "Damaged lot",
          cancelledByUserId: "admin-1",
          cancelledAt: expect.any(Date),
        },
      });
      expect(tx.orderEvent.createMany).toHaveBeenCalledWith({
        data: [
          {
            orderId: "o1",
            idempotencyKey: "admin-cancel:o1:event:order.cancelled",
            type: "order.cancelled",
            previousStatus: status,
            nextStatus: "cancelled",
            actorId: "admin-1",
            metadata: {
              source: "admin",
              reasonCode: "stock_issue",
              note: "Damaged lot",
            },
          },
        ],
        skipDuplicates: true,
      });
    },
  );

  it("marks payment_review for refund without moving inventory", async () => {
    const tx = transactionWith("payment_review", "approved");

    await svc.cancelAdmin(
      "o1",
      { reasonCode: "payment_issue" },
      "admin-1",
    );

    expect(inventory.releaseActive).not.toHaveBeenCalled();
    expect(inventory.returnConsumed).not.toHaveBeenCalled();
    expect(tx.payment.update).toHaveBeenCalledWith({
      where: { orderId: "o1" },
      data: { status: "refund_pending" },
    });
  });

  it.each(["shipped", "delivered", "expired", "cancelled"])(
    "rejects cancellation of %s without inventory or audit side effects",
    async (status) => {
      const tx = transactionWith(status, "pending");

      await expect(
        svc.cancelAdmin("o1", { reasonCode: "fraud_risk" }, "admin-1"),
      ).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({ code: "CANCELLATION_NOT_ALLOWED" }),
      });
      expect(inventory.releaseActive).not.toHaveBeenCalled();
      expect(inventory.returnConsumed).not.toHaveBeenCalled();
      expect(tx.order.updateMany).not.toHaveBeenCalled();
      expect(tx.orderEvent.createMany).not.toHaveBeenCalled();
    },
  );

  it("returns 404 after locking when the order does not exist", async () => {
    const tx = transactionWith("pending", "pending");
    tx.order.findUnique.mockResolvedValueOnce(null as any);

    await expect(
      svc.cancelAdmin("missing", { reasonCode: "duplicate_order" }, "admin-1"),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(orderLock.lock).toHaveBeenCalledWith(tx, "missing");
  });
});

describe("OrdersService.recordRefund", () => {
  beforeEach(() => {
    mockReset(prisma);
    mockReset(inventory);
    mockReset(orderLock);
    jest.useFakeTimers().setSystemTime(new Date("2026-09-03T12:00:00.000Z"));
  });

  afterEach(() => jest.useRealTimers());

  function transactionWith(status: string, payment: { id: string; status: string; refund?: { id: string } | null } | null) {
    const tx = {
      order: {
        findUnique: jest.fn().mockResolvedValue({ id: "o1", status, payment }),
      },
      payment: { update: jest.fn().mockResolvedValue({}) },
      paymentRefund: { create: jest.fn().mockResolvedValue({}) },
      orderEvent: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
    };
    (prisma.$transaction as any).mockImplementationOnce(async (work: any) => work(tx));
    (prisma.order as any).findUnique.mockResolvedValueOnce({
      ...adminOrder,
      status: "cancelled",
      payment: { ...adminOrder.payment, status: "refunded" },
    });
    return tx;
  }

  it("records one completed external refund under the order lock without touching inventory", async () => {
    const tx = transactionWith("cancelled", { id: "pay-1", status: "refund_pending", refund: null });

    await svc.recordRefund("o1", { refundReference: "BANK-42", note: "Refund completed" }, "admin-1");

    expect(orderLock.lock).toHaveBeenCalledWith(tx, "o1");
    expect(tx.paymentRefund.create).toHaveBeenCalledWith({
      data: {
        paymentId: "pay-1",
        reference: "BANK-42",
        note: "Refund completed",
        recordedByUserId: "admin-1",
        recordedAt: new Date("2026-09-03T12:00:00.000Z"),
      },
    });
    expect(tx.payment.update).toHaveBeenCalledWith({
      where: { id: "pay-1" },
      data: { status: "refunded" },
    });
    expect(tx.orderEvent.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({
        orderId: "o1", type: "payment.refunded", previousStatus: "cancelled", nextStatus: "cancelled", actorId: "admin-1",
        metadata: { source: "manual_external_refund" },
      })],
      skipDuplicates: true,
    });
    expect(inventory.releaseActive).not.toHaveBeenCalled();
    expect(inventory.returnConsumed).not.toHaveBeenCalled();
  });

  it.each([
    ["paid", "refund_pending"],
    ["cancelled", "approved"],
    ["cancelled", "refunded"],
  ])("rejects %s/%s unless the cancelled payment awaits a refund", async (status, paymentStatus) => {
    const tx = transactionWith(status, { id: "pay-1", status: paymentStatus, refund: null });

    await expect(svc.recordRefund("o1", { refundReference: "BANK-42" }, "admin-1"))
      .rejects.toMatchObject({ status: 409, response: expect.objectContaining({ code: "REFUND_NOT_PENDING" }) });
    expect(tx.paymentRefund.create).not.toHaveBeenCalled();
    expect(tx.payment.update).not.toHaveBeenCalled();
  });

  it("rejects a second sequential record without changing payment or creating another event", async () => {
    const tx = transactionWith("cancelled", { id: "pay-1", status: "refund_pending", refund: { id: "refund-1" } });

    await expect(svc.recordRefund("o1", { refundReference: "BANK-42" }, "admin-1"))
      .rejects.toMatchObject({ status: 409, response: expect.objectContaining({ code: "REFUND_ALREADY_RECORDED" }) });
    expect(tx.paymentRefund.create).not.toHaveBeenCalled();
    expect(tx.payment.update).not.toHaveBeenCalled();
    expect(tx.orderEvent.createMany).not.toHaveBeenCalled();
  });
});

describe("OrdersService.allocateInventory", () => {
  beforeEach(() => {
    mockReset(prisma);
    mockReset(inventory);
    mockReset(orderLock);
  });

  function transactionWith(status: string, paymentStatus: string) {
    const tx = {
      order: {
        findUnique: jest.fn().mockResolvedValue({
          id: "o1",
          status,
          payment: { status: paymentStatus },
          items: [
            { id: "oi1", productId: "p1", quantity: 3 },
            { id: "oi2", productId: "p2", quantity: 4 },
          ],
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      orderEvent: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
    };
    (prisma.$transaction as any).mockImplementationOnce(async (work: any) =>
      work(tx),
    );
    (prisma.order as any).findUnique.mockResolvedValueOnce({
      ...adminOrder,
      status: "paid",
      payment: { ...adminOrder.payment, status: "approved" },
    });
    return tx;
  }

  it("returns every shortage before acquiring any inventory for a paid payment_review order", async () => {
    const tx = transactionWith("payment_review", "approved");
    (prisma.$transaction as any).mockImplementationOnce(async (work: any) => work(tx));
    const shortages = [
      { productId: "p1", productName: "One", required: 3, available: 1, missing: 2 },
      { productId: "p2", productName: "Two", required: 4, available: 0, missing: 4 },
    ];
    (inventory.getShortages as jest.Mock)
      .mockResolvedValueOnce(shortages)
      .mockResolvedValueOnce(shortages);

    await expect(svc.allocateInventory("o1", "admin-1")).rejects.toMatchObject({
      status: 409,
      response: {
        code: "INVENTORY_SHORTAGE",
        details: {
          shortages: [
            { productId: "p1", productName: "One", required: 3, available: 1, missing: 2 },
            { productId: "p2", productName: "Two", required: 4, available: 0, missing: 4 },
          ],
        },
      },
    });
    expect(orderLock.lock).toHaveBeenCalledWith(tx, "o1");
    expect(inventory.tryAcquireConsumed).not.toHaveBeenCalled();
    expect(tx.order.updateMany).not.toHaveBeenCalled();
    expect(tx.orderEvent.createMany).not.toHaveBeenCalled();
  });

  it("rejects allocation outside payment_review without inventory side effects", async () => {
    const tx = transactionWith("paid", "approved");

    await expect(svc.allocateInventory("o1", "admin-1")).rejects.toMatchObject({
      status: 409,
      response: expect.objectContaining({ code: "INVALID_ORDER_TRANSITION" }),
    });
    expect(inventory.getShortages).not.toHaveBeenCalled();
    expect(inventory.tryAcquireConsumed).not.toHaveBeenCalled();
    expect(tx.order.updateMany).not.toHaveBeenCalled();
  });

  it("rejects a payment_review order whose payment is not approved", async () => {
    const tx = transactionWith("payment_review", "pending");

    await expect(svc.allocateInventory("o1", "admin-1")).rejects.toMatchObject({
      status: 409,
      response: expect.objectContaining({ code: "INVALID_ORDER_TRANSITION" }),
    });
    expect(inventory.getShortages).not.toHaveBeenCalled();
    expect(inventory.tryAcquireConsumed).not.toHaveBeenCalled();
    expect(tx.order.updateMany).not.toHaveBeenCalled();
  });

  it("acquires all items, records the administrative transition, and leaves payment approved", async () => {
    const tx = transactionWith("payment_review", "approved");
    (inventory.getShortages as jest.Mock).mockResolvedValueOnce([]);
    (inventory.tryAcquireConsumed as jest.Mock).mockResolvedValueOnce({
      id: "reservation-1",
      status: "consumed",
      expiresAt: null,
      items: [],
    });

    const out = await svc.allocateInventory("o1", "admin-1");

    expect(inventory.tryAcquireConsumed).toHaveBeenCalledWith(
      tx,
      "o1",
      [
        { orderItemId: "oi1", productId: "p1", quantity: 3 },
        { orderItemId: "oi2", productId: "p2", quantity: 4 },
      ],
      "admin-allocate-inventory:o1",
    );
    expect(tx.order.updateMany).toHaveBeenCalledWith({
      where: { id: "o1", status: "payment_review" },
      data: { status: "paid" },
    });
    expect(tx.orderEvent.createMany).toHaveBeenCalledWith({
      data: [
        {
          orderId: "o1",
          idempotencyKey: "admin-allocate-inventory:o1:event:order.paid",
          type: "order.paid",
          previousStatus: "payment_review",
          nextStatus: "paid",
          actorId: "admin-1",
          metadata: { source: "admin_inventory_allocation" },
        },
      ],
      skipDuplicates: true,
    });
    expect(out).toMatchObject({ status: "paid", payment: { status: "approved" } });
  });

  it("rechecks every shortage after a later acquisition CAS rolls back its earlier decrement", async () => {
    const tx = transactionWith("payment_review", "approved");
    const rereadTx = {
      order: {
        findUnique: jest.fn().mockResolvedValue({
          id: "o1",
          status: "payment_review",
          payment: { status: "approved" },
          items: [
            { id: "oi1", productId: "p1", quantity: 3 },
            { id: "oi2", productId: "p2", quantity: 4 },
          ],
        }),
      },
    };
    (prisma.$transaction as jest.Mock).mockReset();
    (prisma.$transaction as any)
      .mockImplementationOnce(async (work: any) => work(tx))
      .mockImplementationOnce(async (work: any) => work(rereadTx));
    (inventory.getShortages as jest.Mock)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { productId: "p1", productName: "One", required: 3, available: 1, missing: 2 },
        { productId: "p2", productName: "Two", required: 4, available: 0, missing: 4 },
      ]);
    (inventory.tryAcquireConsumed as jest.Mock).mockRejectedValueOnce(
      outOfStockError([
        { productId: "p2", productName: "Two", required: 4, available: 0, missing: 4 },
      ]),
    );

    await expect(svc.allocateInventory("o1", "admin-1")).rejects.toMatchObject({
      status: 409,
      response: {
        code: "INVENTORY_SHORTAGE",
        details: {
          shortages: [
            { productId: "p1", productName: "One", required: 3, available: 1, missing: 2 },
            { productId: "p2", productName: "Two", required: 4, available: 0, missing: 4 },
          ],
        },
      },
    });
    expect(orderLock.lock).toHaveBeenNthCalledWith(1, tx, "o1");
    expect(orderLock.lock).toHaveBeenNthCalledWith(2, rereadTx, "o1");
    expect(inventory.getShortages).toHaveBeenNthCalledWith(2, rereadTx, [
      { orderItemId: "oi1", productId: "p1", quantity: 3 },
      { orderItemId: "oi2", productId: "p2", quantity: 4 },
    ]);
  });

  it("keeps a cancellation that wins between rollback and shortage reread", async () => {
    const tx = transactionWith("payment_review", "approved");
    const rereadTx = {
      order: {
        findUnique: jest.fn().mockResolvedValue({
          id: "o1",
          status: "cancelled",
          payment: { status: "refund_pending" },
          items: [],
        }),
      },
    };
    (prisma.$transaction as jest.Mock).mockReset();
    (prisma.$transaction as any)
      .mockImplementationOnce(async (work: any) => work(tx))
      .mockImplementationOnce(async (work: any) => work(rereadTx));
    (inventory.getShortages as jest.Mock).mockResolvedValueOnce([]);
    (inventory.tryAcquireConsumed as jest.Mock).mockRejectedValueOnce(
      outOfStockError([
        { productId: "p2", productName: "Two", required: 4, available: 0, missing: 4 },
      ]),
    );

    await expect(svc.allocateInventory("o1", "admin-1")).rejects.toMatchObject({
      status: 409,
      response: expect.objectContaining({ code: "INVALID_ORDER_TRANSITION" }),
    });
    expect(inventory.getShortages).toHaveBeenCalledTimes(1);
    expect(orderLock.lock).toHaveBeenNthCalledWith(2, rereadTx, "o1");
  });
});
