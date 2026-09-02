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
    status: "APPROVED" | "DECLINED",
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
    const startStock = product.stockQuantity;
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

    // Concurrent duplicate deliveries must share one atomic claim.
    await Promise.all([
      postWompiEvent(approved).expect(201),
      postWompiEvent(approved).expect(201),
    ]);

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
  });

  it("releases a checkout reservation exactly once when Wompi declines", async () => {
    const product = await prisma.product.findFirstOrThrow({
      where: { status: "published" },
    });
    const startStock = product.stockQuantity;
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
    ).toMatchObject({ status: "cancelled" });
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
        where: { orderId, type: "release" },
      }),
    ).toBe(1);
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
