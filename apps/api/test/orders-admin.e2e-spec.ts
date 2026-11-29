import { INestApplication, ValidationPipe } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { OrderStatus, PrismaClient } from "@prisma/client";
import bcrypt from "bcrypt";
import cookieParser from "cookie-parser";
import request from "supertest";
import { AppModule } from "../src/app.module";
import { OrderInventoryService } from "../src/modules/orders/order-inventory.service";
import { OrderLockService } from "../src/modules/orders/order-lock.service";
import { OrdersService } from "../src/modules/orders/orders.service";
import { computeEventSignature } from "../src/modules/payments/wompi.crypto";
import {
  WompiClient,
  WompiTransaction,
} from "../src/modules/payments/wompi.client";
import { startTestDb } from "./helpers/db";
import { PrismaService } from "../src/prisma/prisma.service";

describe("Order admin authorization and state ownership E2E", () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let stopDb: () => Promise<void>;
  let readerEmail: string;
  let writerEmail: string;
  let wildcardEmail: string;
  let unprivilegedEmail: string;
  const cancellerEmail = "canceller@example.test";
  const generalWriterEmail = "general-writer@example.test";
  const refundRecorderEmail = "refund-recorder@example.test";
  const financeEmail = "finance@example.test";
  const providerTransactions = new Map<string, WompiTransaction>();
  const password = "test-password-123";
  let orderSequence = 0;

  beforeAll(async () => {
    const db = await startTestDb();
    stopDb = db.stop;
    process.env.JWT_ACCESS_SECRET = "orders-admin-access";
    process.env.JWT_REFRESH_SECRET = "orders-admin-refresh";
    process.env.WOMPI_EVENT_SECRET = "orders-admin-event-secret";
    process.env.ORDER_RESERVATION_TTL_MINUTES = "30";
    process.env.R2_ENDPOINT = "http://127.0.0.1:9000";
    process.env.R2_ACCESS_KEY_ID = "test-access-key";
    process.env.R2_SECRET_ACCESS_KEY = "test-secret-key";
    process.env.R2_BUCKET = "test-bucket";
    process.env.R2_PUBLIC_BASE_URL = "http://127.0.0.1:9000/test-bucket";
    process.env.COOKIE_DOMAIN = "";

    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    jest
      .spyOn(mod.get(WompiClient), "getTransaction")
      .mockImplementation(async (id) => {
        const transaction = providerTransactions.get(id);
        if (!transaction) throw new Error(`Missing Wompi transaction ${id}`);
        return transaction;
      });
    app = mod.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();

    prisma = new PrismaClient();
    const roles = await Promise.all([
      createRole("orders-reader", ["orders:read"]),
      createRole("orders-writer", ["orders:write:status"]),
      createRole("orders-wildcard", ["*"]),
      createRole("orders-none", []),
      createRole("orders-canceller", ["orders:write:cancel"]),
      createRole("orders-general-writer", ["orders:write"]),
    ]);
    [readerEmail, writerEmail, wildcardEmail, unprivilegedEmail] = [
      "reader@example.test",
      "writer@example.test",
      "wildcard@example.test",
      "none@example.test",
    ];
    const passwordHash = await bcrypt.hash(password, 10);
    await prisma.user.createMany({
      data: [
        { email: readerEmail, fullName: "Reader", passwordHash, roleId: roles[0].id },
        { email: writerEmail, fullName: "Writer", passwordHash, roleId: roles[1].id },
        { email: wildcardEmail, fullName: "Wildcard", passwordHash, roleId: roles[2].id },
        { email: unprivilegedEmail, fullName: "Unprivileged", passwordHash, roleId: roles[3].id },
        { email: cancellerEmail, fullName: "Canceller", passwordHash, roleId: roles[4].id },
        { email: generalWriterEmail, fullName: "General Writer", passwordHash, roleId: roles[5].id },
      ],
    });
    const [refundRole, financeRole] = await Promise.all([
      createRole("orders-refund-recorder", ["orders:write:refund"]),
      createRole("finance-reader", ["finance:read"]),
    ]);
    await prisma.user.createMany({
      data: [
        { email: refundRecorderEmail, fullName: "Refund Recorder", passwordHash, roleId: refundRole.id },
        { email: financeEmail, fullName: "Finance", passwordHash, roleId: financeRole.id },
      ],
    });
  }, 180_000);

  afterAll(async () => {
    await prisma?.$disconnect();
    await app?.close();
    await stopDb?.();
  });

  it("requires a login and orders:read permission for the admin list", async () => {
    await request(app.getHttpServer()).get("/admin/orders").expect(401);

    const unprivileged = request.agent(app.getHttpServer());
    await login(unprivileged, unprivilegedEmail);
    await unprivileged.get("/admin/orders").expect(403);
  });

  it("allows list and detail access with orders:read or wildcard permission", async () => {
    const order = await createOrder("pending", { marker: "not-for-http" });
    const reader = request.agent(app.getHttpServer());
    await login(reader, readerEmail);
    const list = await reader.get("/admin/orders").expect(200);
    expect(JSON.stringify(list.body)).not.toContain("rawPayload");
    expect(JSON.stringify(list.body)).not.toContain("not-for-http");
    const readerDetail = await reader.get(`/admin/orders/${order.id}`).expect(200);
    expect(readerDetail.body.payment).not.toHaveProperty("rawPayload");
    expect(JSON.stringify(readerDetail.body)).not.toContain("rawPayload");
    expect(JSON.stringify(readerDetail.body)).not.toContain("not-for-http");

    const wildcard = request.agent(app.getHttpServer());
    await login(wildcard, wildcardEmail);
    await wildcard.get("/admin/orders").expect(200);
    await wildcard.get(`/admin/orders/${order.id}`).expect(200);
  });

  it("requires orders:write:status and only permits fulfillment transitions", async () => {
    const order = await createOrder("paid");
    const reader = request.agent(app.getHttpServer());
    await login(reader, readerEmail);
    await reader.patch(`/admin/orders/${order.id}/status`).send({ status: "preparing" }).expect(403);

    const writer = request.agent(app.getHttpServer());
    await login(writer, writerEmail);
    await writer.patch(`/admin/orders/${order.id}/status`).send({ status: "preparing" }).expect(200);
    await writer.patch(`/admin/orders/${order.id}/status`).send({ status: "shipped" }).expect(200);
    await writer.patch(`/admin/orders/${order.id}/status`).send({ status: "delivered" }).expect(200);
  });

  it("rejects manual payment approval and cancellation", async () => {
    const writer = request.agent(app.getHttpServer());
    await login(writer, writerEmail);
    const pending = await createOrder("pending");
    await writer.patch(`/admin/orders/${pending.id}/status`).send({ status: "paid" }).expect(409);
    await writer.patch(`/admin/orders/${pending.id}/status`).send({ status: "cancelled" }).expect(409);
  });

  it("requires orders:write:status to allocate inventory awaiting review", async () => {
    const { order } = await createPaymentReviewOrder([3, 4]);
    const path = `/admin/orders/${order.id}/allocate-inventory`;
    await request(app.getHttpServer()).post(path).expect(401);

    const reader = request.agent(app.getHttpServer());
    await login(reader, readerEmail);
    await reader.post(path).expect(403);
    expect(await prisma.order.findUniqueOrThrow({ where: { id: order.id } }))
      .toMatchObject({ status: "payment_review" });
  });

  it.each(["writer@example.test", generalWriterEmail, "wildcard@example.test"])(
    "allows allocation with orders:write:status, broad permission, or wildcard for %s",
    async (email) => {
      const { order, products } = await createPaymentReviewOrder([3, 4]);
      const agent = request.agent(app.getHttpServer());
      await login(agent, email);

      await agent.post(`/admin/orders/${order.id}/allocate-inventory`).expect(201);

      expect(await prisma.order.findUniqueOrThrow({ where: { id: order.id } }))
        .toMatchObject({ status: "paid" });
      expect(await prisma.payment.findUniqueOrThrow({ where: { orderId: order.id } }))
        .toMatchObject({ status: "approved" });
      expect(await Promise.all(products.map((product) => prisma.product.findUniqueOrThrow({ where: { id: product.id } }))))
        .toEqual([expect.objectContaining({ stockQuantity: 0 }), expect.objectContaining({ stockQuantity: 0 })]);
      const actor = await prisma.user.findUniqueOrThrow({ where: { email } });
      expect(await prisma.orderEvent.findFirstOrThrow({ where: { orderId: order.id, type: "order.paid" } }))
        .toMatchObject({ actorId: actor.id, previousStatus: "payment_review", nextStatus: "paid" });
    },
  );

  it("returns every shortage without a partial allocation, then consumes all stock exactly once after restock", async () => {
    const { order, products } = await createPaymentReviewOrder([1, 0]);
    const path = `/admin/orders/${order.id}/allocate-inventory`;
    const writer = request.agent(app.getHttpServer());
    await login(writer, writerEmail);

    const unavailable = await writer.post(path).expect(409);
    expect(unavailable.body).toMatchObject({
      code: "INVENTORY_SHORTAGE",
      message: "Insufficient stock for one or more products",
      details: {
        shortages: expect.arrayContaining([
          { productId: products[0].id, productName: products[0].name, required: 3, available: 1, missing: 2 },
          { productId: products[1].id, productName: products[1].name, required: 4, available: 0, missing: 4 },
        ]),
      },
    });
    expect(unavailable.body.details.shortages).toHaveLength(2);
    expect(await Promise.all(products.map((product) => prisma.product.findUniqueOrThrow({ where: { id: product.id } }))))
      .toEqual([expect.objectContaining({ stockQuantity: 1 }), expect.objectContaining({ stockQuantity: 0 })]);
    expect(await prisma.order.findUniqueOrThrow({ where: { id: order.id } }))
      .toMatchObject({ status: "payment_review" });
    expect(await prisma.payment.findUniqueOrThrow({ where: { orderId: order.id } }))
      .toMatchObject({ status: "approved" });
    expect(await prisma.inventoryReservation.count({ where: { orderId: order.id } })).toBe(0);
    expect(await prisma.inventoryMovement.count({ where: { orderId: order.id } })).toBe(0);
    expect(await prisma.orderEvent.count({ where: { orderId: order.id } })).toBe(0);

    // The normal product editor API, including products:write and audit actor,
    // must integrate with review allocation; a direct Prisma restock misses it.
    await writer.patch(`/admin/products/${products[0].id}`).send({ stockQuantity: 3, expectedStockQuantity: 1 }).expect(403);
    const editor = request.agent(app.getHttpServer());
    await login(editor, wildcardEmail);
    await editor.patch(`/admin/products/${products[0].id}`).send({ stockQuantity: 3, expectedStockQuantity: 1 }).expect(200);
    await editor.patch(`/admin/products/${products[1].id}`).send({ stockQuantity: 4, expectedStockQuantity: 0 }).expect(200);
    const actor = await prisma.user.findUniqueOrThrow({ where: { email: wildcardEmail } });
    expect(await prisma.inventoryMovement.findMany({ where: { productId: { in: products.map(p => p.id) }, type: "manual_adjustment" }, orderBy: { delta: "asc" } }))
      .toEqual([
        expect.objectContaining({ orderId: null, delta: 2, actorId: actor.id }),
        expect.objectContaining({ orderId: null, delta: 4, actorId: actor.id }),
      ]);
    const allocated = await writer.post(path).expect(201);
    expect(allocated.body).toMatchObject({ status: "paid", payment: { status: "approved" } });
    expect(await Promise.all(products.map((product) => prisma.product.findUniqueOrThrow({ where: { id: product.id } }))))
      .toEqual([expect.objectContaining({ stockQuantity: 0 }), expect.objectContaining({ stockQuantity: 0 })]);
    expect(await prisma.inventoryReservation.findMany({ where: { orderId: order.id } }))
      .toEqual([expect.objectContaining({ status: "consumed", expiresAt: null })]);
    const movements = await prisma.inventoryMovement.findMany({ where: { orderId: order.id } });
    const events = await prisma.orderEvent.findMany({ where: { orderId: order.id } });
    expect(movements).toHaveLength(2);
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "inventory.acquired" }),
      expect.objectContaining({ type: "order.paid" }),
    ]));

    const retry = await writer.post(path).expect(409);
    expect(retry.body.code).toBe("INVALID_ORDER_TRANSITION");
    expect(await prisma.inventoryMovement.findMany({ where: { orderId: order.id } })).toEqual(movements);
    expect(await prisma.orderEvent.findMany({ where: { orderId: order.id } })).toEqual(events);
    expect(await Promise.all(products.map((product) => prisma.product.findUniqueOrThrow({ where: { id: product.id } }))))
      .toEqual([expect.objectContaining({ stockQuantity: 0 }), expect.objectContaining({ stockQuantity: 0 })]);
  });

  it("rolls back the first decrement when the second acquisition CAS loses after preflight", async () => {
    const { order, products } = await createPaymentReviewOrder([1, 1], [1, 1]);
    const writer = request.agent(app.getHttpServer());
    await login(writer, writerEmail);
    const inventory = app.get(OrderInventoryService);
    const original = inventory.getShortages.bind(inventory);
    let reads = 0;
    const race = jest.spyOn(inventory, "getShortages").mockImplementation(async (tx, items) => {
      const shortages = await original(tx, items);
      if (++reads === 2) {
        expect(shortages).toEqual([]);
        await prisma.product.update({ where: { id: products[1].id }, data: { stockQuantity: { decrement: 1 } } });
      }
      return shortages;
    });
    try {
      const response = await writer.post(`/admin/orders/${order.id}/allocate-inventory`).expect(409);
      expect(response.body.code).toBe("INVENTORY_SHORTAGE");
    } finally {
      race.mockRestore();
    }
    expect(await prisma.product.findUniqueOrThrow({ where: { id: products[0].id } }))
      .toMatchObject({ stockQuantity: 1 });
    expect(await prisma.product.findUniqueOrThrow({ where: { id: products[1].id } }))
      .toMatchObject({ stockQuantity: 0 });
    expect(await prisma.order.findUniqueOrThrow({ where: { id: order.id } }))
      .toMatchObject({ status: "payment_review" });
    expect(await prisma.payment.findUniqueOrThrow({ where: { orderId: order.id } }))
      .toMatchObject({ status: "approved" });
    expect(await prisma.inventoryReservation.count({ where: { orderId: order.id } })).toBe(0);
    expect(await prisma.inventoryMovement.count({ where: { orderId: order.id } })).toBe(0);
    expect(await prisma.orderEvent.count({ where: { orderId: order.id } })).toBe(0);
  });

  it("rechecks both later CAS losses after PostgreSQL rolls back its own earlier decrement", async () => {
    const { order, products } = await createPaymentReviewOrder([1, 1, 1], [1, 1, 1]);
    const sorted = [...products].sort((left, right) => left.id.localeCompare(right.id));
    const writer = request.agent(app.getHttpServer());
    await login(writer, writerEmail);
    const inventory = app.get(OrderInventoryService);
    const original = inventory.getShortages.bind(inventory);
    let reads = 0;
    const race = jest.spyOn(inventory, "getShortages").mockImplementation(async (tx, items) => {
      const shortages = await original(tx, items);
      if (++reads === 2) {
        expect(shortages).toEqual([]);
        await prisma.product.update({ where: { id: sorted[1].id }, data: { stockQuantity: { decrement: 1 } } });
        await prisma.product.update({ where: { id: sorted[2].id }, data: { stockQuantity: { decrement: 1 } } });
      }
      return shortages;
    });
    try {
      const response = await writer.post(`/admin/orders/${order.id}/allocate-inventory`).expect(409);
      expect(response.body).toMatchObject({
        code: "INVENTORY_SHORTAGE",
        details: {
          shortages: expect.arrayContaining([
            { productId: sorted[1].id, productName: sorted[1].name, required: 1, available: 0, missing: 1 },
            { productId: sorted[2].id, productName: sorted[2].name, required: 1, available: 0, missing: 1 },
          ]),
        },
      });
      expect(response.body.details.shortages).toHaveLength(2);
    } finally {
      race.mockRestore();
    }
    expect(await prisma.product.findUniqueOrThrow({ where: { id: sorted[0].id } }))
      .toMatchObject({ stockQuantity: 1 });
    expect(await prisma.product.findUniqueOrThrow({ where: { id: sorted[1].id } }))
      .toMatchObject({ stockQuantity: 0 });
    expect(await prisma.product.findUniqueOrThrow({ where: { id: sorted[2].id } }))
      .toMatchObject({ stockQuantity: 0 });
    expect(await prisma.order.findUniqueOrThrow({ where: { id: order.id } }))
      .toMatchObject({ status: "payment_review" });
    expect(await prisma.payment.findUniqueOrThrow({ where: { orderId: order.id } }))
      .toMatchObject({ status: "approved" });
    expect(await prisma.inventoryReservation.count({ where: { orderId: order.id } })).toBe(0);
    expect(await prisma.inventoryMovement.count({ where: { orderId: order.id } })).toBe(0);
    expect(await prisma.orderEvent.count({ where: { orderId: order.id } })).toBe(0);
  });

  it("lets signed Wompi webhooks alone move pending orders to paid or cancelled", async () => {
    const paid = await createOrder("pending");
    await sendWompiEvent(paid.reference, "APPROVED");
    expect((await prisma.order.findUniqueOrThrow({ where: { id: paid.id } })).status).toBe("paid");

    const cancelled = await createOrder("pending");
    await sendWompiEvent(cancelled.reference, "DECLINED");
    expect((await prisma.order.findUniqueOrThrow({ where: { id: cancelled.id } })).status).toBe("cancelled");
  });

  it("requires authentication and cancellation permission, not read or status permission", async () => {
    const order = await createOrder("pending");
    const path = `/admin/orders/${order.id}/cancel`;
    const body = { reasonCode: "customer_request" };
    await request(app.getHttpServer()).post(path).send(body).expect(401);
    for (const email of [readerEmail, writerEmail, unprivilegedEmail]) {
      const agent = request.agent(app.getHttpServer());
      await login(agent, email);
      await agent.post(path).send(body).expect(403);
    }
    expect(await prisma.order.findUniqueOrThrow({ where: { id: order.id } }))
      .toMatchObject({ status: "pending" });
  });

  it.each([cancellerEmail, generalWriterEmail, "wildcard@example.test"])(
    "allows cancellation by %s and takes the audit actor from authentication",
    async (email) => {
      const agent = request.agent(app.getHttpServer());
      await login(agent, email);
      const actor = await prisma.user.findUniqueOrThrow({ where: { email } });
      const order = await createOrder("pending");
      const result = await agent.post(`/admin/orders/${order.id}/cancel`).send({
        reasonCode: "other", note: "  Requested by phone  ",
        actorId: "not-the-authenticated-actor", cancellationSource: "system",
      }).expect(201);

      expect(result.body).toMatchObject({ status: "cancelled", payment: { status: "cancelled" } });
      expect(await prisma.order.findUniqueOrThrow({ where: { id: order.id } }))
        .toMatchObject({
          status: "cancelled", cancellationSource: "admin", cancellationReasonCode: "other",
          cancellationNote: "Requested by phone", cancelledByUserId: actor.id, cancelledAt: expect.any(Date),
        });
      expect(await prisma.orderEvent.findFirstOrThrow({
        where: { orderId: order.id, type: "order.cancelled" },
      })).toMatchObject({
        actorId: actor.id, previousStatus: "pending", nextStatus: "cancelled",
        metadata: { source: "admin", reasonCode: "other", note: "Requested by phone" },
      });
    },
  );

  it("rejects missing/internal reasons and blank other notes at the HTTP boundary", async () => {
    const agent = request.agent(app.getHttpServer());
    await login(agent, cancellerEmail);
    const order = await createOrder("pending");
    for (const input of [{}, { reasonCode: "reservation_timeout" }, { reasonCode: "other" }, { reasonCode: "other", note: "  " }]) {
      await agent.post(`/admin/orders/${order.id}/cancel`).send(input).expect(400);
    }
    expect(await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ status: "pending" });
  });

  it.each([
    ["pending", "cancelled", "released"],
    ["paid", "refund_pending", "returned"],
    ["preparing", "refund_pending", "returned"],
    ["payment_review", "refund_pending", null],
  ] as const)("cancels %s with the exact payment/inventory result and no duplicate retry effects", async (status, paymentStatus, reservationStatus) => {
    const agent = request.agent(app.getHttpServer());
    await login(agent, cancellerEmail);
    const order = await createOrder(status);
    const path = `/admin/orders/${order.id}/cancel`;
    await agent.post(path).send({ reasonCode: "customer_request" }).expect(201);
    expect(await prisma.payment.findUniqueOrThrow({ where: { orderId: order.id } })).toMatchObject({ status: paymentStatus });
    expect(await prisma.product.findUniqueOrThrow({ where: { id: order.items[0].productId } })).toMatchObject({ stockQuantity: 3 });
    const reservations = await prisma.inventoryReservation.findMany({ where: { orderId: order.id } });
    if (reservationStatus) expect(reservations).toEqual([expect.objectContaining({ status: reservationStatus, expiresAt: null })]);
    else expect(reservations).toEqual([]);
    const movements = await prisma.inventoryMovement.findMany({ where: { orderId: order.id } });
    expect(movements.filter((movement) => movement.delta > 0)).toHaveLength(status === "payment_review" ? 0 : 1);
    const events = await prisma.orderEvent.findMany({ where: { orderId: order.id } });
    expect(events.filter((event) => event.type === "order.cancelled")).toHaveLength(1);
    const retry = await agent.post(path).send({ reasonCode: "customer_request" }).expect(409);
    expect(retry.body.code).toBe("CANCELLATION_NOT_ALLOWED");
    expect(await prisma.inventoryMovement.findMany({ where: { orderId: order.id } })).toEqual(movements);
    expect(await prisma.orderEvent.findMany({ where: { orderId: order.id } })).toEqual(events);
    expect(await prisma.product.findUniqueOrThrow({ where: { id: order.items[0].productId } })).toMatchObject({ stockQuantity: 3 });
  });

  it.each(["shipped", "delivered", "expired", "cancelled"] as const)(
    "returns CANCELLATION_NOT_ALLOWED for %s without changing persisted state",
    async (status) => {
      const agent = request.agent(app.getHttpServer());
      await login(agent, cancellerEmail);
      const order = await createOrder(status);
      const response = await agent.post(`/admin/orders/${order.id}/cancel`)
        .send({ reasonCode: "fraud_risk" }).expect(409);
      expect(response.body.code).toBe("CANCELLATION_NOT_ALLOWED");
      expect(await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ status, cancelledByUserId: null });
      expect(await prisma.orderEvent.count({ where: { orderId: order.id, type: "order.cancelled" } })).toBe(0);
    },
  );

  it.each(["admin", "webhook"] as const)(
    "%s acquires the PostgreSQL lock first, but overlapping approval and cancellation converge to cancelled/refund_pending",
    async (firstActor) => {
      const agent = request.agent(app.getHttpServer());
      await login(agent, cancellerEmail);
      const order = await createOrder("pending");
      const cancel = () => agent.post(`/admin/orders/${order.id}/cancel`)
        .send({ reasonCode: "customer_request" }).expect(201).then(() => undefined);
      const approve = () => sendWompiEvent(order.reference, "APPROVED");
      const barrier = pauseNextOrderLock();
      const first = firstActor === "admin" ? cancel() : approve();
      let second: Promise<void> | undefined;
      try {
        await barrier.reached(first);
        second = firstActor === "admin" ? approve() : cancel();
        await waitForOrderLockWaiter(order.id);
      } finally {
        barrier.resume();
        try { await Promise.all([first, second]); }
        finally { barrier.restore(); }
      }

      expect(await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ status: "cancelled", cancellationSource: "admin" });
      expect(await prisma.payment.findUniqueOrThrow({ where: { orderId: order.id } })).toMatchObject({ status: "refund_pending" });
      expect(await prisma.product.findUniqueOrThrow({ where: { id: order.items[0].productId } })).toMatchObject({ stockQuantity: 3 });
      expect(await prisma.inventoryReservation.findFirstOrThrow({ where: { orderId: order.id } }))
        .toMatchObject({ status: firstActor === "admin" ? "released" : "returned" });
      const movements = await prisma.inventoryMovement.findMany({ where: { orderId: order.id } });
      expect(movements.filter((movement) => movement.delta > 0)).toEqual([
        expect.objectContaining({ type: firstActor === "admin" ? "reservation_released" : "reservation_returned", delta: 2 }),
      ]);
      expect(movements.reduce((sum, movement) => sum + movement.delta, 0)).toBe(0);
      expect(new Set(movements.map((movement) => movement.idempotencyKey)).size).toBe(movements.length);
      expect(await prisma.orderEvent.count({ where: { orderId: order.id, type: "order.cancelled" } })).toBe(1);
      await sendWompiEvent(order.reference, "APPROVED");
      await agent.post(`/admin/orders/${order.id}/cancel`).send({ reasonCode: "customer_request" }).expect(409);
      expect(await prisma.inventoryMovement.findMany({ where: { orderId: order.id } })).toEqual(movements);
    },
  );

  it("requires the refund permission, normalizes its reference, and only records it once", async () => {
    const order = await createOrder("paid");
    const canceller = request.agent(app.getHttpServer());
    await login(canceller, cancellerEmail);
    await canceller.post(`/admin/orders/${order.id}/cancel`).send({ reasonCode: "customer_request" }).expect(201);
    const path = `/admin/orders/${order.id}/refund`;
    const body = { refundReference: "  BANK-REF-42  ", note: "  Bank portal confirmation  ", attachment: "not-accepted" };

    for (const email of [financeEmail, readerEmail, writerEmail, unprivilegedEmail]) {
      const agent = request.agent(app.getHttpServer());
      await login(agent, email);
      await agent.post(path).send(body).expect(403);
    }
    const recorder = request.agent(app.getHttpServer());
    await login(recorder, refundRecorderEmail);
    await recorder.post(path).send({ refundReference: "   " }).expect(400);
    const response = await recorder.post(path).send(body).expect(201);
    expect(response.body).toMatchObject({ status: "cancelled", payment: { status: "refunded" } });
    const actor = await prisma.user.findUniqueOrThrow({ where: { email: refundRecorderEmail } });
    expect(await prisma.paymentRefund.findUniqueOrThrow({ where: { paymentId: (await prisma.payment.findUniqueOrThrow({ where: { orderId: order.id } })).id } }))
      .toMatchObject({ reference: "BANK-REF-42", note: "Bank portal confirmation", recordedByUserId: actor.id, recordedAt: expect.any(Date) });
    expect(await recorder.post(path).send(body).expect(409)).toMatchObject({ body: { code: "REFUND_ALREADY_RECORDED" } });
    expect(await prisma.paymentRefund.count({ where: { payment: { orderId: order.id } } })).toBe(1);
    expect(await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ status: "cancelled" });
  });

  it.each([refundRecorderEmail, generalWriterEmail, "wildcard@example.test"])(
    "allows a completed refund record with specific, broad, or wildcard permission for %s",
    async (email) => {
      const order = await createOrder("paid");
      const canceller = request.agent(app.getHttpServer());
      await login(canceller, cancellerEmail);
      await canceller.post(`/admin/orders/${order.id}/cancel`).send({ reasonCode: "customer_request" }).expect(201);
      const agent = request.agent(app.getHttpServer());
      await login(agent, email);

      await agent.post(`/admin/orders/${order.id}/refund`).send({ refundReference: `REF-${email}` }).expect(201);
      expect(await prisma.payment.findUniqueOrThrow({ where: { orderId: order.id } })).toMatchObject({ status: "refunded" });
    },
  );

  it("serializes concurrent refund records so only one immutable row is committed", async () => {
    const order = await createOrder("paid");
    const canceller = request.agent(app.getHttpServer());
    await login(canceller, cancellerEmail);
    await canceller.post(`/admin/orders/${order.id}/cancel`).send({ reasonCode: "customer_request" }).expect(201);
    const recorder = request.agent(app.getHttpServer());
    await login(recorder, refundRecorderEmail);
    const path = `/admin/orders/${order.id}/refund`;
    const barrier = pauseNextOrderLock();
    const first = recorder.post(path).send({ refundReference: "CONCURRENT-1" }).then((response) => response);
    let second: Promise<{ status: number }> | undefined;
    let responses: Array<{ status: number }> = [];
    try {
      await barrier.reached(first);
      second = recorder.post(path).send({ refundReference: "CONCURRENT-2" }).then((response) => response);
      await waitForOrderLockWaiter(order.id);
    } finally {
      barrier.resume();
      try { responses = await Promise.all([first, second!]); }
      finally { barrier.restore(); }
    }
    expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
    expect(await prisma.paymentRefund.count({ where: { payment: { orderId: order.id } } })).toBe(1);
    expect(await prisma.payment.findUniqueOrThrow({ where: { orderId: order.id } })).toMatchObject({ status: "refunded" });
  });

  it("rejects stale fulfillment after cancellation commits first without undoing its return", async () => {
    const order = await createOrder("preparing");
    const actor = await prisma.user.findUniqueOrThrow({ where: { email: cancellerEmail } });
    const orders = app.get(OrdersService);
    const database = app.get(PrismaService);
    const original = database.order.findUnique.bind(database.order);
    const staleRead = jest.spyOn(database.order as any, "findUnique").mockImplementationOnce(async (args: any) => {
      const stale = await original(args);
      await orders.cancelAdmin(order.id, { reasonCode: "customer_request" }, actor.id);
      return stale;
    });
    try {
      await expect(orders.updateStatus(order.id, "shipped")).rejects.toMatchObject({ status: 409 });
    } finally { staleRead.mockRestore(); }
    expect(await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ status: "cancelled", cancellationSource: "admin" });
    expect(await prisma.payment.findUniqueOrThrow({ where: { orderId: order.id } })).toMatchObject({ status: "refund_pending" });
    expect(await prisma.product.findUniqueOrThrow({ where: { id: order.items[0].productId } })).toMatchObject({ stockQuantity: 3 });
    expect(await prisma.inventoryMovement.findMany({ where: { orderId: order.id, delta: { gt: 0 } } }))
      .toEqual([expect.objectContaining({ type: "reservation_returned", delta: 2 })]);
  });

  it("rolls back cancellation when fulfillment ships the order after the locked reread", async () => {
    const order = await createOrder("preparing");
    const actor = await prisma.user.findUniqueOrThrow({ where: { email: cancellerEmail } });
    const orders = app.get(OrdersService);
    const inventory = app.get(OrderInventoryService);
    const original = inventory.returnConsumed.bind(inventory);
    const race = jest.spyOn(inventory, "returnConsumed").mockImplementationOnce(async (...args) => {
      const result = await original(...args);
      // Fulfillment uses a different transaction and its existing optimistic CAS.
      await orders.updateStatus(order.id, "shipped");
      return result;
    });
    try {
      await expect(orders.cancelAdmin(order.id, { reasonCode: "stock_issue" }, actor.id))
        .rejects.toMatchObject({ status: 409, response: expect.objectContaining({ code: "CANCELLATION_NOT_ALLOWED" }) });
    } finally { race.mockRestore(); }
    expect(await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ status: "shipped", cancellationSource: null });
    expect(await prisma.payment.findUniqueOrThrow({ where: { orderId: order.id } })).toMatchObject({ status: "approved" });
    expect(await prisma.product.findUniqueOrThrow({ where: { id: order.items[0].productId } })).toMatchObject({ stockQuantity: 1 });
    expect(await prisma.inventoryReservation.findFirstOrThrow({ where: { orderId: order.id } })).toMatchObject({ status: "consumed" });
    expect(await prisma.inventoryMovement.count({ where: { orderId: order.id, type: "reservation_returned" } })).toBe(0);
    expect(await prisma.orderEvent.count({ where: { orderId: order.id, type: { in: ["order.cancelled", "inventory.returned"] } } })).toBe(0);
  });

  async function createRole(name: string, permissionKeys: string[]) {
    return prisma.role.create({
      data: {
        name,
        permissions: {
          create: permissionKeys.map((key) => ({
            permission: { connectOrCreate: { where: { key }, create: { key } } },
          })),
        },
      },
    });
  }

  async function createOrder(status: OrderStatus, rawPayload?: Record<string, string>) {
    orderSequence += 1;
    const reference = `ADMIN-E2E-${orderSequence}`;
    const product = await prisma.product.create({ data: {
      name: reference, slug: reference.toLowerCase(), description: "Admin cancellation fixture",
      priceCop: 5000, stockQuantity: 3, status: "published",
    } });
    return prisma.$transaction(async (tx) => {
      const order = await tx.order.create({
        data: {
          reference,
          status,
          subtotal: 10000,
          shippingCost: 0,
          total: 10000,
          shippingAddress: { fullName: "Guest Admin Test", city: "Medellín" },
          shippingMethod: "Pickup",
          guestEmail: "guest-admin@example.test",
          guestPhone: "3001234567",
          items: { create: { productId: product.id, nameSnapshot: product.name, quantity: 2, unitPriceSnapshot: 5000 } },
          payment: {
            create: {
              provider: "wompi",
              status: status === "pending" ? "pending" : status === "expired" || status === "cancelled" ? status : "approved",
              amount: 10000,
              currency: "COP",
              rawPayload,
            },
          },
        },
        include: { items: true },
      });
      const inventory = app.get(OrderInventoryService);
      if (status !== "payment_review") {
        await inventory.reserve(tx, order.id, order.items.map((item) => ({
          orderItemId: item.id, productId: item.productId, quantity: item.quantity,
        })), new Date(Date.now() + 30 * 60 * 1000));
        if (status === "expired" || status === "cancelled") {
          await inventory.releaseActive(tx, order.id, "Fixture ended", `fixture:${order.id}`);
        } else if (status !== "pending") {
          await inventory.consumeActive(tx, order.id, `fixture:${order.id}`);
        }
      }
      return order;
    });
  }

  async function createPaymentReviewOrder(
    stocks: number[],
    quantities: number[] = [3, 4],
  ) {
    orderSequence += 1;
    const reference = `ADMIN-ALLOCATE-${orderSequence}`;
    const products = await Promise.all(stocks.map((stockQuantity, index) => prisma.product.create({
      data: {
        name: `${reference}-${index + 1}`,
        slug: `${reference}-${index + 1}`.toLowerCase(),
        description: "Admin inventory allocation fixture",
        priceCop: 5000,
        stockQuantity,
        status: "published",
      },
    })));
    const order = await prisma.order.create({
      data: {
        reference,
        status: "payment_review",
        subtotal: quantities.reduce((sum, quantity) => sum + quantity, 0) * 5000,
        shippingCost: 0,
        total: quantities.reduce((sum, quantity) => sum + quantity, 0) * 5000,
        shippingAddress: { fullName: "Guest Allocation Test", city: "Medellín" },
        shippingMethod: "Pickup",
        guestEmail: "guest-allocation@example.test",
        guestPhone: "3001234567",
        items: {
          create: products.map((product, index) => ({
            productId: product.id,
            nameSnapshot: product.name,
            quantity: quantities[index]!,
            unitPriceSnapshot: 5000,
          })),
        },
        payment: { create: { provider: "wompi", status: "approved", amount: quantities.reduce((sum, quantity) => sum + quantity, 0) * 5000, currency: "COP" } },
      },
      include: { items: true },
    });
    return { order, products };
  }

  function pauseNextOrderLock() {
    let signal!: () => void;
    let resume!: () => void;
    const acquired = new Promise<void>((resolve) => { signal = resolve; });
    const resumed = new Promise<void>((resolve) => { resume = resolve; });
    const lock = app.get(OrderLockService);
    const original = lock.lock.bind(lock);
    const spy = jest.spyOn(lock, "lock").mockImplementationOnce(async (tx, orderId) => {
      await original(tx, orderId);
      signal();
      await resumed;
    });
    return {
      resume,
      restore: () => spy.mockRestore(),
      async reached(work: Promise<unknown>) {
        await Promise.race([acquired, work.then(() => { throw new Error("Request completed before acquiring the shared order lock"); })]);
      },
    };
  }

  async function waitForOrderLockWaiter(orderId: string) {
    const deadline = Date.now() + 3000;
    do {
      const [row] = await prisma.$queryRaw<Array<{ waiting: number }>>`
        SELECT count(*)::int AS waiting FROM pg_locks
        WHERE locktype = 'advisory' AND NOT granted
          AND classid = hashtext('order')::oid AND objid = hashtext(${orderId})::oid
          AND objsubid = 2
      `;
      if (row.waiting === 1) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    } while (Date.now() < deadline);
    throw new Error("Expected the overlapping request waiting on the shared PostgreSQL order lock");
  }

  async function sendWompiEvent(reference: string, status: "APPROVED" | "DECLINED") {
    const timestamp = Math.floor(Date.now() / 1000);
    const txId = `admin-e2e-${reference}-${status}`;
    const properties = [
      { path: "transaction.id", value: txId },
      { path: "transaction.status", value: status },
      { path: "transaction.amount_in_cents", value: "1000000" },
    ];
    const checksum = computeEventSignature({
      properties,
      timestamp,
      eventSecret: process.env.WOMPI_EVENT_SECRET!,
    });
    providerTransactions.set(txId, {
      id: txId,
      reference,
      status,
      amount_in_cents: 1000000,
      currency: "COP",
    });
    await request(app.getHttpServer())
      .post("/webhooks/wompi")
      .send({
        event: "transaction.updated",
        data: {
          transaction: {
            id: txId,
            reference,
            status,
            amount_in_cents: 1000000,
            currency: "COP",
          },
        },
        timestamp,
        signature: { checksum, properties: properties.map((property) => property.path) },
      })
      .expect(201);
  }

  async function login(agent: ReturnType<typeof request.agent>, email: string) {
    await agent.post("/auth/login").send({ email, password }).expect(201);
  }
});
