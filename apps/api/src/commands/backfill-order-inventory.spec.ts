import { randomUUID } from "crypto";
import { spawnSync } from "child_process";
import path from "path";
import { OrderStatus, PrismaClient } from "@prisma/client";
import { startTestDb } from "../../test/helpers/db";
import { OrderInventoryService } from "../modules/orders/order-inventory.service";
import { outOfStockError } from "../modules/orders/order-errors";
import { ProductsService } from "../modules/products/products.service";
import { ProductsController } from "../modules/products/products.controller";
import { PrismaService } from "../prisma/prisma.service";
import { backfillOrderInventory, parseBackfillMode } from "./backfill-order-inventory";

describe("inventory cutover on disposable PostgreSQL", () => {
  let prisma: PrismaClient;
  let stop: () => Promise<void>;
  let actorId: string;
  const originalTtl = process.env.ORDER_RESERVATION_TTL_MINUTES;
  const now = new Date("2026-09-01T12:00:00Z");
  const recent = new Date("2026-09-01T11:45:00Z");
  beforeAll(async () => {
    const db = await startTestDb();
    stop = db.stop;
    prisma = new PrismaClient();
    await prisma.$connect();
    const role = await prisma.role.create({ data: { name: "cutover-test-admin" } });
    actorId = (await prisma.user.create({ data: { email: "cutover@example.test", fullName: "Operator", passwordHash: "unused", roleId: role.id } })).id;
  }, 180000);
  beforeEach(async () => {
    process.env.ORDER_RESERVATION_TTL_MINUTES = "30";
    await prisma.inventoryMovement.deleteMany();
    await prisma.order.deleteMany();
    await prisma.product.deleteMany();
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => {
    if (originalTtl === undefined) delete process.env.ORDER_RESERVATION_TTL_MINUTES;
    else process.env.ORDER_RESERVATION_TTL_MINUTES = originalTtl;
    await prisma?.$disconnect(); await stop?.();
  });

  async function fixture(status: OrderStatus, createdAt = recent, stock = 5, quantity = 2, productId?: string) {
    const key = randomUUID();
    const product = productId ? await prisma.product.findUniqueOrThrow({ where: { id: productId } }) :
      await prisma.product.create({ data: { name: key, slug: key, priceCop: 100, stockQuantity: stock } });
    const order = await prisma.order.create({ data: {
      reference: key, status, createdAt, subtotal: 200, total: 200, shippingCost: 0,
      shippingAddress: {}, shippingMethod: "pickup",
      payment: { create: { provider: "wompi", amount: 200, status: status === "pending" ? "pending" : "approved" } },
      items: { create: { productId: product.id, quantity, nameSnapshot: key, unitPriceSnapshot: 100 } },
    }, include: { items: true } });
    return { product, order };
  }
  async function snapshot() {
    return {
      orders: await prisma.order.findMany({ orderBy: { id: "asc" } }),
      payments: await prisma.payment.findMany({ orderBy: { id: "asc" } }),
      products: await prisma.product.findMany({ orderBy: { id: "asc" } }),
      reservations: await prisma.inventoryReservation.findMany({ orderBy: { id: "asc" }, include: { items: true } }),
      movements: await prisma.inventoryMovement.findMany({ orderBy: { id: "asc" } }),
      events: await prisma.orderEvent.findMany({ orderBy: { id: "asc" } }),
    };
  }

  it.each(["paid", "preparing", "shipped", "delivered"] as const)("marks historical %s consumed without changing stock or fabricating movements", async (status) => {
    const { product, order } = await fixture(status);
    expect(await backfillOrderInventory(prisma, { mode: "apply", now })).toMatchObject({ consumed: 1, unknown: 0 });
    expect(await prisma.product.findUnique({ where: { id: product.id } })).toMatchObject({ stockQuantity: 5 });
    const reservation = await prisma.inventoryReservation.findFirst({ include: { items: true } });
    expect(reservation).toMatchObject({ status: "consumed", expiresAt: null, consumedAt: now, items: [{ orderItemId: order.items[0].id, productId: product.id, quantity: 2 }] });
    expect(await prisma.inventoryMovement.count()).toBe(0);
    const firstApply = await snapshot();
    expect(await backfillOrderInventory(prisma, { mode: "apply", now: new Date(now.getTime() + 60_000) })).toMatchObject({ skipped: 1, consumed: 0 });
    expect(await snapshot()).toEqual(firstApply);
  });

  it.each(["2026-09-01T11:29:59Z", "2026-09-01T11:30:00Z"])("expires old/boundary pending %s without stock restoration", async (date) => {
    await fixture("pending", new Date(date));
    expect(await backfillOrderInventory(prisma, { mode: "apply", now })).toMatchObject({ expired: 1 });
    const state = await snapshot();
    expect(state.orders[0].status).toBe("expired");
    expect(state.payments[0].status).toBe("expired");
    expect(state.products[0].stockQuantity).toBe(5);
    expect(state.reservations).toHaveLength(0);
    expect(state.movements).toHaveLength(0);
  });

  it("reserves recent pending until createdAt + TTL and reruns without any mutation", async () => {
    await fixture("pending");
    expect(await backfillOrderInventory(prisma, { mode: "apply", now })).toMatchObject({ reserved: 1 });
    const state = await snapshot();
    expect(state.products[0].stockQuantity).toBe(3);
    expect(state.reservations[0]).toMatchObject({ status: "active", expiresAt: new Date("2026-09-01T12:15:00Z") });
    expect(state.movements).toHaveLength(1);
    expect(state.movements[0]).toMatchObject({ type: "reservation_created", quantity: 2, delta: -2 });
    expect(await backfillOrderInventory(prisma, { mode: "apply", now })).toMatchObject({ skipped: 1, reserved: 0 });
    expect(await snapshot()).toEqual(state);
  });

  it("expires a whole recent order on shortage without decrementing its available line", async () => {
    const { order } = await fixture("pending");
    const shortage = await fixture("cancelled", recent, 0);
    await prisma.orderItem.create({ data: { orderId: order.id, productId: shortage.product.id, quantity: 1, nameSnapshot: "unavailable", unitPriceSnapshot: 100 } });
    expect(await backfillOrderInventory(prisma, { mode: "apply", now })).toMatchObject({ expired: 1, cancelled: 1 });
    expect((await snapshot()).products.map((p) => p.stockQuantity).sort()).toEqual([0, 5]);
    expect(await prisma.inventoryMovement.count()).toBe(0);
  });

  it("rolls back a REAL partial decrement before expiring on OUT_OF_STOCK", async () => {
    await fixture("pending");
    const inventory = new OrderInventoryService();
    jest.spyOn(inventory, "reserve").mockImplementationOnce(async (tx, _id, items) => {
      await tx.product.update({ where: { id: items[0].productId }, data: { stockQuantity: { decrement: 2 } } });
      throw outOfStockError([]);
    });
    expect(await backfillOrderInventory(prisma, { mode: "apply", now }, inventory)).toMatchObject({ expired: 1 });
    expect((await snapshot()).products[0].stockQuantity).toBe(5);
    expect((await snapshot()).orders[0].status).toBe("expired");
    expect(await prisma.inventoryReservation.count()).toBe(0);
  });

  it("marks cancelled without inventing history, skips cancelled and existing migrated orders on rerun", async () => {
    await fixture("cancelled");
    const { order } = await fixture("pending");
    await prisma.$transaction((tx) => new OrderInventoryService().reserve(tx, order.id, order.items.map((i) => ({ orderItemId: i.id, productId: i.productId, quantity: i.quantity })), now));
    expect(await backfillOrderInventory(prisma, { mode: "apply", now })).toMatchObject({ cancelled: 1, skipped: 1 });
    const state = await snapshot();
    expect(state.reservations).toHaveLength(1);
    expect(state.movements).toHaveLength(1);
    expect(await backfillOrderInventory(prisma, { mode: "apply", now })).toMatchObject({ skipped: 2, cancelled: 0 });
    expect(await snapshot()).toEqual(state);
  });

  it("dry-run simulates competing stock cumulatively and persists NOTHING", async () => {
    const first = await fixture("pending", recent, 2);
    await fixture("pending", new Date(recent.getTime() + 1), 2, 2, first.product.id);
    await fixture("paid");
    await fixture("cancelled");
    const before = await snapshot();
    const counts = await backfillOrderInventory(prisma, { mode: "dry-run", now });
    expect(counts).toMatchObject({ consumed: 1, reserved: 1, expired: 1, cancelled: 1 });
    expect(await snapshot()).toEqual(before);
    expect(await backfillOrderInventory(prisma, { mode: "apply", now })).toEqual(counts);
  });

  it.each(["payment_review", "expired"] as const)("rejects unclassified %s and rolls back the entire batch", async (status) => {
    await fixture("paid", new Date("2026-09-01T10:00:00Z"));
    await fixture(status);
    const before = await snapshot();
    await expect(backfillOrderInventory(prisma, { mode: "apply", now })).rejects.toMatchObject({ counts: { consumed: 1, unknown: 1 } });
    expect(await snapshot()).toEqual(before);
  });

  it("rejects pending with already approved payment instead of overwriting payment truth", async () => {
    const { order } = await fixture("pending");
    await prisma.payment.update({ where: { orderId: order.id }, data: { status: "approved" } });
    const before = await snapshot();
    await expect(backfillOrderInventory(prisma, { mode: "apply", now })).rejects.toMatchObject({ counts: { unknown: 1 } });
    expect(await snapshot()).toEqual(before);
  });

  it("rejects malformed historical quantity and future createdAt instead of fabricating an allocation", async () => {
    await fixture("paid", recent, 5, 0);
    await fixture("pending", new Date("2026-09-02T00:00:00Z"));
    await expect(backfillOrderInventory(prisma, { mode: "apply", now })).rejects.toMatchObject({ counts: { unknown: 2 } });
    expect(await prisma.inventoryReservation.count()).toBe(0);
  });

  it("manual route uses the server actor, records a standalone adjustment and preserves product fields", async () => {
    const { product } = await fixture("paid");
    const service = new ProductsService(prisma as PrismaService);
    const controller = new ProductsController(service);
    const dto = { stockQuantity: 8, expectedStockQuantity: 5, name: "Renamed" };
    await controller.update(product.id, dto, { id: actorId } as any);
    expect(await prisma.inventoryMovement.findFirst()).toMatchObject({
      orderId: null, orderItemId: null, reservationId: null, type: "manual_adjustment",
      delta: 3, quantity: 3, actorId, reason: "Admin product stock adjustment",
    });
    expect(await prisma.product.findUnique({ where: { id: product.id } })).toMatchObject({
      stockQuantity: 8, name: "Renamed", slug: product.slug, priceCop: 100,
    });
    await controller.update(product.id, { ...dto, expectedStockQuantity: 8 }, { id: actorId } as any);
    expect(await prisma.inventoryMovement.count()).toBe(1);
  });

  it("rolls back stock and category edits if the audit FK insert fails", async () => {
    const { product } = await fixture("paid");
    const category = await prisma.category.create({ data: { name: "Original", slug: randomUUID() } });
    await prisma.productCategory.create({ data: { productId: product.id, categoryId: category.id } });
    const service = new ProductsService(prisma as PrismaService);
    await expect(service.update(product.id, { stockQuantity: 8, expectedStockQuantity: 5, name: "Changed", categoryIds: [] }, "missing-user")).rejects.toMatchObject({ code: "P2003" });
    expect(await prisma.product.findUnique({ where: { id: product.id } })).toMatchObject({ stockQuantity: 5, name: product.name });
    expect(await prisma.productCategory.count({ where: { productId: product.id } })).toBe(1);
    expect(await prisma.inventoryMovement.count()).toBe(0);
  });

  it("rereads committed stock after waiting for the PostgreSQL product lock", async () => {
    const { product } = await fixture("paid");
    let acquired!: () => void;
    let resume!: () => void;
    const locked = new Promise<void>((resolve) => { acquired = resolve; });
    const release = new Promise<void>((resolve) => { resume = resolve; });
    const first = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Product" WHERE id = ${product.id} FOR UPDATE`;
      await tx.product.update({ where: { id: product.id }, data: { stockQuantity: 2 } });
      acquired();
      await release;
    });
    await locked;
    const second = new ProductsService(prisma as PrismaService).update(product.id, { stockQuantity: 8, expectedStockQuantity: 2 }, actorId);
    // Observe a real lock wait, not a timing assumption.
    try {
      const deadline = Date.now() + 3000;
      let waiting = false;
      while (Date.now() < deadline) {
        const rows = await prisma.$queryRaw<Array<{ count: number }>>`SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
        if (rows[0].count > 0) { waiting = true; break; }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(waiting).toBe(true);
    } finally { resume(); }
    await Promise.all([first, second]);
    expect(await prisma.inventoryMovement.findFirst()).toMatchObject({ delta: 6, quantity: 6 });
    expect(await prisma.product.findUnique({ where: { id: product.id } })).toMatchObject({ stockQuantity: 8 });
  });

  it("unexpected reservation failures roll back all earlier historical allocations and partial stock", async () => {
    await fixture("paid", new Date("2026-09-01T10:00:00Z"));
    await fixture("pending");
    const before = await snapshot();
    const inventory = new OrderInventoryService();
    jest.spyOn(inventory, "reserve").mockImplementationOnce(async (tx, _id, items) => {
      await tx.product.update({ where: { id: items[0].productId }, data: { stockQuantity: { decrement: 2 } } });
      throw new Error("injected storage failure");
    });
    await expect(backfillOrderInventory(prisma, { mode: "apply", now }, inventory)).rejects.toThrow("injected storage failure");
    expect(await snapshot()).toEqual(before);
  });

  it("CLI rejects unknown orders with nonzero exit and no persisted changes", async () => {
    await fixture("payment_review");
    const before = await snapshot();
    const result = spawnSync(process.execPath, ["-r", require.resolve("ts-node/register/transpile-only"), path.resolve(__dirname, "backfill-order-inventory.ts"), "--apply"], { env: process.env, encoding: "utf8" });
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stderr)).toMatchObject({ persisted: false, counts: { unknown: 1 } });
    expect(await snapshot()).toEqual(before);
  });
});

describe("cutover explicit mode", () => {
  it.each([[], ["--apply", "--dry-run"], ["--apply", "--surprise"], ["--apply", "--apply"]].map((args) => ({ args })))("rejects unsafe args $args", ({ args }) => {
    expect(() => parseBackfillMode(args)).toThrow();
  });
  it.each(["dry-run", "apply"] as const)("accepts explicit %s", (mode) => {
    expect(parseBackfillMode([`--${mode}`])).toBe(mode);
  });
});
