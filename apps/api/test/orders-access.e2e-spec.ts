import { INestApplication, ValidationPipe } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcrypt";
import { JwtService } from "@nestjs/jwt";
import cookieParser from "cookie-parser";
import request from "supertest";
import { AppModule } from "../src/app.module";
import { startTestDb } from "./helpers/db";

describe("Order buyer access E2E", () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let stopDb: () => Promise<void>;
  let productId: string;
  let shippingZoneId: string;
  let ownerEmail: string;
  let otherEmail: string;
  const password = "test-password-123";

  beforeAll(async () => {
    const db = await startTestDb();
    stopDb = db.stop;
    process.env.JWT_ACCESS_SECRET = "orders-access-access";
    process.env.JWT_REFRESH_SECRET = "orders-access-refresh";
    process.env.WOMPI_PUBLIC_KEY = "pub_test";
    process.env.WOMPI_INTEGRITY_SECRET = "integ_test";
    process.env.ORDER_RESERVATION_TTL_MINUTES = "30";
    process.env.R2_ENDPOINT = "http://127.0.0.1:9000";
    process.env.R2_ACCESS_KEY_ID = "test-access-key";
    process.env.R2_SECRET_ACCESS_KEY = "test-secret-key";
    process.env.R2_BUCKET = "test-bucket";
    process.env.R2_PUBLIC_BASE_URL = "http://127.0.0.1:9000/test-bucket";
    // Supertest's in-memory host must receive the guest cookie back.
    process.env.COOKIE_DOMAIN = "";

    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();

    prisma = new PrismaClient();
    const customerRole = await prisma.role.create({ data: { name: "access-customer" } });
    const passwordHash = await bcrypt.hash(password, 10);
    ownerEmail = "order-owner@example.test";
    otherEmail = "other-customer@example.test";
    await prisma.user.createMany({
      data: [
        { email: ownerEmail, fullName: "Order Owner", passwordHash, roleId: customerRole.id },
        { email: otherEmail, fullName: "Other Customer", passwordHash, roleId: customerRole.id },
      ],
    });
    const product = await prisma.product.create({
      data: {
        name: "Order access product",
        slug: "order-access-product",
        priceCop: 25000,
        stockQuantity: 20,
        status: "published",
      },
    });
    productId = product.id;
    const zone = await prisma.shippingZone.create({
      data: { name: "Order access zone", cities: ["Medellín"], priceCop: 5000 },
    });
    shippingZoneId = zone.id;
  }, 180_000);

  afterAll(async () => {
    await prisma?.$disconnect();
    await app?.close();
    await stopDb?.();
  });

  it("keeps a guest checkout readable only by the cookie that created it", async () => {
    const { agent, reference, guestToken } = await createGuestOrder();
    const stored = await prisma.order.findUniqueOrThrow({ where: { reference } });

    expect(stored.guestAccessTokenHash).toBeTruthy();
    expect(stored.guestAccessTokenHash).not.toBe(guestToken);

    const confirmation = await agent.get(`/store/orders/${reference}`).expect(200);
    expect(confirmation.body).not.toHaveProperty("guestAccessTokenHash");
    expect(JSON.stringify(confirmation.body)).not.toContain(guestToken);

    await agent.post(`/store/payments/intent/${reference}`).expect(201);
    await request(app.getHttpServer()).get(`/store/orders/${reference}`).expect(404);
    await request(app.getHttpServer())
      .post(`/store/payments/intent/${reference}`)
      .expect(404);
    await request(app.getHttpServer())
      .get(`/store/orders/${reference}`)
      .set("Cookie", "guest_token=another-guest")
      .expect(404);
    await request(app.getHttpServer())
      .post(`/store/payments/intent/${reference}`)
      .set("Cookie", "guest_token=another-guest")
      .expect(404);
  });

  it("uses POST, rather than GET, for a guest payment intent", async () => {
    const { agent, reference } = await createGuestOrder();

    await agent.get(`/store/payments/intent/${reference}`).expect(404);
    await agent.post(`/store/payments/intent/${reference}`).expect(201);
  });

  it("allows only the authenticated customer to read their store and /me orders", async () => {
    const owner = request.agent(app.getHttpServer());
    await login(owner, ownerEmail);
    await owner.post("/store/cart/items").send({ productId, quantity: 1 }).expect(201);
    const checkout = await owner
      .post("/store/orders")
      .send(orderPayload())
      .expect(201);
    const { id, reference } = checkout.body;

    await owner.get(`/store/orders/${reference}`).expect(200);
    await owner.get(`/me/orders/${id}`).expect(200);
    const mine = await owner.get("/me/orders").expect(200);
    expect(mine.body.map((order: { id: string }) => order.id)).toContain(id);

    const other = request.agent(app.getHttpServer());
    await login(other, otherEmail);
    await other.get(`/store/orders/${reference}`).expect(404);
    await other.get(`/me/orders/${id}`).expect(404);
  });

  it("reports SESSION_EXPIRED to the owner whose access cookie is expired or invalid", async () => {
    const owner = request.agent(app.getHttpServer());
    await login(owner, ownerEmail);
    await owner.post("/store/cart/items").send({ productId, quantity: 1 }).expect(201);
    const { reference } = (await owner.post("/store/orders").send(orderPayload()).expect(201)).body;

    const expired = new JwtService().sign(
      { sub: "x", email: ownerEmail, role: "customer", exp: Math.floor(Date.now() / 1000) - 60 },
      { secret: process.env.JWT_ACCESS_SECRET! },
    );
    for (const token of [expired, "garbage"]) {
      const read = await request(app.getHttpServer())
        .get(`/store/orders/${reference}`)
        .set("Cookie", `access_token=${token}`)
        .expect(401);
      expect(read.body).toMatchObject({ code: "SESSION_EXPIRED" });
      const intent = await request(app.getHttpServer())
        .post(`/store/payments/intent/${reference}`)
        .set("Cookie", `access_token=${token}`)
        .expect(401);
      expect(intent.body).toMatchObject({ code: "SESSION_EXPIRED" });
    }

    await request(app.getHttpServer()).get(`/store/orders/${reference}`).expect(404);
    const unknown = await request(app.getHttpServer())
      .get("/store/orders/BMR-DOES-NOT-EXIST")
      .set("Cookie", "access_token=garbage")
      .expect(401);
    expect(unknown.body).toMatchObject({ code: "SESSION_EXPIRED" });
    await request(app.getHttpServer())
      .get("/store/orders/BMR-DOES-NOT-EXIST")
      .expect(404);
  });

  it("still serves a guest order with the guest cookie when the access cookie is expired", async () => {
    const { reference, guestToken } = await createGuestOrder();
    await request(app.getHttpServer())
      .get(`/store/orders/${reference}`)
      .set("Cookie", `access_token=garbage; guest_token=${guestToken}`)
      .expect(200);
    await request(app.getHttpServer())
      .get(`/store/orders/${reference}`)
      .set("Cookie", "access_token=garbage")
      .expect(401);
    await request(app.getHttpServer()).get(`/store/orders/${reference}`).expect(404);
  });

  it("keeps catalog, cart, shipping, and guest checkout routes public", async () => {
    await request(app.getHttpServer()).get("/store/products").expect(200);
    await request(app.getHttpServer())
      .get("/store/shipping/options")
      .query({ city: "Medellín" })
      .expect(200);

    const { reference } = await createGuestOrder();
    expect(reference).toMatch(/^BMR-/);
  });

  it("lets exactly one checkout reserve the last unit without leaving a partial losing order", async () => {
    const product = await prisma.product.create({
      data: {
        name: "Last unit race product",
        slug: `last-unit-race-${Date.now()}`,
        priceCop: 39000,
        stockQuantity: 1,
        status: "published",
      },
    });
    const first = request.agent(app.getHttpServer());
    const second = request.agent(app.getHttpServer());

    await Promise.all([
      first
        .post("/store/cart/items")
        .send({ productId: product.id, quantity: 1 })
        .expect(201),
      second
        .post("/store/cart/items")
        .send({ productId: product.id, quantity: 1 })
        .expect(201),
    ]);

    const responses = await Promise.all([
      first
        .post("/store/orders")
        .send({
          ...orderPayload(),
          guestEmail: "first-racer@example.test",
          guestPhone: "3001234567",
        }),
      second
        .post("/store/orders")
        .send({
          ...orderPayload(),
          guestEmail: "second-racer@example.test",
          guestPhone: "3007654321",
        }),
    ]);

    expect(responses.map((response) => response.status).sort()).toEqual([
      201,
      409,
    ]);
    expect(
      responses.find((response) => response.status === 409)?.body,
    ).toMatchObject({ code: "OUT_OF_STOCK" });
    expect(
      await prisma.product.findUniqueOrThrow({ where: { id: product.id } }),
    ).toMatchObject({ stockQuantity: 0 });
    expect(
      await prisma.inventoryReservation.count({
        where: { status: "active", items: { some: { productId: product.id } } },
      }),
    ).toBe(1);
    expect(
      await prisma.order.count({
        where: { items: { some: { productId: product.id } } },
      }),
    ).toBe(1);
    expect(
      await prisma.inventoryMovement.count({
        where: { productId: product.id, type: "reservation_created" },
      }),
    ).toBe(1);
  });

  it("creates only one order when the same guest cart checks out concurrently", async () => {
    const product = await prisma.product.create({
      data: {
        name: "Same cart race product",
        slug: `same-cart-race-${Date.now()}`,
        priceCop: 33000,
        stockQuantity: 2,
        status: "published",
      },
    });
    const agent = request.agent(app.getHttpServer());
    await agent
      .post("/store/cart/items")
      .send({ productId: product.id, quantity: 1 })
      .expect(201);
    const payload = {
      ...orderPayload(),
      guestEmail: "same-cart-race@example.test",
      guestPhone: "3009090909",
    };

    const responses = await Promise.all([
      agent.post("/store/orders").send(payload),
      agent.post("/store/orders").send(payload),
    ]);

    expect(responses.map((response) => response.status).sort()).toEqual([
      201,
      400,
    ]);
    expect(
      await prisma.product.findUniqueOrThrow({ where: { id: product.id } }),
    ).toMatchObject({ stockQuantity: 1 });
    expect(
      await prisma.order.count({
        where: { items: { some: { productId: product.id } } },
      }),
    ).toBe(1);
    expect(
      await prisma.inventoryReservation.count({
        where: { status: "active", items: { some: { productId: product.id } } },
      }),
    ).toBe(1);
    expect(
      await prisma.inventoryMovement.count({
        where: { productId: product.id, type: "reservation_created" },
      }),
    ).toBe(1);
  });

  it("keeps an item added after the checkout snapshot in the cart", async () => {
    const [checkoutProduct, addedProduct] = await Promise.all([
      prisma.product.create({
        data: {
          name: "Checkout snapshot add product",
          slug: `checkout-snapshot-add-${Date.now()}`,
          priceCop: 41000,
          stockQuantity: 5,
          status: "published",
        },
      }),
      prisma.product.create({
        data: {
          name: "Concurrent added product",
          slug: `concurrent-added-${Date.now()}`,
          priceCop: 17000,
          stockQuantity: 5,
          status: "published",
        },
      }),
    ]);
    const agent = request.agent(app.getHttpServer());
    await agent
      .post("/store/cart/items")
      .send({ productId: checkoutProduct.id, quantity: 1 })
      .expect(201);
    const releaseProduct = await holdProductRowLock(checkoutProduct.id);
    const checkoutPromise = agent
      .post("/store/orders")
      .send({
        ...orderPayload(),
        guestEmail: "concurrent-add@example.test",
        guestPhone: "3001212121",
      })
      .then((response) => response);

    try {
      await waitForBlockedProductMutation();
      await agent
        .post("/store/cart/items")
        .send({ productId: addedProduct.id, quantity: 2 })
        .expect(201);
    } finally {
      await releaseProduct();
    }

    const checkout = await checkoutPromise;
    expect(checkout.status).toBe(201);
    const cartAfter = await agent.get("/store/cart").expect(200);
    expect(cartAfter.body.items).toEqual([
      expect.objectContaining({
        productId: addedProduct.id,
        quantity: 2,
        unitPriceSnapshot: 17000,
      }),
    ]);
    expect(
      await prisma.product.findUniqueOrThrow({
        where: { id: checkoutProduct.id },
        select: { stockQuantity: true },
      }),
    ).toEqual({ stockQuantity: 4 });
    expect(
      await prisma.product.findUniqueOrThrow({
        where: { id: addedProduct.id },
        select: { stockQuantity: true },
      }),
    ).toEqual({ stockQuantity: 5 });
    expect(checkout.body.items).toEqual([
      expect.objectContaining({ productId: checkoutProduct.id, quantity: 1 }),
    ]);
    expect(
      await prisma.order.count({
        where: { items: { some: { productId: checkoutProduct.id } } },
      }),
    ).toBe(1);
  });

  it("returns CART_CHANGED and rolls back checkout when a snapshotted item is updated", async () => {
    const product = await prisma.product.create({
      data: {
        name: "Checkout snapshot update product",
        slug: `checkout-snapshot-update-${Date.now()}`,
        priceCop: 43000,
        stockQuantity: 5,
        status: "published",
      },
    });
    const agent = request.agent(app.getHttpServer());
    const initialCart = await agent
      .post("/store/cart/items")
      .send({ productId: product.id, quantity: 1 })
      .expect(201);
    const itemId = initialCart.body.items.find(
      (item: { productId: string }) => item.productId === product.id,
    ).id as string;
    const releaseProduct = await holdProductRowLock(product.id);
    const checkoutPromise = agent
      .post("/store/orders")
      .send({
        ...orderPayload(),
        guestEmail: "concurrent-update@example.test",
        guestPhone: "3003434343",
      })
      .then((response) => response);

    try {
      await waitForBlockedProductMutation();
      await agent
        .patch(`/store/cart/items/${itemId}`)
        .send({ quantity: 3 })
        .expect(200);
    } finally {
      await releaseProduct();
    }

    const checkout = await checkoutPromise;
    expect(checkout.status).toBe(409);
    expect(checkout.body).toMatchObject({
      code: "CART_CHANGED",
      details: { itemId },
    });
    const cartAfter = await agent.get("/store/cart").expect(200);
    expect(cartAfter.body.items).toEqual([
      expect.objectContaining({ productId: product.id, quantity: 3 }),
    ]);
    expect(
      await prisma.product.findUniqueOrThrow({
        where: { id: product.id },
        select: { stockQuantity: true },
      }),
    ).toEqual({ stockQuantity: 5 });
    expect(
      await prisma.order.count({
        where: { items: { some: { productId: product.id } } },
      }),
    ).toBe(0);
    expect(
      await prisma.inventoryReservation.count({
        where: { items: { some: { productId: product.id } } },
      }),
    ).toBe(0);
    expect(
      await prisma.inventoryMovement.count({
        where: { productId: product.id },
      }),
    ).toBe(0);
  });

  it("rolls back a multi-product checkout when any line is out of stock", async () => {
    const [available, unavailable] = await Promise.all([
      prisma.product.create({
        data: {
          name: "Available rollback product",
          slug: `available-rollback-${Date.now()}`,
          priceCop: 19000,
          stockQuantity: 1,
          status: "published",
        },
      }),
      prisma.product.create({
        data: {
          name: "Unavailable rollback product",
          slug: `unavailable-rollback-${Date.now()}`,
          priceCop: 29000,
          stockQuantity: 0,
          status: "published",
        },
      }),
    ]);
    const agent = request.agent(app.getHttpServer());
    await agent
      .post("/store/cart/items")
      .send({ productId: available.id, quantity: 1 })
      .expect(201);
    await agent
      .post("/store/cart/items")
      .send({ productId: unavailable.id, quantity: 1 })
      .expect(201);

    const response = await agent
      .post("/store/orders")
      .send({
        ...orderPayload(),
        guestEmail: "rollback@example.test",
        guestPhone: "3001112233",
      })
      .expect(409);

    expect(response.body).toMatchObject({ code: "OUT_OF_STOCK" });
    expect(
      await prisma.product.findMany({
        where: { id: { in: [available.id, unavailable.id] } },
        orderBy: { id: "asc" },
        select: { id: true, stockQuantity: true },
      }),
    ).toEqual(
      [
        { id: available.id, stockQuantity: 1 },
        { id: unavailable.id, stockQuantity: 0 },
      ].sort((left, right) => left.id.localeCompare(right.id)),
    );
    expect(
      await prisma.order.count({
        where: {
          items: {
            some: { productId: { in: [available.id, unavailable.id] } },
          },
        },
      }),
    ).toBe(0);
    expect(
      await prisma.inventoryMovement.count({
        where: { productId: { in: [available.id, unavailable.id] } },
      }),
    ).toBe(0);
    expect(
      await prisma.inventoryReservation.count({
        where: {
          items: {
            some: { productId: { in: [available.id, unavailable.id] } },
          },
        },
      }),
    ).toBe(0);
  });

  async function createGuestOrder() {
    const agent = request.agent(app.getHttpServer());
    const added = await agent
      .post("/store/cart/items")
      .send({ productId, quantity: 1 })
      .expect(201);
    const guestCookie = (added.headers["set-cookie"] as unknown as string[]).find((cookie) =>
      cookie.startsWith("guest_token="),
    );
    expect(guestCookie).toBeDefined();
    const guestToken = guestCookie!.split(";")[0].slice("guest_token=".length);
    const checkout = await agent
      .post("/store/orders")
      .send({ ...orderPayload(), guestEmail: "guest@example.test", guestPhone: "3001234567" })
      .expect(201);
    return { agent, reference: checkout.body.reference as string, guestToken };
  }

  async function login(agent: ReturnType<typeof request.agent>, email: string) {
    await agent.post("/auth/login").send({ email, password }).expect(201);
  }

  async function holdProductRowLock(productToLock: string) {
    const blocker = new PrismaClient();
    await blocker.$connect();
    let releaseGate!: () => void;
    let markLocked!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    const locked = new Promise<void>((resolve) => {
      markLocked = resolve;
    });
    const transaction = blocker.$transaction(
      async (tx) => {
        await tx.$queryRaw`
          SELECT id FROM "Product" WHERE id = ${productToLock} FOR UPDATE
        `;
        markLocked();
        await gate;
      },
      { timeout: 30_000 },
    );
    await locked;

    return async () => {
      releaseGate();
      try {
        await transaction;
      } finally {
        await blocker.$disconnect();
      }
    };
  }

  async function waitForBlockedProductMutation() {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const [activity] = await prisma.$queryRaw<Array<{ waiting: boolean }>>`
        SELECT EXISTS (
          SELECT 1
          FROM pg_stat_activity
          WHERE datname = current_database()
            AND pid <> pg_backend_pid()
            AND wait_event_type = 'Lock'
            AND query ILIKE '%Product%'
        ) AS waiting
      `;
      if (activity.waiting) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error("Checkout did not reach the blocked inventory mutation");
  }

  function orderPayload() {
    return {
      shippingZoneId,
      shippingAddress: {
        fullName: "Order Test",
        phone: "3001234567",
        address: "Calle 10 # 20-30",
        city: "Medellín",
      },
    };
  }
});
