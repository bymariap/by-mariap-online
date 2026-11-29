import { Test } from "@nestjs/testing";
import { INestApplication, ValidationPipe } from "@nestjs/common";
import cookieParser from "cookie-parser";
import request from "supertest";
import { execSync } from "child_process";
import { AppModule } from "../src/app.module";
import { startTestDb } from "./helpers/db";
import { computeEventSignature } from "../src/modules/payments/wompi.crypto";
import {
  WompiClient,
  WompiTransaction,
} from "../src/modules/payments/wompi.client";
import { PrismaClient } from "@prisma/client";
import { OrderInventoryService } from "../src/modules/orders/order-inventory.service";
import { OrderLockService } from "../src/modules/orders/order-lock.service";

describe("Wompi webhook E2E", () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let stopDb: () => Promise<void>;
  const providerTransactions = new Map<string, WompiTransaction>();

  beforeAll(async () => {
    const db = await startTestDb();
    stopDb = db.stop;
    process.env.JWT_ACCESS_SECRET = "test-access";
    process.env.JWT_REFRESH_SECRET = "test-refresh";
    process.env.SEED_ADMIN_EMAIL = "admin@bymariap.com";
    process.env.SEED_ADMIN_PASSWORD = "admin-pass-123";
    process.env.SEED_DEMO_DATA = "true";
    process.env.WOMPI_PUBLIC_KEY = "pub_test";
    process.env.WOMPI_INTEGRITY_SECRET = "integ_test";
    process.env.WOMPI_EVENT_SECRET = "event_test";
    process.env.ORDER_RESERVATION_TTL_MINUTES = "30";
    process.env.R2_ENDPOINT = "http://127.0.0.1:9000";
    process.env.R2_ACCESS_KEY_ID = "test-access-key";
    process.env.R2_SECRET_ACCESS_KEY = "test-secret-key";
    process.env.R2_BUCKET = "test-bucket";
    process.env.R2_PUBLIC_BASE_URL = "http://127.0.0.1:9000/test-bucket";
    // Unset COOKIE_DOMAIN so supertest (which uses 127.0.0.1) receives the
    // guest-token cookie without a Domain restriction. The .env default
    // "localhost" causes a domain mismatch and the cookie is never sent back.
    process.env.COOKIE_DOMAIN = "";
    execSync("pnpm prisma:seed", {
      stdio: "inherit",
      env: process.env,
      cwd: __dirname + "/..",
    });

    const mod = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    jest
      .spyOn(mod.get(WompiClient), "getTransaction")
      .mockImplementation(async (id) => {
        const transaction = providerTransactions.get(id);
        if (!transaction) throw new Error(`Missing Wompi transaction ${id}`);
        return transaction;
      });
    app = mod.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    await app.init();
    prisma = new PrismaClient();
  }, 180_000);

  afterAll(async () => {
    await prisma?.$disconnect();
    await app?.close();
    await stopDb?.();
  });

  function wompiEvent(
    reference: string,
    status: "APPROVED" | "DECLINED" | "VOIDED" | "ERROR",
    txId: string,
    amountInCents: number,
  ) {
    const timestamp = Math.floor(Date.now() / 1000);
    const properties = [
      { path: "transaction.id", value: txId },
      { path: "transaction.status", value: status },
      { path: "transaction.amount_in_cents", value: String(amountInCents) },
    ];
    const checksum = computeEventSignature({
      properties,
      timestamp,
      eventSecret: "event_test",
    });
    providerTransactions.set(txId, {
      id: txId,
      reference,
      status,
      amount_in_cents: amountInCents,
      currency: "COP",
    });
    return {
      checksum,
      body: {
        event: "transaction.updated",
        data: {
          transaction: {
            id: txId,
            reference,
            status,
            amount_in_cents: amountInCents,
            currency: "COP",
          },
        },
        timestamp,
        signature: { checksum, properties: properties.map((p) => p.path) },
      },
    };
  }

  function postWompiEvent(event: ReturnType<typeof wompiEvent>) {
    return request(app.getHttpServer())
      .post("/webhooks/wompi")
      .send(event.body);
  }

  it("reserves at checkout and consumes APPROVED inventory without a second decrement", async () => {
    const server = app.getHttpServer();

    const product = await prisma.product.findFirstOrThrow({
      where: { status: "published" },
    });
    await prisma.product.update({ where: { id: product.id }, data: { stockQuantity: 2 } });
    const startStock = 2;
    const zone = await prisma.shippingZone.findFirstOrThrow({
      where: { isPickup: false },
    });

    // 1. Guest adds to cart (cookie persists across supertest calls via agent)
    const agent = request.agent(server);
    await agent
      .post("/store/cart/items")
      .send({ productId: product.id, quantity: 2 })
      .expect(201);

    // 2. Create order
    const orderRes = await agent
      .post("/store/orders")
      .send({
        shippingZoneId: zone.id,
        shippingAddress: {
          fullName: "Test",
          phone: "3001112222",
          address: "Calle 1",
          city: "Medellín",
        },
        guestEmail: "test@guest.com",
        guestPhone: "3001112222",
      })
      .expect(201);
    const reference: string = orderRes.body.reference;
    expect(
      await prisma.product.findUniqueOrThrow({ where: { id: product.id } }),
    ).toMatchObject({ stockQuantity: startStock - 2 });
    expect(
      await prisma.inventoryReservation.findFirstOrThrow({
        where: { order: { reference } },
      }),
    ).toMatchObject({ status: "active" });

    // 3. Get intent (sanity)
    await agent.post(`/store/payments/intent/${reference}`).expect(201);

    // 4. Send signed webhook
    const txId = "tx_test_1";
    const amountInCents = (product.priceCop * 2 + zone.priceCop) * 100;
    const approved = wompiEvent(reference, "APPROVED", txId, amountInCents);
    // reference is not included in Wompi's event signature. A tampered body
    // must not choose the order; the API resolves it from the signed tx id.
    approved.body.data.transaction.reference = "BMR-TAMPERED-SAME-AMOUNT";

    // Hold the real event lock until PostgreSQL observes BOTH deliveries waiting.
    // This proves overlap; a sequential replay cannot satisfy the barrier.
    const releaseEventLock = await holdEventLock(approved.checksum);
    const deliveries = Promise.all([
      postWompiEvent(approved).expect(201),
      postWompiEvent(approved).expect(201),
    ]).then(() => null, (error: unknown) => error);
    try {
      await waitForQueuedDeliveries(approved.checksum, 2);
    } finally {
      await releaseEventLock();
      await deliveries;
    }
    expect(await deliveries).toBeNull();

    // 5. Verify state
    const order = await prisma.order.findUniqueOrThrow({
      where: { reference },
    });
    expect(order.status).toBe("paid");

    const updated = await prisma.product.findUniqueOrThrow({
      where: { id: product.id },
    });
    expect(updated.stockQuantity).toBe(startStock - 2);
    expect(
      await prisma.inventoryReservation.findFirstOrThrow({
        where: { order: { reference } },
      }),
    ).toMatchObject({ status: "consumed", expiresAt: null });

    // 6. Idempotency — send same webhook again, stock unchanged
    await postWompiEvent(approved).expect(201);
    const afterReplay = await prisma.product.findUniqueOrThrow({
      where: { id: product.id },
    });
    expect(afterReplay.stockQuantity).toBe(startStock - 2);
    expect(await prisma.inventoryMovement.count({ where: { orderId: order.id, type: "reservation_consumed" } })).toBe(1);
    expect(await prisma.inventoryReservation.count({ where: { orderId: order.id } })).toBe(1);
    expect(await prisma.inventoryReservation.count({ where: { orderId: order.id, status: "consumed" } })).toBe(1);
    expect(await prisma.orderEvent.count({ where: { orderId: order.id, type: "inventory.consumed" } })).toBe(1);
    expect(await prisma.payment.findUniqueOrThrow({ where: { orderId: order.id } })).toMatchObject({ status: "approved" });
    expect(await prisma.webhookLog.findUniqueOrThrow({
      where: { provider_eventKey: { provider: "wompi", eventKey: approved.checksum } },
    })).toMatchObject({ processedAt: expect.any(Date) });
  });

  it("releases a checkout reservation exactly once when Wompi declines", async () => {
    const product = await prisma.product.findFirstOrThrow({
      where: { status: "published" },
    });
    await prisma.product.update({ where: { id: product.id }, data: { stockQuantity: 2 } });
    const startStock = 2;
    const zone = await prisma.shippingZone.findFirstOrThrow({
      where: { isPickup: false },
    });
    const agent = request.agent(app.getHttpServer());
    await agent
      .post("/store/cart/items")
      .send({ productId: product.id, quantity: 1 })
      .expect(201);
    const checkout = await agent
      .post("/store/orders")
      .send({
        shippingZoneId: zone.id,
        shippingAddress: {
          fullName: "Decline Test",
          phone: "3001112222",
          address: "Calle 2",
          city: "Medellín",
        },
        guestEmail: "decline@guest.com",
        guestPhone: "3001112222",
      })
      .expect(201);
    const reference = checkout.body.reference as string;
    const orderId = checkout.body.id as string;
    const amountInCents = checkout.body.total * 100;
    expect(
      await prisma.product.findUniqueOrThrow({ where: { id: product.id } }),
    ).toMatchObject({ stockQuantity: startStock - 1 });

    const declined = wompiEvent(
      reference,
      "DECLINED",
      `${orderId}-declined`,
      amountInCents,
    );
    await postWompiEvent(declined).expect(201);

    expect(
      await prisma.order.findUniqueOrThrow({ where: { id: orderId } }),
    ).toMatchObject({ status: "cancelled", cancellationSource: "provider", cancellationReasonCode: "payment_declined", cancellationNote: null });
    expect(
      await prisma.payment.findUniqueOrThrow({ where: { orderId } }),
    ).toMatchObject({ status: "declined" });
    expect(
      await prisma.inventoryReservation.findFirstOrThrow({
        where: { orderId },
      }),
    ).toMatchObject({ status: "released", expiresAt: null });
    expect(
      await prisma.product.findUniqueOrThrow({ where: { id: product.id } }),
    ).toMatchObject({ stockQuantity: startStock });

    await postWompiEvent(declined).expect(201);
    expect(
      await prisma.product.findUniqueOrThrow({ where: { id: product.id } }),
    ).toMatchObject({ stockQuantity: startStock });
    expect(
      await prisma.inventoryMovement.count({
        where: { orderId, type: "reservation_released" },
      }),
    ).toBe(1);
  });

  async function holdEventLock(checksum: string): Promise<() => Promise<void>> {
    let signalLocked!: () => void;
    let release!: () => void;
    const locked = new Promise<void>((resolve) => { signalLocked = resolve; });
    const released = new Promise<void>((resolve) => { release = resolve; });
    const transaction = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        WITH event_lock AS (
          SELECT pg_advisory_xact_lock(hashtext('wompi'), hashtext(${checksum}))
        )
        SELECT 1::int AS "acquired" FROM event_lock
      `;
      signalLocked();
      await released;
    }, { timeout: 10_000 });
    await Promise.race([locked, transaction]);
    return async () => {
      release();
      await transaction;
    };
  }

  async function waitForQueuedDeliveries(checksum: string, expected: number) {
    const deadline = Date.now() + 3_000;
    let waiting = 0;
    do {
      const [row] = await prisma.$queryRaw<Array<{ waiting: number }>>`
        SELECT count(*)::int AS waiting
        FROM pg_locks
        WHERE locktype = 'advisory' AND NOT granted
          AND classid = hashtext('wompi')::oid
          AND objid = hashtext(${checksum})::oid
          AND objsubid = 2
      `;
      waiting = row.waiting;
      if (waiting === expected) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    } while (Date.now() < deadline);
    throw new Error(`Expected ${expected} concurrent Wompi deliveries waiting on the event lock; observed ${waiting}`);
  }

  async function checkoutFixture(itemCount = 1) {
    const products = await Promise.all(Array.from({ length: itemCount }, (_, index) => {
      const slug = `webhook-${Date.now()}-${index}-${Math.random().toString(36).slice(2)}`;
      return prisma.product.create({ data: {
        name: slug, slug, description: "Webhook fixture",
        priceCop: 10000, stockQuantity: 1, status: "published",
      } });
    }));
    const zone = await prisma.shippingZone.findFirstOrThrow();
    const agent = request.agent(app.getHttpServer());
    for (const product of products) {
      await agent.post("/store/cart/items").send({ productId: product.id, quantity: 1 }).expect(201);
    }
    const response = await agent.post("/store/orders").send({
      shippingZoneId: zone.id, shippingAddress: { fullName: "Late payment", phone: "3001112222", address: "Calle 1", city: "Medellín" },
      guestEmail: "late@guest.com", guestPhone: "3001112222",
    }).expect(201);
    return { products, order: await prisma.order.findUniqueOrThrow({ where: { id: response.body.id } }) };
  }

  async function endReservation(orderId: string, source: "system" | "admin") {
    await prisma.$transaction(async (tx) => {
      await app.get(OrderLockService).lock(tx, orderId);
      await app.get(OrderInventoryService).releaseActive(tx, orderId, `Test ${source}`, `test:${orderId}:${source}`);
      await tx.order.update({ where: { id: orderId }, data: {
        status: source === "system" ? "expired" : "cancelled",
        cancellationSource: source, cancellationReasonCode: `test_${source}`, cancellationNote: null, cancelledAt: new Date(),
      } });
      await tx.payment.update({ where: { orderId }, data: { status: source === "system" ? "expired" : "cancelled" } });
    });
  }

  it.each(["DECLINED", "VOIDED", "ERROR"] as const)("records causal release and cancellation once for %s", async (status) => {
    const { products: [product], order } = await checkoutFixture();
    const event = wompiEvent(order.reference, status, `${order.id}-${status}`, order.total * 100);
    await Promise.all([postWompiEvent(event).expect(201), postWompiEvent(event).expect(201)]);
    expect(await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({
      status: "cancelled", cancellationSource: "provider", cancellationReasonCode: `payment_${status.toLowerCase()}`, cancellationNote: null, cancelledAt: expect.any(Date),
    });
    expect(await prisma.payment.findUniqueOrThrow({ where: { orderId: order.id } })).toMatchObject({ status: status.toLowerCase() });
    expect(await prisma.product.findUniqueOrThrow({ where: { id: product.id } })).toMatchObject({ stockQuantity: 1 });
    const movements = await prisma.inventoryMovement.findMany({ where: { orderId: order.id, type: "reservation_released" } });
    expect(movements).toHaveLength(1);
    expect(movements[0]).toMatchObject({ delta: 1, idempotencyKey: expect.stringContaining(`webhook:wompi:${event.checksum}:`) });
    const events = await prisma.orderEvent.findMany({ where: { orderId: order.id, type: "inventory.released" } });
    expect(events).toHaveLength(1);
    expect(events[0].idempotencyKey).toBe(`webhook:wompi:${event.checksum}:event:inventory.released`);
  });

  it.each([
    ["expired", true], ["expired", false], ["provider", true], ["provider", false],
  ] as const)("reconciles late APPROVED after %s with stock available=%s", async (source, available) => {
    const { products: [product], order } = await checkoutFixture();
    if (source === "expired") await endReservation(order.id, "system");
    else await postWompiEvent(wompiEvent(order.reference, "DECLINED", `${order.id}-decline`, order.total * 100)).expect(201);
    if (!available) await prisma.product.update({ where: { id: product.id }, data: { stockQuantity: 0 } });
    const approved = wompiEvent(order.reference, "APPROVED", `${order.id}-approved`, order.total * 100);
    await Promise.all([postWompiEvent(approved).expect(201), postWompiEvent(approved).expect(201)]);
    expect(await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ status: available ? "paid" : "payment_review" });
    expect(await prisma.payment.findUniqueOrThrow({ where: { orderId: order.id } })).toMatchObject({ status: "approved" });
    expect(await prisma.product.findUniqueOrThrow({ where: { id: product.id } })).toMatchObject({ stockQuantity: 0 });
    expect(await prisma.inventoryReservation.count({ where: { orderId: order.id, status: "consumed" } })).toBe(available ? 1 : 0);
    expect(await prisma.inventoryMovement.count({ where: { orderId: order.id, type: "reservation_created" } })).toBe(available ? 2 : 1);
    if (!available) await prisma.product.update({ where: { id: product.id }, data: { stockQuantity: 3 } });
    await postWompiEvent(wompiEvent(order.reference, "APPROVED", `${order.id}-another-approval`, order.total * 100)).expect(201);
    await postWompiEvent(wompiEvent(order.reference, "ERROR", `${order.id}-later-error`, order.total * 100)).expect(201);
    expect(await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ status: available ? "paid" : "payment_review" });
    expect(await prisma.product.findUniqueOrThrow({ where: { id: product.id } })).toMatchObject({ stockQuantity: available ? 0 : 3 });
    expect(await prisma.payment.findUniqueOrThrow({ where: { orderId: order.id } })).toMatchObject({ status: "approved" });
  });

  it("leaves admin-cancelled inventory exact and protects refund_pending/refunded from later webhooks", async () => {
    const { products: [product], order } = await checkoutFixture();
    await endReservation(order.id, "admin");
    const before = await prisma.inventoryReservation.findMany({ where: { orderId: order.id } });
    await postWompiEvent(wompiEvent(order.reference, "APPROVED", `${order.id}-approved`, order.total * 100)).expect(201);
    expect(await prisma.payment.findUniqueOrThrow({ where: { orderId: order.id } })).toMatchObject({ status: "refund_pending" });
    for (const paymentStatus of ["refund_pending", "refunded"] as const) {
      await prisma.payment.update({ where: { orderId: order.id }, data: { status: paymentStatus } });
      await postWompiEvent(wompiEvent(order.reference, "DECLINED", `${order.id}-${paymentStatus}-decline`, order.total * 100)).expect(201);
      await postWompiEvent(wompiEvent(order.reference, "APPROVED", `${order.id}-${paymentStatus}-approval`, order.total * 100)).expect(201);
      expect(await prisma.payment.findUniqueOrThrow({ where: { orderId: order.id } })).toMatchObject({ status: paymentStatus });
    }
    expect(await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ status: "cancelled", cancellationSource: "admin", cancellationReasonCode: "test_admin" });
    expect(await prisma.inventoryReservation.findMany({ where: { orderId: order.id } })).toEqual(before);
    expect(await prisma.product.findUniqueOrThrow({ where: { id: product.id } })).toMatchObject({ stockQuantity: 1 });
    expect(await prisma.inventoryMovement.count({ where: { orderId: order.id } })).toBe(2);
  });

  it("rolls back the first product decrement when the second product loses its CAS after preflight", async () => {
    const { products, order } = await checkoutFixture(2);
    await endReservation(order.id, "system");
    const [first, second] = products.sort((a, b) => a.id.localeCompare(b.id));
    const inventoryService = app.get(OrderInventoryService);
    const getShortages = inventoryService.getShortages.bind(inventoryService);
    let reads = 0;
    let firstStockDuringFailure: number | undefined;
    const race = jest.spyOn(inventoryService, "getShortages").mockImplementation(async (tx, items) => {
      const shortages = await getShortages(tx, items);
      if (++reads === 1) {
        expect(shortages).toEqual([]);
        // Commit a competing sale after the real preflight read, before the CAS loop.
        await prisma.product.update({ where: { id: second.id }, data: { stockQuantity: { decrement: 1 } } });
      } else {
        firstStockDuringFailure = (await tx.product.findUniqueOrThrow({ where: { id: first.id } })).stockQuantity;
      }
      return shortages;
    });
    const approved = wompiEvent(order.reference, "APPROVED", `${order.id}-racing`, order.total * 100);
    try { await postWompiEvent(approved).expect(201); } finally { race.mockRestore(); }
    expect(firstStockDuringFailure).toBe(0);
    expect(await prisma.product.findUniqueOrThrow({ where: { id: first.id } })).toMatchObject({ stockQuantity: 1 });
    expect(await prisma.product.findUniqueOrThrow({ where: { id: second.id } })).toMatchObject({ stockQuantity: 0 });
    expect(await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ status: "payment_review" });
    expect(await prisma.payment.findUniqueOrThrow({ where: { orderId: order.id } })).toMatchObject({ status: "approved" });
    expect(await prisma.inventoryReservation.count({ where: { orderId: order.id } })).toBe(1);
    expect(await prisma.inventoryMovement.count({ where: { orderId: order.id } })).toBe(4);
    expect(await prisma.orderEvent.count({ where: { orderId: order.id, type: "inventory.acquired" } })).toBe(0);
    expect(await prisma.webhookLog.findUniqueOrThrow({ where: { provider_eventKey: { provider: "wompi", eventKey: approved.checksum } } })).toMatchObject({ processedAt: expect.any(Date) });
  });

  it("rolls back inventory and the event log on unexpected errors so the same webhook can retry", async () => {
    const { products: [product], order } = await checkoutFixture();
    const inventoryService = app.get(OrderInventoryService);
    const consume = inventoryService.consumeActive.bind(inventoryService);
    const failure = jest.spyOn(inventoryService, "consumeActive").mockImplementationOnce(async (...args) => {
      await consume(...args);
      throw new Error("Injected error after inventory transition");
    });
    const approved = wompiEvent(order.reference, "APPROVED", `${order.id}-retryable`, order.total * 100);
    try { await postWompiEvent(approved).expect(500); } finally { failure.mockRestore(); }
    expect(await prisma.webhookLog.findUnique({ where: { provider_eventKey: { provider: "wompi", eventKey: approved.checksum } } })).toBeNull();
    expect(await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ status: "pending" });
    expect(await prisma.payment.findUniqueOrThrow({ where: { orderId: order.id } })).toMatchObject({ status: "pending" });
    expect(await prisma.inventoryReservation.findFirstOrThrow({ where: { orderId: order.id } })).toMatchObject({ status: "active" });
    expect(await prisma.inventoryMovement.count({ where: { orderId: order.id, type: "reservation_consumed" } })).toBe(0);
    await postWompiEvent(approved).expect(201);
    expect(await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ status: "paid" });
    expect(await prisma.product.findUniqueOrThrow({ where: { id: product.id } })).toMatchObject({ stockQuantity: 0 });
    expect(await prisma.inventoryMovement.count({ where: { orderId: order.id, type: "reservation_consumed" } })).toBe(1);
  });

  it("records and acknowledges webhooks for an unknown reference or a mismatched amount/currency", async () => {
    const { order } = await checkoutFixture();
    const unknown = wompiEvent("BMR-DOES-NOT-EXIST", "APPROVED", `${order.id}-unknown`, 1000);
    await postWompiEvent(unknown).expect(201);
    const amount = wompiEvent(order.reference, "APPROVED", `${order.id}-amount`, order.total * 100 + 1);
    await postWompiEvent(amount).expect(201);
    const currency = wompiEvent(order.reference, "APPROVED", `${order.id}-currency`, order.total * 100);
    providerTransactions.set(`${order.id}-currency`, { ...providerTransactions.get(`${order.id}-currency`)!, currency: "USD" });
    await postWompiEvent(currency).expect(201);
    for (const [event, reason] of [[unknown, "UNKNOWN_REFERENCE"], [amount, "AMOUNT_MISMATCH"], [currency, "CURRENCY_MISMATCH"]] as const) {
      expect(await prisma.webhookLog.findUniqueOrThrow({ where: { provider_eventKey: { provider: "wompi", eventKey: event.checksum } } })).toMatchObject({ processedAt: expect.any(Date), rejectionReason: reason });
    }
    // A redelivery of an already rejected event is idempotent.
    await postWompiEvent(amount).expect(201);
    expect(await prisma.webhookLog.count({ where: { eventKey: amount.checksum } })).toBe(1);
    expect(await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ status: "pending" });
    expect(await prisma.payment.findUniqueOrThrow({ where: { orderId: order.id } })).toMatchObject({ status: "pending" });
  });

  it("keeps a failing provider lookup retryable without persisting the event", async () => {
    const { order } = await checkoutFixture();
    const event = wompiEvent(order.reference, "APPROVED", `${order.id}-lookup`, order.total * 100);
    providerTransactions.delete(`${order.id}-lookup`);
    await postWompiEvent(event).expect(500);
    expect(await prisma.webhookLog.findUnique({ where: { provider_eventKey: { provider: "wompi", eventKey: event.checksum } } })).toBeNull();
  });

  it("records OrderEvents for a late approval after admin cancellation and for approved transitions, once per event", async () => {
    const { order: cancelled } = await checkoutFixture();
    await endReservation(cancelled.id, "admin");
    await prisma.payment.update({ where: { orderId: cancelled.id }, data: { providerTxId: "tx_previous" } });
    const late = wompiEvent(cancelled.reference, "APPROVED", `${cancelled.id}-late`, cancelled.total * 100);
    await postWompiEvent(late).expect(201);
    await postWompiEvent(late).expect(201);
    expect(await prisma.payment.findUniqueOrThrow({ where: { orderId: cancelled.id } })).toMatchObject({ status: "refund_pending", providerTxId: `${cancelled.id}-late` });
    const lateEvents = await prisma.orderEvent.findMany({ where: { orderId: cancelled.id, type: "payment.late_approval" } });
    expect(lateEvents).toHaveLength(1);
    expect(lateEvents[0]).toMatchObject({
      idempotencyKey: `webhook:wompi:${late.checksum}:event:payment.late_approval`,
      previousStatus: "cancelled",
      nextStatus: "cancelled",
      metadata: { providerTxId: `${cancelled.id}-late`, previousProviderTxId: "tx_previous", previousPaymentStatus: "cancelled", paymentStatus: "refund_pending" },
    });

    const { order: pending } = await checkoutFixture();
    const approved = wompiEvent(pending.reference, "APPROVED", `${pending.id}-approved`, pending.total * 100);
    await postWompiEvent(approved).expect(201);
    const events = await prisma.orderEvent.findMany({ where: { orderId: pending.id, type: "payment.approved" } });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      idempotencyKey: `webhook:wompi:${approved.checksum}:event:payment.approved`,
      previousStatus: "pending",
      nextStatus: "paid",
      metadata: { providerTxId: `${pending.id}-approved`, previousPaymentStatus: "pending" },
    });
  });

  it("webhook with invalid checksum returns 401", async () => {
    await request(app.getHttpServer())
      .post("/webhooks/wompi")
      .send({
        event: "x",
        data: { transaction: {} },
        timestamp: 0,
        signature: { checksum: "wrong", properties: [] },
      })
      .expect(401);
  });
});
