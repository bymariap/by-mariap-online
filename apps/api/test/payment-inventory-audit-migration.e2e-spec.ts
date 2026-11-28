import { execFileSync } from "child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import { GenericContainer, StartedTestContainer } from "testcontainers";

const API_DIR = path.resolve(__dirname, "..");
const PRISMA_CLI = path.join(API_DIR, "node_modules/prisma/build/index.js");
const SOURCE_PRISMA_DIR = path.join(API_DIR, "prisma");
const AUDIT_MIGRATION = "20260905000000_align_payment_inventory_audit_schema";
const CONSUMED_AT_MIGRATION = "20260906000000_fix_preconsumed_reservation_consumed_at";

interface PrismaProject {
  root: string;
  schemaPath: string;
}

describe("payment and inventory audit migration", () => {
  let container: StartedTestContainer;
  let tempRoots: string[] = [];

  beforeEach(async () => {
    container = await new GenericContainer("postgres:16")
      .withEnvironment({ POSTGRES_PASSWORD: "postgres", POSTGRES_DB: "test" })
      .withExposedPorts(5432)
      .start();
  }, 120_000);

  afterEach(async () => {
    await container?.stop();
  });

  afterAll(() => {
    for (const tempRoot of tempRoots) {
      try {
        rmSync(tempRoot, { recursive: true, force: true });
      } catch {
        // Generated Prisma engines can remain locked briefly on Windows. The
        // temp root is outside the repo and safe to let the OS clean later.
      }
    }
  });

  it("applies a fresh database through every migration with final audit names", async () => {
    const project = createPrismaProject(sourceMigrationNames());
    const url = databaseUrl("test");
    migrateDeploy(project.schemaPath, url);
    const client = await generatedClient(project, url);

    try {
      const migrations = await queryRaw<Array<{ migration_name: string }>>(
        client,
        'SELECT "migration_name" FROM "_prisma_migrations" ORDER BY "finished_at", "migration_name"',
      );
      expect(migrations.map((row) => row.migration_name)).toEqual(
        expect.arrayContaining([AUDIT_MIGRATION, CONSUMED_AT_MIGRATION]),
      );
      expect(migrations).toHaveLength(sourceMigrationNames().length);
      await expectFinalSchema(client);
    } finally {
      await client.$disconnect();
    }
  }, 120_000);

  it("upgrades populated seven-migration data without dropping audit evidence or double-moving stock", async () => {
    const legacyProject = createPrismaProject(
      sourceMigrationNames().filter((name) => name < AUDIT_MIGRATION),
    );
    const url = databaseUrl("test");
    migrateDeploy(legacyProject.schemaPath, url);
    const legacyClient = await generatedClient(legacyProject, url);
    await seedLegacyAuditRows(legacyClient);
    const before = await queryRaw<Array<{ stock: number }>>(
      legacyClient,
      'SELECT SUM("stockQuantity")::int AS stock FROM "Product"',
    );
    await legacyClient.$disconnect();

    const finalProject = createPrismaProject(sourceMigrationNames());
    migrateDeploy(finalProject.schemaPath, url);
    const client = await generatedClient(finalProject, url);

    try {
      await expectFinalSchema(client);
      const after = await queryRaw<Array<{ stock: number }>>(
        client,
        'SELECT SUM("stockQuantity")::int AS stock FROM "Product"',
      );
      expect(after[0].stock).toBe(before[0].stock);

      await expect(client.$queryRawUnsafe('SELECT "cancellationReason" FROM "Order" LIMIT 1')).rejects.toThrow();
      await expect(client.$queryRawUnsafe('SELECT "cancelledById" FROM "Order" LIMIT 1')).rejects.toThrow();
      await expect(client.$queryRawUnsafe('SELECT "actorId" FROM "PaymentRefund" LIMIT 1')).rejects.toThrow();
      await expect(client.$queryRawUnsafe('SELECT "createdAt" FROM "PaymentRefund" LIMIT 1')).rejects.toThrow();

      const [order] = await queryRaw<Array<{
        cancellationReasonCode: string;
        cancellationNote: string | null;
        cancelledByUserId: string | null;
      }>>(
        client,
        'SELECT "cancellationReasonCode", "cancellationNote", "cancelledByUserId" FROM "Order" WHERE id = \'order-admin-cancelled\'',
      );
      expect(order).toEqual({
        cancellationReasonCode: "other",
        cancellationNote: "Needs manual note",
        cancelledByUserId: "admin-1",
      });

      const reservations = await queryRaw<Array<{
        id: string;
        consumedAt: Date | null;
        releasedAt: Date | null;
        returnedAt: Date | null;
        releaseReason: string | null;
      }>>(
        client,
        'SELECT id, "consumedAt", "releasedAt", "returnedAt", "releaseReason" FROM "InventoryReservation" ORDER BY id',
      );
      expect(reservations).toEqual([
        {
          // Acquired already consumed after expiry, later returned: consumption
          // happened at creation, not when the stock came back.
          id: "reservation-acquired-returned",
          consumedAt: new Date("2026-09-01T10:10:00.000Z"),
          releasedAt: null,
          returnedAt: new Date("2026-09-01T11:45:00.000Z"),
          releaseReason: "Administrative cancellation: other",
        },
        {
          id: "reservation-active",
          consumedAt: null,
          releasedAt: null,
          returnedAt: null,
          releaseReason: null,
        },
        {
          // Historical backfill row without consume evidence, later returned.
          id: "reservation-backfill-returned",
          consumedAt: new Date("2026-09-01T10:20:00.000Z"),
          releasedAt: null,
          returnedAt: new Date("2026-09-01T11:50:00.000Z"),
          releaseReason: "Administrative cancellation: other",
        },
        {
          id: "reservation-consumed",
          consumedAt: new Date("2026-09-01T10:00:00.000Z"),
          releasedAt: null,
          returnedAt: null,
          releaseReason: null,
        },
        {
          id: "reservation-released",
          consumedAt: null,
          releasedAt: new Date("2026-09-01T11:00:00.000Z"),
          returnedAt: null,
          releaseReason: "reservation_timeout",
        },
        {
          id: "reservation-returned",
          consumedAt: new Date("2026-09-01T09:30:00.000Z"),
          releasedAt: null,
          returnedAt: new Date("2026-09-01T11:30:00.000Z"),
          releaseReason: "Administrative cancellation: stock_issue",
        },
      ]);

      const movements = await queryRaw<Array<{ type: string; delta: number }>>(
        client,
        'SELECT type::text, delta FROM "InventoryMovement" ORDER BY id',
      );
      expect(movements).toEqual([
        { type: "reservation_created", delta: -2 },
        { type: "reservation_consumed", delta: 0 },
        { type: "reservation_released", delta: 2 },
        { type: "reservation_returned", delta: 2 },
        { type: "manual_adjustment", delta: 3 },
        { type: "reservation_created", delta: -2 },
        { type: "reservation_returned", delta: 2 },
        { type: "reservation_returned", delta: 2 },
      ]);

      const [refund] = await queryRaw<Array<{
        recordedByUserId: string;
        recordedAt: Date;
      }>>(
        client,
        'SELECT "recordedByUserId", "recordedAt" FROM "PaymentRefund" WHERE id = \'refund-1\'',
      );
      expect(refund).toEqual({
        recordedByUserId: "admin-1",
        recordedAt: new Date("2026-09-01T12:00:00.000Z"),
      });
    } finally {
      await client.$disconnect();
    }
  }, 120_000);

  function createPrismaProject(migrationNames: string[]): PrismaProject {
    const root = mkdtempSync(path.join(tmpdir(), "bymariap-audit-migration-"));
    tempRoots.push(root);
    const prismaDir = path.join(root, "prisma");
    const migrationsDir = path.join(prismaDir, "migrations");
    mkdirSync(migrationsDir, { recursive: true });
    cpSync(
      path.join(SOURCE_PRISMA_DIR, "migrations", "migration_lock.toml"),
      path.join(migrationsDir, "migration_lock.toml"),
    );
    for (const migrationName of migrationNames) {
      copyMigrationIntoProject({ root, schemaPath: "" }, migrationName);
    }
    const sourceSchema = readFileSync(path.join(SOURCE_PRISMA_DIR, "schema.prisma"), "utf8");
    const schema = sourceSchema.replace(
      'provider = "prisma-client-js"',
      'provider = "prisma-client-js"\n  output = "./client"',
    );
    const schemaPath = path.join(prismaDir, "schema.prisma");
    mkdirSync(prismaDir, { recursive: true });
    writeFileSync(schemaPath, schema);
    return { root, schemaPath };
  }

  function copyMigrationIntoProject(project: PrismaProject, migrationName: string) {
    const source = path.join(SOURCE_PRISMA_DIR, "migrations", migrationName);
    if (!existsSync(source)) throw new Error(`Missing expected migration ${migrationName}`);
    cpSync(source, path.join(project.root, "prisma", "migrations", migrationName), {
      recursive: true,
    });
  }

  function sourceMigrationNames() {
    return readdirSync(path.join(SOURCE_PRISMA_DIR, "migrations"), { withFileTypes: true })
      .filter((entry: any) => entry.isDirectory())
      .map((entry: any) => entry.name)
      .sort();
  }

  function databaseUrl(databaseName: string) {
    return `postgresql://postgres:postgres@${container.getHost()}:${container.getMappedPort(5432)}/${databaseName}?schema=public`;
  }
});

