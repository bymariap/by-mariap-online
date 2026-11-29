import { INestApplication, ValidationPipe } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcrypt";
import cookieParser from "cookie-parser";
import request from "supertest";
import { AppModule } from "../src/app.module";
import { startTestDb } from "./helpers/db";

describe("Product stock optimistic concurrency E2E", () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let stopDb: () => Promise<void>;
  let admin: ReturnType<typeof request.agent>;
  const email = "stock-admin@example.test";
  const password = "test-password-123";

  beforeAll(async () => {
    const db = await startTestDb();
    stopDb = db.stop;
    process.env.JWT_ACCESS_SECRET = "products-stock-access";
    process.env.JWT_REFRESH_SECRET = "products-stock-refresh";
    process.env.R2_ENDPOINT = "http://127.0.0.1:9000";
    process.env.R2_ACCESS_KEY_ID = "test-access-key";
    process.env.R2_SECRET_ACCESS_KEY = "test-secret-key";
    process.env.R2_BUCKET = "test-bucket";
    process.env.R2_PUBLIC_BASE_URL = "http://127.0.0.1:9000/test-bucket";
    process.env.COOKIE_DOMAIN = "";

    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();

    prisma = new PrismaClient();
    const role = await prisma.role.create({
      data: {
        name: "stock-writer",
        permissions: {
          create: ["products:read", "products:write"].map((key) => ({
            permission: { connectOrCreate: { where: { key }, create: { key } } },
          })),
        },
      },
    });
    await prisma.user.create({
      data: { email, fullName: "Stock Admin", passwordHash: await bcrypt.hash(password, 10), roleId: role.id },
    });
    admin = request.agent(app.getHttpServer());
    await admin.post("/auth/login").send({ email, password }).expect(201);
  }, 180_000);

  afterAll(async () => {
    await prisma?.$disconnect();
    await app?.close();
    await stopDb?.();
  });

  async function product(stock: number) {
    const key = `p-${Math.random().toString(36).slice(2)}`;
    return prisma.product.create({ data: { name: key, slug: key, priceCop: 100, stockQuantity: stock } });
  }

  it("returns 400 when stockQuantity is sent without expectedStockQuantity", async () => {
    const p = await product(5);
    await admin.patch(`/admin/products/${p.id}`).send({ stockQuantity: 7 }).expect(400);
    expect((await prisma.product.findUnique({ where: { id: p.id } }))!.stockQuantity).toBe(5);
  });

  it("returns 409 STOCK_CHANGED with the current stock and writes nothing when the form was stale", async () => {
    const p = await product(5);
    await prisma.product.update({ where: { id: p.id }, data: { stockQuantity: 3 } }); // checkout reserved 2
    const res = await admin
      .patch(`/admin/products/${p.id}`)
      .send({ stockQuantity: 5, expectedStockQuantity: 5, name: "Renamed" })
      .expect(409);
    expect(res.body).toMatchObject({ code: "STOCK_CHANGED", currentStockQuantity: 3 });
    expect(await prisma.product.findUnique({ where: { id: p.id } })).toMatchObject({ stockQuantity: 3, name: p.name });
    expect(await prisma.inventoryMovement.count({ where: { productId: p.id } })).toBe(0);
  });

  it("applies the adjustment and records the movement when the expected stock matches", async () => {
    const p = await product(5);
    await admin.patch(`/admin/products/${p.id}`).send({ stockQuantity: 9, expectedStockQuantity: 5 }).expect(200);
    expect((await prisma.product.findUnique({ where: { id: p.id } }))!.stockQuantity).toBe(9);
    expect(await prisma.inventoryMovement.findFirst({ where: { productId: p.id } })).toMatchObject({
      type: "manual_adjustment", delta: 4, quantity: 4,
    });
  });

  it("keeps non-stock updates working without expectedStockQuantity", async () => {
    const p = await product(5);
    const res = await admin.patch(`/admin/products/${p.id}`).send({ name: "Only name", priceCop: 250 }).expect(200);
    expect(res.body).toMatchObject({ name: "Only name", priceCop: 250, stockQuantity: 5 });
    expect(await prisma.inventoryMovement.count({ where: { productId: p.id } })).toBe(0);
  });
});
