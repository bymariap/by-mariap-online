import { INestApplication, ValidationPipe } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { OrderStatus, PrismaClient } from "@prisma/client";
import bcrypt from "bcrypt";
import cookieParser from "cookie-parser";
import request from "supertest";
import { AppModule } from "../src/app.module";
import { computeEventSignature } from "../src/modules/payments/wompi.crypto";
import {
  WompiClient,
  WompiTransaction,
} from "../src/modules/payments/wompi.client";
import { startTestDb } from "./helpers/db";

describe("Order admin authorization and state ownership E2E", () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let stopDb: () => Promise<void>;
  let readerEmail: string;
  let writerEmail: string;
  let wildcardEmail: string;
  let unprivilegedEmail: string;
  const providerTransactions = new Map<string, WompiTransaction>();
  const password = "test-password-123";
  let orderSequence = 0;

  beforeAll(async () => {
    const db = await startTestDb();
    stopDb = db.stop;
    process.env.JWT_ACCESS_SECRET = "orders-admin-access";
    process.env.JWT_REFRESH_SECRET = "orders-admin-refresh";
    process.env.WOMPI_EVENT_SECRET = "orders-admin-event-secret";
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

  it("lets signed Wompi webhooks alone move pending orders to paid or cancelled", async () => {
    const paid = await createOrder("pending");
    await sendWompiEvent(paid.reference, "APPROVED");
    expect((await prisma.order.findUniqueOrThrow({ where: { id: paid.id } })).status).toBe("paid");

    const cancelled = await createOrder("pending");
    await sendWompiEvent(cancelled.reference, "DECLINED");
    expect((await prisma.order.findUniqueOrThrow({ where: { id: cancelled.id } })).status).toBe("cancelled");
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
    return prisma.order.create({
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
        payment: {
          create: {
            provider: "wompi",
            status: "pending",
            amount: 10000,
            currency: "COP",
            rawPayload,
          },
        },
      },
    });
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
      .set("X-Event-Checksum", checksum)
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
