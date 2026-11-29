import { randomUUID } from "crypto";
import { Product } from "@prisma/client";
import { PrismaService } from "../src/prisma/prisma.service";
import { OrderExpirationService } from "../src/modules/orders/order-expiration.service";
import { OrderInventoryService } from "../src/modules/orders/order-inventory.service";
import { OrderLockService } from "../src/modules/orders/order-lock.service";
import { OrdersService } from "../src/modules/orders/orders.service";
import { PaymentsService } from "../src/modules/payments/payments.service";
import { WompiClient } from "../src/modules/payments/wompi.client";
import { computeEventSignature } from "../src/modules/payments/wompi.crypto";
import { startTestDb } from "./helpers/db";
import { OrderOperationsMetricsService } from "../src/modules/orders/order-operations-metrics.service";

describe("Order expiration PostgreSQL", () => {
  let prisma: PrismaService;
  let stopDb: () => Promise<void>;
  let inventory: OrderInventoryService;
  let lock: OrderLockService;
  let expiration: OrderExpirationService;
  let payments: PaymentsService;
  let wompi: WompiClient;
  const now = new Date("2026-09-01T12:00:00Z");
  const zero = { claimed: 0, expired: 0, released: 0, skipped: 0 };

  beforeAll(async () => {
    const db = await startTestDb();
    stopDb = db.stop;
    process.env.WOMPI_EVENT_SECRET = "expiration-test-secret";
    prisma = new PrismaService();
    await prisma.$connect();
  }, 180_000);

  beforeEach(async () => {
    // This database belongs exclusively to this suite's disposable container.
    await prisma.order.deleteMany();
    await prisma.product.deleteMany();
    inventory = new OrderInventoryService();
    lock = new OrderLockService();
    wompi = new WompiClient();
    expiration = new OrderExpirationService(prisma, inventory, lock);
    payments = new PaymentsService(prisma, wompi, {} as OrdersService, inventory, lock);
  });

  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => {
    await prisma?.$disconnect();
    await stopDb?.();
  });

  async function fixture(expiresAt = now, existingProduct?: Product) {
    const reference = `expiration-${randomUUID()}`;
    const product = existingProduct ?? await prisma.product.create({ data: {
      name: reference, slug: reference, description: "Expiration test",
      priceCop: 10000, stockQuantity: 1, status: "published",
    } });
    return prisma.$transaction(async (tx) => {
      const order = await tx.order.create({ data: {
        reference, subtotal: 10000, shippingCost: 0, total: 10000,
        shippingAddress: {}, shippingMethod: "pickup",
        items: { create: { productId: product.id, nameSnapshot: product.name, quantity: 1, unitPriceSnapshot: 10000 } },
        payment: { create: { provider: "wompi", amount: 10000 } },
      }, include: { items: true } });
      await lock.lock(tx, order.id);
      const reservation = await inventory.reserve(tx, order.id, order.items.map((item) => ({
        orderItemId: item.id, productId: item.productId, quantity: item.quantity,
      })), expiresAt);
      return { order, product, reservation: reservation! };
    });
  }

  function approved(reference: string) {
    const transaction = { id: randomUUID(), reference, status: "APPROVED" as const, amount_in_cents: 1000000, currency: "COP" };
    jest.spyOn(wompi, "getTransaction").mockResolvedValue(transaction);
    const timestamp = 1788264000;
    const properties = [
      { path: "transaction.id", value: transaction.id },
      { path: "transaction.status", value: "APPROVED" },
      { path: "transaction.amount_in_cents", value: "1000000" },
    ];
    return { event: "transaction.updated", data: { transaction }, timestamp, signature: {
      properties: properties.map((p) => p.path),
      checksum: computeEventSignature({ properties, timestamp, eventSecret: "expiration-test-secret" }),
    } };
  }

  // Pause only after PostgreSQL has acquired the real shared order lock.
  function pauseNextOrderLock() {
    let signal!: () => void;
    let resume!: () => void;
    const acquired = new Promise<void>((resolve) => { signal = resolve; });
    const released = new Promise<void>((resolve) => { resume = resolve; });
    const original = lock.lock.bind(lock);
    jest.spyOn(lock, "lock").mockImplementationOnce(async (tx, orderId) => {
      await original(tx, orderId);
      signal();
      await released;
    });
    return {
      resume,
      async reached(work: Promise<unknown>) {
        await Promise.race([acquired, work.then(() => { throw new Error("Worker finished without acquiring the shared order lock"); })]);
      },
    };
  }

  async function waitForWebhookOnOrder(orderId: string) {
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
    throw new Error("Expected the webhook waiting on the scheduler's order lock");
  }

  it("claims only 50 due active reservations and expires the remainder on the next batch", async () => {
    for (let i = 0; i < 51; i++) await fixture();
    const future = await fixture(new Date(now.getTime() + 1));
    const consumed = await fixture();
    await prisma.$transaction(async (tx) => {
      await lock.lock(tx, consumed.order.id);
      await inventory.consumeActive(tx, consumed.order.id, "test-consume");
    });
    expect(await expiration.expireBatch(now)).toEqual({ claimed: 50, expired: 50, released: 50, skipped: 0 });
    expect(await prisma.order.count({ where: { status: "expired" } })).toBe(50);
    expect(await expiration.expireBatch(now)).toEqual({ claimed: 1, expired: 1, released: 1, skipped: 0 });
    expect(await expiration.expireBatch(now)).toEqual(zero);
    expect(await prisma.product.findUniqueOrThrow({ where: { id: future.product.id } })).toMatchObject({ stockQuantity: 0 });
    expect(await prisma.inventoryMovement.count({ where: { type: "reservation_released" } })).toBe(51);
    expect(await prisma.orderEvent.count({ where: { type: "reservation_timeout", actorId: null } })).toBe(51);
    expect(await prisma.orderEvent.findFirstOrThrow({ where: { type: "reservation_timeout" } })).toMatchObject({
      previousStatus: "pending", nextStatus: "expired", metadata: { actor: "system", reservationId: expect.any(String) },
    });
  });

  it("two overlapping executors claim a reservation only once and do not count rejected claims", async () => {
    const { order, product } = await fixture();
    const barrier = pauseNextOrderLock();
    const first = expiration.expireBatch(now);
    const secondExecutor = new OrderExpirationService(prisma, new OrderInventoryService(), new OrderLockService());
    try {
      await barrier.reached(first);
      // First has claimed the still-active row and holds the real DB lock.
      expect(await secondExecutor.expireBatch(now)).toEqual(zero);
      expect(await prisma.inventoryReservation.findFirstOrThrow({ where: { orderId: order.id } })).toMatchObject({ status: "active" });
    } finally { barrier.resume(); await first; }
    expect(await first).toEqual({ claimed: 1, expired: 1, released: 1, skipped: 0 });
    expect(await secondExecutor.expireBatch(now)).toEqual(zero);
    expect(await prisma.product.findUniqueOrThrow({ where: { id: product.id } })).toMatchObject({ stockQuantity: 1 });
    expect(await prisma.inventoryMovement.count({ where: { orderId: order.id, type: "reservation_released" } })).toBe(1);
    expect(await prisma.orderEvent.count({ where: { orderId: order.id, type: "reservation_timeout" } })).toBe(1);
    expect(await prisma.payment.findUniqueOrThrow({ where: { orderId: order.id } })).toMatchObject({ status: "expired" });
  });

  it("finishes interleaved batches with crossed products without a database deadlock", async () => {
    const products = await Promise.all(["x", "y"].map((label) => {
      const id = `crossed-${label}-${randomUUID()}`;
      return prisma.product.create({ data: {
        id, name: id, slug: id, description: "Crossed batch lock order",
        priceCop: 10000, stockQuantity: 2, status: "published",
      } });
    }));
    // Expiry order O1(X), O2(Y), O3(Y), O4(X). A claims O1/O3 and B O2/O4.
    const orders: Array<Awaited<ReturnType<typeof fixture>>> = [];
    for (const [offset, product] of [[4, products[0]], [3, products[1]], [2, products[1]], [1, products[0]]] as const) {
      orders.push(await fixture(new Date(now.getTime() - offset), product));
    }

    let releaseHeldOrders!: () => void;
    let heldOrdersReady!: () => void;
    const heldOrdersGate = new Promise<void>((resolve) => { releaseHeldOrders = resolve; });
    const heldOrdersAcquired = new Promise<void>((resolve) => { heldOrdersReady = resolve; });
    const heldOrders = prisma.$transaction(async (tx) => {
      await lock.lock(tx, orders[1].order.id);
      await lock.lock(tx, orders[3].order.id);
      heldOrdersReady();
      await heldOrdersGate;
    }, { timeout: 15_000 });
    await Promise.race([heldOrdersAcquired, heldOrders]);

    let resumeFirst!: () => void;
    let firstReleaseReady!: () => void;
    let firstPid: number | undefined;
    let secondPid: number | undefined;
    const firstReleaseGate = new Promise<void>((resolve) => { resumeFirst = resolve; });
    const firstReleased = new Promise<void>((resolve) => { firstReleaseReady = resolve; });
    const realRelease = inventory.releaseActive.bind(inventory);
    jest.spyOn(inventory, "releaseActive").mockImplementationOnce(async (tx, ...args) => {
      const [backend] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
      firstPid = backend.pid;
      const result = await realRelease(tx, ...args);
      firstReleaseReady();
      await firstReleaseGate;
      return result;
    });
    const secondLock = new OrderLockService();
    const realSecondLock = secondLock.lock.bind(secondLock);
    jest.spyOn(secondLock, "lock").mockImplementationOnce(async (tx, orderId) => {
      await realSecondLock(tx, orderId);
      const [backend] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
      secondPid = backend.pid;
    });
    const secondExecutor = new OrderExpirationService(prisma, new OrderInventoryService(), secondLock);
    const settle = <T>(work: Promise<T>) => work.then(
      (value) => ({ status: "fulfilled" as const, value }),
      (reason: unknown) => ({ status: "rejected" as const, reason }),
    );
    const first = settle(expiration.expireBatch(now));
    let second: ReturnType<typeof settle<Awaited<ReturnType<typeof expiration.expireBatch>>>> | undefined;
    try {
      await Promise.race([firstReleased, first.then(() => { throw new Error("First batch ended before its initial release"); })]);
      releaseHeldOrders();
      await heldOrders;
      second = settle(secondExecutor.expireBatch(now));
      // Wait for a REAL database wait. Without the fix B holds Y and waits X;
      // with the fix B waits for X before it can lock or release Y.
      const deadline = Date.now() + 3000;
      let secondBlocked = false;
      do {
        if (firstPid !== undefined && secondPid !== undefined) {
          const [state] = await prisma.$queryRaw<Array<{ blocked: boolean }>>`
            SELECT ${firstPid}::int = ANY(pg_blocking_pids(${secondPid}::int)) AS blocked
          `;
          if (state.blocked) { secondBlocked = true; break; }
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      } while (Date.now() < deadline);
      expect(secondBlocked).toBe(true);
    } finally {
      releaseHeldOrders();
      resumeFirst();
      await heldOrders;
      await first;
      await second;
    }
    const expected = { status: "fulfilled", value: { claimed: 2, expired: 2, released: 2, skipped: 0 } };
    expect(await first).toEqual(expected);
    expect(await second).toEqual(expected);
    expect(await prisma.product.findMany({ where: { id: { in: products.map((product) => product.id) } }, orderBy: { id: "asc" }, select: { stockQuantity: true } }))
      .toEqual([{ stockQuantity: 2 }, { stockQuantity: 2 }]);
    for (const { order, reservation } of orders) {
      expect(await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ status: "expired" });
      expect(await prisma.payment.findUniqueOrThrow({ where: { orderId: order.id } })).toMatchObject({ status: "expired" });
      expect(await prisma.inventoryReservation.findUniqueOrThrow({ where: { id: reservation.id } })).toMatchObject({ status: "released" });
      expect(await prisma.inventoryMovement.count({ where: { reservationId: reservation.id, type: "reservation_released" } })).toBe(1);
      expect(await prisma.orderEvent.count({ where: { orderId: order.id, type: "reservation_timeout" } })).toBe(1);
    }
    expect(await expiration.expireBatch(now)).toEqual(zero);
  });

  it("scheduler wins an overlapping APPROVED webhook, which then reacquires released inventory", async () => {
    const { order, product } = await fixture();
    const event = approved(order.reference);
    const barrier = pauseNextOrderLock();
    const batch = expiration.expireBatch(now);
    let webhook: Promise<void> | undefined;
    try {
      await barrier.reached(batch);
      webhook = payments.processWebhook(event);
      await waitForWebhookOnOrder(order.id);
    } finally { barrier.resume(); await batch; await webhook; }
    expect(await batch).toEqual({ claimed: 1, expired: 1, released: 1, skipped: 0 });
    expect(await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ status: "paid" });
    expect(await prisma.payment.findUniqueOrThrow({ where: { orderId: order.id } })).toMatchObject({ status: "approved" });
    expect(await prisma.product.findUniqueOrThrow({ where: { id: product.id } })).toMatchObject({ stockQuantity: 0 });
    expect(await prisma.inventoryReservation.count({ where: { orderId: order.id, status: "released" } })).toBe(1);
    expect(await prisma.inventoryReservation.count({ where: { orderId: order.id, status: "consumed" } })).toBe(1);
    expect(await prisma.inventoryMovement.count({ where: { orderId: order.id, type: "reservation_released" } })).toBe(1);
    expect(await prisma.orderEvent.count({ where: { orderId: order.id, type: "inventory.acquired" } })).toBe(1);
    expect(await expiration.expireBatch(now)).toEqual(zero);
  });

  it("APPROVED wins before an overlapping scheduler, which never releases the consumed reservation", async () => {
    const { order, product } = await fixture();
    const event = approved(order.reference);
    const barrier = pauseNextOrderLock();
    const webhook = payments.processWebhook(event);
    try {
      await barrier.reached(webhook);
      expect(await expiration.expireBatch(now)).toEqual(zero);
    } finally { barrier.resume(); await webhook; }
    expect(await expiration.expireBatch(now)).toEqual(zero);
    expect(await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ status: "paid" });
    expect(await prisma.product.findUniqueOrThrow({ where: { id: product.id } })).toMatchObject({ stockQuantity: 0 });
    expect(await prisma.inventoryReservation.count({ where: { orderId: order.id, status: "consumed" } })).toBe(1);
    expect(await prisma.inventoryMovement.count({ where: { orderId: order.id, type: "reservation_consumed" } })).toBe(1);
    expect(await prisma.inventoryMovement.count({ where: { orderId: order.id, type: "reservation_released" } })).toBe(0);
    expect(await prisma.orderEvent.count({ where: { orderId: order.id, type: "reservation_timeout" } })).toBe(0);
  });

  it("never expires a future deadline but expires at the exact millisecond boundary", async () => {
    const { reservation } = await fixture(new Date(now.getTime() + 1));
    expect(await expiration.expireBatch(now)).toEqual(zero);
    expect(await expiration.expireBatch(new Date(now.getTime() + 1))).toEqual({ claimed: 1, expired: 1, released: 1, skipped: 0 });
    expect(await prisma.inventoryReservation.findUniqueOrThrow({ where: { id: reservation.id } })).toMatchObject({ status: "released" });
  });

  it("counts locked rechecks that skip changed orders or approved payments without restoring stock", async () => {
    const changedOrder = await fixture();
    const approvedPayment = await fixture();
    await prisma.$transaction(async (tx) => {
      await lock.lock(tx, changedOrder.order.id);
      await tx.order.update({ where: { id: changedOrder.order.id }, data: { status: "paid" } });
      await lock.lock(tx, approvedPayment.order.id);
      await tx.payment.update({ where: { orderId: approvedPayment.order.id }, data: { status: "approved" } });
    });
    expect(await expiration.expireBatch(now)).toEqual({ claimed: 2, expired: 0, released: 0, skipped: 2 });
    expect(await prisma.inventoryMovement.count({ where: { type: "reservation_released" } })).toBe(0);
    expect(await prisma.product.count({ where: { stockQuantity: 0 } })).toBe(2);
  });

  it("queries real queue counts and ages, excluding processed reservations after a batch", async () => {
    await fixture(new Date(now.getTime() + 60000));
    await fixture(now);
    const review = await fixture();
    const refund = await fixture();
    await prisma.$transaction(async (tx) => {
      for (const entry of [review, refund]) await inventory.releaseActive(tx, entry.order.id, "test-release", `metric-${entry.order.id}`);
      await tx.order.update({ where: { id: review.order.id }, data: { status: "payment_review", updatedAt: new Date("2026-09-01T10:30:00Z") } });
      await tx.payment.update({ where: { orderId: review.order.id }, data: { status: "approved" } });
      await tx.order.update({ where: { id: refund.order.id }, data: { status: "cancelled", cancellationSource: "admin" } });
      await tx.payment.update({ where: { orderId: refund.order.id }, data: { status: "refund_pending", updatedAt: new Date("2026-09-01T11:45:00Z") } });
    });
    const metrics = new OrderOperationsMetricsService(prisma);
    expect(await metrics.snapshot(now)).toEqual({ activeReservations: 2, overdueReservations: 1, paymentReviewOrders: 1, refundPendingPayments: 1, maxPaymentReviewAgeMinutes: 90, maxRefundPendingAgeMinutes: 15 });
    await expiration.expireBatch(now);
    expect(await metrics.snapshot(now)).toMatchObject({ activeReservations: 1, overdueReservations: 0, paymentReviewOrders: 1, refundPendingPayments: 1 });
  });

  it("rolls back stock, payment, order and events together on failure and allows retry", async () => {
    const { order, product } = await fixture();
    const original = inventory.releaseActive.bind(inventory);
    const failure = jest.spyOn(inventory, "releaseActive").mockImplementationOnce(async (...args) => {
      await original(...args);
      throw new Error("after-release failure");
    });
    await expect(expiration.expireBatch(now)).rejects.toThrow("after-release failure");
    expect(await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ status: "pending" });
    expect(await prisma.payment.findUniqueOrThrow({ where: { orderId: order.id } })).toMatchObject({ status: "pending" });
    expect(await prisma.product.findUniqueOrThrow({ where: { id: product.id } })).toMatchObject({ stockQuantity: 0 });
    expect(await prisma.inventoryReservation.findFirstOrThrow({ where: { orderId: order.id } })).toMatchObject({ status: "active" });
    expect(await prisma.inventoryMovement.count({ where: { type: "reservation_released" } })).toBe(0);
    expect(await prisma.orderEvent.count({ where: { type: "inventory.released" } })).toBe(0);
    failure.mockRestore();
    expect(await expiration.expireBatch(now)).toEqual({ claimed: 1, expired: 1, released: 1, skipped: 0 });
  });
});