function migrateDeploy(schemaPath: string, databaseUrl: string) {
  execFileSync(process.execPath, [PRISMA_CLI, "migrate", "deploy", "--schema", schemaPath], {
    cwd: API_DIR,
    env: { ...process.env, DATABASE_URL: databaseUrl },
    stdio: "pipe",
  });
}

async function generatedClient(project: PrismaProject, databaseUrl: string): Promise<any> {
  execFileSync(process.execPath, [PRISMA_CLI, "generate", "--schema", project.schemaPath], {
    cwd: API_DIR,
    env: { ...process.env, DATABASE_URL: databaseUrl },
    stdio: "pipe",
  });
  const { PrismaClient } = require(path.join(project.root, "prisma", "client"));
  return new PrismaClient({ datasources: { db: { url: databaseUrl } } });
}

function queryRaw<T>(client: { $queryRawUnsafe: (query: string) => Promise<T> }, query: string) {
  return client.$queryRawUnsafe(query);
}

async function expectFinalSchema(client: any) {
  const columns = await queryRaw<Array<{ table_name: string; column_name: string }>>(
    client,
    `
      SELECT table_name, column_name
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name IN ('Order', 'InventoryReservation', 'PaymentRefund')
      ORDER BY table_name, column_name
    `,
  );
  const columnSet = new Set(columns.map((row) => `${row.table_name}.${row.column_name}`));
  for (const column of [
    "Order.cancellationReasonCode",
    "Order.cancellationNote",
    "Order.cancelledByUserId",
    "InventoryReservation.consumedAt",
    "InventoryReservation.releasedAt",
    "InventoryReservation.returnedAt",
    "InventoryReservation.releaseReason",
    "PaymentRefund.recordedByUserId",
    "PaymentRefund.recordedAt",
  ]) {
    expect(columnSet.has(column)).toBe(true);
  }
  for (const column of [
    "Order.cancellationReason",
    "Order.cancelledById",
    "PaymentRefund.actorId",
    "PaymentRefund.createdAt",
  ]) {
    expect(columnSet.has(column)).toBe(false);
  }

  const enumValues = await queryRaw<Array<{ enumlabel: string }>>(
    client,
    `
      SELECT enumlabel
      FROM pg_enum
      WHERE enumtypid = '"InventoryMovementType"'::regtype
      ORDER BY enumsortorder
    `,
  );
  expect(enumValues.map((row) => row.enumlabel)).toEqual([
    "reservation_created",
    "reservation_consumed",
    "reservation_released",
    "reservation_returned",
    "manual_adjustment",
  ]);
}

async function seedLegacyAuditRows(client: any) {
  const statements = `
    INSERT INTO "Role" ("id", "name", "updatedAt")
    VALUES ('role-1', 'admin', '2026-09-01T00:00:00.000Z');

    INSERT INTO "User" ("id", "email", "passwordHash", "fullName", "roleId", "updatedAt")
    VALUES ('admin-1', 'admin@example.test', 'unused', 'Admin', 'role-1', '2026-09-01T00:00:00.000Z');

    INSERT INTO "Product" ("id", "name", "slug", "priceCop", "stockQuantity", "status", "updatedAt")
    VALUES
      ('product-1', 'Serum', 'serum', 100, 7, 'published', '2026-09-01T00:00:00.000Z'),
      ('product-2', 'Oil', 'oil', 200, 5, 'published', '2026-09-01T00:00:00.000Z');

    INSERT INTO "Order" ("id", "reference", "subtotal", "shippingCost", "total", "status", "shippingAddress", "shippingMethod", "createdAt", "updatedAt", "cancellationSource", "cancellationReason", "cancelledAt", "cancelledById")
    VALUES
      ('order-active', 'BMR-ACTIVE', 200, 0, 200, 'pending', '{"fullName":"A","phone":"300","address":"Calle 1","city":"Medellin"}', 'delivery', '2026-09-01T08:00:00.000Z', '2026-09-01T08:00:00.000Z', NULL, NULL, NULL, NULL),
      ('order-consumed', 'BMR-CONSUMED', 200, 0, 200, 'paid', '{"fullName":"B","phone":"300","address":"Calle 1","city":"Medellin"}', 'delivery', '2026-09-01T08:30:00.000Z', '2026-09-01T10:00:00.000Z', NULL, NULL, NULL, NULL),
      ('order-released', 'BMR-RELEASED', 200, 0, 200, 'expired', '{"fullName":"C","phone":"300","address":"Calle 1","city":"Medellin"}', 'delivery', '2026-09-01T09:00:00.000Z', '2026-09-01T11:00:00.000Z', NULL, NULL, NULL, NULL),
      ('order-returned', 'BMR-RETURNED', 200, 0, 200, 'cancelled', '{"fullName":"D","phone":"300","address":"Calle 1","city":"Medellin"}', 'delivery', '2026-09-01T09:30:00.000Z', '2026-09-01T11:30:00.000Z', 'admin', 'stock_issue', '2026-09-01T11:30:00.000Z', 'admin-1'),
      ('order-acquired-returned', 'BMR-ACQUIRED', 200, 0, 200, 'cancelled', '{"fullName":"F","phone":"300","address":"Calle 1","city":"Medellin"}', 'delivery', '2026-09-01T09:40:00.000Z', '2026-09-01T11:45:00.000Z', 'admin', 'other', '2026-09-01T11:45:00.000Z', 'admin-1'),
      ('order-backfill-returned', 'BMR-BACKFILL', 200, 0, 200, 'cancelled', '{"fullName":"G","phone":"300","address":"Calle 1","city":"Medellin"}', 'delivery', '2026-08-20T09:00:00.000Z', '2026-09-01T11:50:00.000Z', 'admin', 'other', '2026-09-01T11:50:00.000Z', 'admin-1'),
      ('order-admin-cancelled', 'BMR-CANCELLED', 200, 0, 200, 'cancelled', '{"fullName":"E","phone":"300","address":"Calle 1","city":"Medellin"}', 'delivery', '2026-09-01T10:30:00.000Z', '2026-09-01T12:00:00.000Z', 'admin', 'other', '2026-09-01T12:00:00.000Z', 'admin-1');

    INSERT INTO "OrderItem" ("id", "orderId", "productId", "nameSnapshot", "quantity", "unitPriceSnapshot")
    VALUES
      ('item-active', 'order-active', 'product-1', 'Serum', 2, 100),
      ('item-consumed', 'order-consumed', 'product-1', 'Serum', 2, 100),
      ('item-released', 'order-released', 'product-1', 'Serum', 2, 100),
      ('item-returned', 'order-returned', 'product-1', 'Serum', 2, 100),
      ('item-cancelled', 'order-admin-cancelled', 'product-2', 'Oil', 1, 200),
      ('item-acquired-returned', 'order-acquired-returned', 'product-1', 'Serum', 2, 100),
      ('item-backfill-returned', 'order-backfill-returned', 'product-1', 'Serum', 2, 100);

    INSERT INTO "Payment" ("id", "orderId", "provider", "status", "amount", "currency", "updatedAt")
    VALUES
      ('payment-active', 'order-active', 'wompi', 'pending', 200, 'COP', '2026-09-01T08:00:00.000Z'),
      ('payment-consumed', 'order-consumed', 'wompi', 'approved', 200, 'COP', '2026-09-01T10:00:00.000Z'),
      ('payment-released', 'order-released', 'wompi', 'expired', 200, 'COP', '2026-09-01T11:00:00.000Z'),
      ('payment-returned', 'order-returned', 'wompi', 'refund_pending', 200, 'COP', '2026-09-01T11:30:00.000Z'),
      ('payment-cancelled', 'order-admin-cancelled', 'wompi', 'refunded', 200, 'COP', '2026-09-01T12:00:00.000Z'),
      ('payment-acquired-returned', 'order-acquired-returned', 'wompi', 'refund_pending', 200, 'COP', '2026-09-01T11:45:00.000Z'),
      ('payment-backfill-returned', 'order-backfill-returned', 'wompi', 'refund_pending', 200, 'COP', '2026-09-01T11:50:00.000Z');

    INSERT INTO "InventoryReservation" ("id", "orderId", "status", "expiresAt", "createdAt", "updatedAt")
    VALUES
      ('reservation-active', 'order-active', 'active', '2026-09-01T08:30:00.000Z', '2026-09-01T08:00:00.000Z', '2026-09-01T08:00:00.000Z'),
      ('reservation-consumed', 'order-consumed', 'consumed', NULL, '2026-09-01T08:30:00.000Z', '2026-09-01T10:05:00.000Z'),
      ('reservation-released', 'order-released', 'released', NULL, '2026-09-01T09:00:00.000Z', '2026-09-01T11:00:00.000Z'),
      ('reservation-returned', 'order-returned', 'returned', NULL, '2026-09-01T09:30:00.000Z', '2026-09-01T11:30:00.000Z'),
      ('reservation-acquired-returned', 'order-acquired-returned', 'returned', NULL, '2026-09-01T10:10:00.000Z', '2026-09-01T11:45:00.000Z'),
      ('reservation-backfill-returned', 'order-backfill-returned', 'returned', NULL, '2026-09-01T10:20:00.000Z', '2026-09-01T11:50:00.000Z');

    INSERT INTO "InventoryReservationItem" ("id", "reservationId", "orderItemId", "productId", "quantity")
    VALUES
      ('reservation-item-active', 'reservation-active', 'item-active', 'product-1', 2),
      ('reservation-item-consumed', 'reservation-consumed', 'item-consumed', 'product-1', 2),
      ('reservation-item-released', 'reservation-released', 'item-released', 'product-1', 2),
      ('reservation-item-returned', 'reservation-returned', 'item-returned', 'product-1', 2),
      ('reservation-item-acquired-returned', 'reservation-acquired-returned', 'item-acquired-returned', 'product-1', 2),
      ('reservation-item-backfill-returned', 'reservation-backfill-returned', 'item-backfill-returned', 'product-1', 2);

    INSERT INTO "InventoryMovement" ("id", "productId", "orderId", "orderItemId", "reservationId", "type", "quantity", "delta", "idempotencyKey", "actorId", "reason", "createdAt")
    VALUES
      ('movement-1', 'product-1', 'order-active', 'item-active', 'reservation-active', 'reserve', 2, -2, 'movement-key-1', NULL, 'Stock reserved', '2026-09-01T08:00:00.000Z'),
      ('movement-2', 'product-1', 'order-consumed', 'item-consumed', 'reservation-consumed', 'consume', 2, 0, 'movement-key-2', NULL, 'Stock consumed', '2026-09-01T10:00:00.000Z'),
      ('movement-3', 'product-1', 'order-released', 'item-released', 'reservation-released', 'release', 2, 2, 'movement-key-3', NULL, 'reservation_timeout', '2026-09-01T11:00:00.000Z'),
      ('movement-4', 'product-1', 'order-returned', 'item-returned', 'reservation-returned', 'return', 2, 2, 'movement-key-4', 'admin-1', 'Administrative cancellation: stock_issue', '2026-09-01T11:30:00.000Z'),
      ('movement-5', 'product-2', NULL, NULL, NULL, 'manual_adjustment', 3, 3, 'movement-key-5', 'admin-1', 'Admin product stock adjustment', '2026-09-01T12:30:00.000Z'),
      ('movement-6', 'product-1', 'order-acquired-returned', 'item-acquired-returned', 'reservation-acquired-returned', 'reserve', 2, -2, 'movement-key-6', NULL, 'Stock acquired for consumed order', '2026-09-01T10:10:00.000Z'),
      ('movement-7', 'product-1', 'order-acquired-returned', 'item-acquired-returned', 'reservation-acquired-returned', 'return', 2, 2, 'movement-key-7', 'admin-1', 'Administrative cancellation: other', '2026-09-01T11:45:00.000Z'),
      ('movement-8', 'product-1', 'order-backfill-returned', 'item-backfill-returned', 'reservation-backfill-returned', 'return', 2, 2, 'movement-key-8', 'admin-1', 'Administrative cancellation: other', '2026-09-01T11:50:00.000Z');

    INSERT INTO "OrderEvent" ("id", "orderId", "idempotencyKey", "previousStatus", "nextStatus", "type", "actorId", "metadata", "createdAt")
    VALUES
      ('event-released', 'order-released', 'event-key-2', 'pending', 'expired', 'inventory.released', NULL, '{"reservationId":"reservation-released","reason":"reservation_timeout"}', '2026-09-01T11:00:00.000Z'),
      ('event-returned-consumed', 'order-returned', 'event-key-3', 'pending', 'paid', 'inventory.consumed', NULL, '{"reservationId":"reservation-returned"}', '2026-09-01T09:30:00.000Z'),
      ('event-returned', 'order-returned', 'event-key-4', 'paid', 'cancelled', 'inventory.returned', 'admin-1', '{"reservationId":"reservation-returned","reason":"Administrative cancellation: stock_issue"}', '2026-09-01T11:30:00.000Z'),
      ('event-cancelled', 'order-admin-cancelled', 'event-key-5', 'paid', 'cancelled', 'order.cancelled', 'admin-1', '{"source":"admin","reasonCode":"other","note":"Needs manual note"}', '2026-09-01T12:00:00.000Z'),
      ('event-acquired', 'order-acquired-returned', 'event-key-6', NULL, NULL, 'inventory.acquired', NULL, '{"reservationId":"reservation-acquired-returned"}', '2026-09-01T10:10:00.000Z'),
      ('event-acquired-returned', 'order-acquired-returned', 'event-key-7', 'paid', 'cancelled', 'inventory.returned', 'admin-1', '{"reservationId":"reservation-acquired-returned","reason":"Administrative cancellation: other"}', '2026-09-01T11:45:00.000Z'),
      ('event-backfilled', 'order-backfill-returned', 'event-key-8', 'paid', 'paid', 'inventory.backfilled', NULL, '{"classification":"consumed","historical":true}', '2026-09-01T10:20:00.000Z'),
      ('event-backfill-returned', 'order-backfill-returned', 'event-key-9', 'paid', 'cancelled', 'inventory.returned', 'admin-1', '{"reservationId":"reservation-backfill-returned","reason":"Administrative cancellation: other"}', '2026-09-01T11:50:00.000Z');

    INSERT INTO "PaymentRefund" ("id", "paymentId", "reference", "note", "actorId", "createdAt")
    VALUES ('refund-1', 'payment-cancelled', 'BANK-1', 'Portal confirmation', 'admin-1', '2026-09-01T12:00:00.000Z');
  `;
  for (const statement of statements.split(/;\s*(?:\r?\n|$)/).map((sql) => sql.trim()).filter(Boolean)) {
    await client.$executeRawUnsafe(statement);
  }
}
