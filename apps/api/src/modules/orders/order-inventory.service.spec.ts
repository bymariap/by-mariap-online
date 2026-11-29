import {
  InventoryMovement,
  InventoryReservation,
  InventoryReservationItem,
  OrderEvent,
  OrderItem,
  Prisma,
  Product,
} from "@prisma/client";
import { OrderInventoryError } from "./order-errors";
import {
  InventoryAllocationItem,
  OrderInventoryService,
} from "./order-inventory.service";

const NOW = new Date("2026-09-01T12:00:00.000Z");
const EXPIRES_AT = new Date("2026-09-01T12:30:00.000Z");

type ReservationWithItems = InventoryReservation & {
  items: InventoryReservationItem[];
  consumedAt: Date | null;
  releasedAt: Date | null;
  returnedAt: Date | null;
  releaseReason: string | null;
};

interface InventoryState {
  products: Product[];
  orderItems: OrderItem[];
  reservations: ReservationWithItems[];
  movements: InventoryMovement[];
  events: OrderEvent[];
}

interface HarnessOptions {
  beforeProductUpdate?: (
    productId: string,
    state: InventoryState,
  ) => void;
}

function product(id: string, name: string, stockQuantity: number): Product {
  return {
    id,
    name,
    slug: id,
    description: null,
    priceCop: 50_000,
    stockQuantity,
    imageUrls: [],
    status: "published",
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function orderItem(
  id: string,
  productId: string,
  quantity: number,
): OrderItem {
  return {
    id,
    orderId: "order-1",
    productId,
    nameSnapshot: `Snapshot ${productId}`,
    quantity,
    unitPriceSnapshot: 50_000,
  };
}

function allocation(
  orderItemId: string,
  productId: string,
  quantity: number,
): InventoryAllocationItem {
  return { orderItemId, productId, quantity };
}

function createHarness(
  products: Product[],
  orderItems: OrderItem[],
  options: HarnessOptions = {},
) {
  let state: InventoryState = {
    products: structuredClone(products),
    orderItems: structuredClone(orderItems),
    reservations: [],
    movements: [],
    events: [],
  };
  const productUpdateOrder: string[] = [];
  let nextId = 1;

  const buildTransaction = (working: InventoryState) => {
    const tx = {
      product: {
        findMany: jest.fn(async ({ where }: any) =>
          working.products
            .filter((row) => where.id.in.includes(row.id))
            .map((row) => structuredClone(row)),
        ),
        updateMany: jest.fn(async ({ where, data }: any) => {
          const productId = where.id as string;
          productUpdateOrder.push(productId);
          options.beforeProductUpdate?.(productId, working);
          const row = working.products.find((item) => item.id === productId);
          if (!row) return { count: 0 };
          if (
            where.stockQuantity?.gte !== undefined &&
            row.stockQuantity < where.stockQuantity.gte
          ) {
            return { count: 0 };
          }
          if (data.stockQuantity.decrement !== undefined) {
            row.stockQuantity -= data.stockQuantity.decrement;
          }
          if (data.stockQuantity.increment !== undefined) {
            row.stockQuantity += data.stockQuantity.increment;
          }
          return { count: 1 };
        }),
      },
      inventoryReservation: {
        create: jest.fn(async ({ data }: any) => {
          const reservation: ReservationWithItems = {
            id: `reservation-${nextId++}`,
            orderId: data.orderId,
            status: data.status,
            expiresAt: data.expiresAt ?? null,
            consumedAt: data.consumedAt ?? null,
            releasedAt: data.releasedAt ?? null,
            returnedAt: data.returnedAt ?? null,
            releaseReason: data.releaseReason ?? null,
            createdAt: NOW,
            updatedAt: NOW,
            items: [],
          };
          const creates = Array.isArray(data.items.create)
            ? data.items.create
            : [data.items.create];
          reservation.items = creates.map(
            (item: any, index: number): InventoryReservationItem => ({
              id: `${reservation.id}-item-${index + 1}`,
              reservationId: reservation.id,
              orderItemId: item.orderItemId,
              productId: item.productId,
              quantity: item.quantity,
            }),
          );
          working.reservations.push(reservation);
          return structuredClone(reservation);
        }),
        findFirst: jest.fn(async ({ where }: any) => {
          const statuses = Array.isArray(where.status?.in)
            ? where.status.in
            : [where.status];
          const row = [...working.reservations]
            .reverse()
            .find(
              (item) =>
                item.orderId === where.orderId &&
                (where.status === undefined || statuses.includes(item.status)),
            );
          return row ? structuredClone(row) : null;
        }),
        updateMany: jest.fn(async ({ where, data }: any) => {
          const row = working.reservations.find(
            (item) => item.id === where.id && item.status === where.status,
          );
          if (!row) return { count: 0 };
          row.status = data.status;
          if (data.expiresAt !== undefined) row.expiresAt = data.expiresAt;
          if (data.consumedAt !== undefined) row.consumedAt = data.consumedAt;
          if (data.releasedAt !== undefined) row.releasedAt = data.releasedAt;
          if (data.returnedAt !== undefined) row.returnedAt = data.returnedAt;
          if (data.releaseReason !== undefined) row.releaseReason = data.releaseReason;
          row.updatedAt = NOW;
          return { count: 1 };
        }),
      },
      inventoryMovement: {
        createMany: jest.fn(async ({ data, skipDuplicates }: any) => {
          let count = 0;
          for (const input of data) {
            if (
              skipDuplicates &&
              working.movements.some(
                (row) => row.idempotencyKey === input.idempotencyKey,
              )
            ) {
              continue;
            }
            working.movements.push({
              id: `movement-${nextId++}`,
              productId: input.productId,
              orderId: input.orderId,
              orderItemId: input.orderItemId ?? null,
              reservationId: input.reservationId ?? null,
              type: input.type,
              quantity: input.quantity,
              delta: input.delta,
              idempotencyKey: input.idempotencyKey,
              actorId: input.actorId ?? null,
              reason: input.reason,
              metadata: input.metadata ?? null,
              createdAt: NOW,
            });
            count += 1;
          }
          return { count };
        }),
      },
      orderEvent: {
        findUnique: jest.fn(async ({ where }: any) => {
          const row = working.events.find(
            (item) => item.idempotencyKey === where.idempotencyKey,
          );
          return row ? structuredClone(row) : null;
        }),
        createMany: jest.fn(async ({ data, skipDuplicates }: any) => {
          const inputs = Array.isArray(data) ? data : [data];
          let count = 0;
          for (const input of inputs) {
            if (
              skipDuplicates &&
              working.events.some(
                (row) => row.idempotencyKey === input.idempotencyKey,
              )
            ) {
              continue;
            }
            working.events.push({
              id: `event-${nextId++}`,
              orderId: input.orderId,
              idempotencyKey: input.idempotencyKey,
              previousStatus: input.previousStatus ?? null,
              nextStatus: input.nextStatus ?? null,
              type: input.type,
              actorId: input.actorId ?? null,
              metadata: input.metadata ?? null,
              createdAt: NOW,
            });
            count += 1;
          }
          return { count };
        }),
      },
    } as unknown as Prisma.TransactionClient;

    return tx;
  };

  return {
    get state() {
      return state;
    },
    productUpdateOrder,
    async transaction<T>(
      operation: (tx: Prisma.TransactionClient) => Promise<T>,
    ): Promise<T> {
      const working = structuredClone(state);
      const result = await operation(buildTransaction(working));
      state = working;
      return result;
    },
  };
}

async function captureInventoryError(
  operation: Promise<unknown>,
): Promise<OrderInventoryError> {
  try {
    await operation;
  } catch (error) {
    expect(error).toBeInstanceOf(OrderInventoryError);
    return error as OrderInventoryError;
  }
  throw new Error("Expected inventory operation to fail");
}

describe("OrderInventoryService", () => {
  const service = new OrderInventoryService();

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("reserves every line and decrements sellable stock", async () => {
    const harness = createHarness(
      [product("product-b", "Body Oil", 4), product("product-a", "Serum", 5)],
      [orderItem("line-b", "product-b", 2), orderItem("line-a", "product-a", 3)],
    );

    await harness.transaction((tx) =>
      service.reserve(
        tx,
        "order-1",
        [allocation("line-b", "product-b", 2), allocation("line-a", "product-a", 3)],
        EXPIRES_AT,
      ),
    );

    expect(harness.state.products).toEqual([
      product("product-b", "Body Oil", 2),
      product("product-a", "Serum", 2),
    ]);
    expect(harness.state.reservations).toHaveLength(1);
    expect(harness.state.reservations[0]).toMatchObject({
      orderId: "order-1",
      status: "active",
      expiresAt: EXPIRES_AT,
      consumedAt: null,
      releasedAt: null,
      returnedAt: null,
      releaseReason: null,
      items: [
        { orderItemId: "line-a", productId: "product-a", quantity: 3 },
        { orderItemId: "line-b", productId: "product-b", quantity: 2 },
      ],
    });
    expect(harness.state.movements).toMatchObject([
      { productId: "product-a", type: "reservation_created", quantity: 3, delta: -3 },
      { productId: "product-b", type: "reservation_created", quantity: 2, delta: -2 },
    ]);
  });

  it("reports every shortage before mutating anything", async () => {
    const harness = createHarness(
      [product("product-a", "Serum", 1), product("product-b", "Body Oil", 0)],
      [
        orderItem("line-a", "product-a", 3),
        orderItem("line-b", "product-b", 2),
        orderItem("line-c", "product-c", 1),
      ],
    );

    const error = await captureInventoryError(
      harness.transaction((tx) =>
        service.reserve(
          tx,
          "order-1",
          [
            allocation("line-c", "product-c", 1),
            allocation("line-b", "product-b", 2),
            allocation("line-a", "product-a", 3),
          ],
          EXPIRES_AT,
        ),
      ),
    );

    expect(error.getStatus()).toBe(409);
    expect(error.getResponse()).toEqual({
      code: "OUT_OF_STOCK",
      message: "Insufficient stock for one or more products",
      details: {
        shortages: [
          {
            productId: "product-a",
            productName: "Serum",
            required: 3,
            available: 1,
            missing: 2,
          },
          {
            productId: "product-b",
            productName: "Body Oil",
            required: 2,
            available: 0,
            missing: 2,
          },
          {
            productId: "product-c",
            productName: "product-c",
            required: 1,
            available: 0,
            missing: 1,
          },
        ],
      },
    });
    expect(harness.state.products.map((row) => row.stockQuantity)).toEqual([
      1, 0,
    ]);
    expect(harness.state.reservations).toHaveLength(0);
    expect(harness.state.movements).toHaveLength(0);
    expect(harness.state.events).toHaveLength(0);
  });

  it("relies on the outer transaction to roll back an earlier decrement after a race", async () => {
    let raced = false;
    const harness = createHarness(
      [product("product-a", "Serum", 2), product("product-b", "Body Oil", 5)],
      [orderItem("line-a", "product-a", 2), orderItem("line-b", "product-b", 2)],
      {
        beforeProductUpdate(productId, state) {
          if (productId === "product-b" && !raced) {
            raced = true;
            state.products.find((row) => row.id === productId)!.stockQuantity = 0;
          }
        },
      },
    );

    const error = await captureInventoryError(
      harness.transaction((tx) =>
        service.reserve(
          tx,
          "order-1",
          [allocation("line-a", "product-a", 2), allocation("line-b", "product-b", 2)],
          EXPIRES_AT,
        ),
      ),
    );

    expect(error.getResponse()).toMatchObject({
      code: "OUT_OF_STOCK",
      details: {
        shortages: [
          {
            productId: "product-b",
            productName: "Body Oil",
            required: 2,
            available: 0,
            missing: 2,
          },
        ],
      },
    });
    expect(harness.state.products.map((row) => row.stockQuantity)).toEqual([
      2, 5,
    ]);
    expect(harness.state.reservations).toHaveLength(0);
  });

  it("processes product updates in stable productId order", async () => {
    const harness = createHarness(
      [product("product-b", "Body Oil", 5), product("product-a", "Serum", 5)],
      [orderItem("line-b", "product-b", 1), orderItem("line-a", "product-a", 1)],
    );

    await harness.transaction((tx) =>
      service.reserve(
        tx,
        "order-1",
        [allocation("line-b", "product-b", 1), allocation("line-a", "product-a", 1)],
        EXPIRES_AT,
      ),
    );

    expect(harness.productUpdateOrder).toEqual(["product-a", "product-b"]);
  });

  it("consumes an active reservation with zero-delta movements and no stock decrement", async () => {
    const harness = createHarness(
      [product("product-a", "Serum", 5), product("product-b", "Body Oil", 4)],
      [orderItem("line-a", "product-a", 2), orderItem("line-b", "product-b", 1)],
    );
    const items = [
      allocation("line-b", "product-b", 1),
      allocation("line-a", "product-a", 2),
    ];
    await harness.transaction((tx) =>
      service.reserve(tx, "order-1", items, EXPIRES_AT),
    );
    const stockAfterReserve = harness.state.products.map(
      (row) => row.stockQuantity,
    );

    await harness.transaction((tx) =>
      service.consumeActive(tx, "order-1", "payment-approved:tx-1"),
    );

    expect(harness.state.reservations[0]).toMatchObject({
      status: "consumed",
      expiresAt: null,
      consumedAt: NOW,
      releasedAt: null,
      returnedAt: null,
      releaseReason: null,
    });
    expect(harness.state.products.map((row) => row.stockQuantity)).toEqual(
      stockAfterReserve,
    );
    expect(
      harness.state.movements.filter((row) => row.type === "reservation_consumed"),
    ).toMatchObject([
      { productId: "product-a", quantity: 2, delta: 0 },
      { productId: "product-b", quantity: 1, delta: 0 },
    ]);
    expect(harness.state.events).toContainEqual(
      expect.objectContaining({
        type: "inventory.consumed",
        idempotencyKey: "payment-approved:tx-1:event:inventory.consumed",
      }),
    );
  });

  it("releases an active reservation and restores each line only once", async () => {
    const harness = createHarness(
      [product("product-a", "Serum", 5), product("product-b", "Body Oil", 4)],
      [orderItem("line-a", "product-a", 2), orderItem("line-b", "product-b", 1)],
    );
    const items = [
      allocation("line-b", "product-b", 1),
      allocation("line-a", "product-a", 2),
    ];
    await harness.transaction((tx) =>
      service.reserve(tx, "order-1", items, EXPIRES_AT),
    );

    await harness.transaction((tx) =>
      service.releaseActive(
        tx,
        "order-1",
        "Payment window expired",
        "expiry:order-1",
      ),
    );
    const movementCount = harness.state.movements.length;
    await harness.transaction((tx) =>
      service.releaseActive(
        tx,
        "order-1",
        "Second scheduler attempt",
        "expiry:order-1:retry",
      ),
    );

    expect(harness.state.reservations[0].status).toBe("released");
    expect(harness.state.reservations[0]).toMatchObject({
      releasedAt: NOW,
      returnedAt: null,
      releaseReason: "Payment window expired",
    });
    expect(harness.state.products.map((row) => row.stockQuantity)).toEqual([
      5, 4,
    ]);
    expect(harness.state.movements).toHaveLength(movementCount);
    expect(
      harness.state.movements.filter((row) => row.type === "reservation_released"),
    ).toMatchObject([
      { productId: "product-a", quantity: 2, delta: 2 },
      { productId: "product-b", quantity: 1, delta: 1 },
    ]);
  });

  it("returns a consumed reservation and restores each line only once", async () => {
    const harness = createHarness(
      [product("product-a", "Serum", 5), product("product-b", "Body Oil", 4)],
      [orderItem("line-a", "product-a", 2), orderItem("line-b", "product-b", 1)],
    );
    const items = [
      allocation("line-a", "product-a", 2),
      allocation("line-b", "product-b", 1),
    ];
    await harness.transaction((tx) =>
      service.reserve(tx, "order-1", items, EXPIRES_AT),
    );
    await harness.transaction((tx) =>
      service.consumeActive(tx, "order-1", "payment-approved:tx-1"),
    );

    await harness.transaction((tx) =>
      service.returnConsumed(
        tx,
        "order-1",
        "Approved refund",
        "admin-1",
        "refund:tx-1",
      ),
    );
    const movementCount = harness.state.movements.length;
    await harness.transaction((tx) =>
      service.returnConsumed(
        tx,
        "order-1",
        "Duplicate refund callback",
        "admin-1",
        "refund:tx-1:retry",
      ),
    );

    expect(harness.state.reservations[0].status).toBe("returned");
    expect(harness.state.reservations[0]).toMatchObject({
      consumedAt: NOW,
      releasedAt: null,
      returnedAt: NOW,
      releaseReason: "Approved refund",
    });
    expect(harness.state.products.map((row) => row.stockQuantity)).toEqual([
      5, 4,
    ]);
    expect(harness.state.movements).toHaveLength(movementCount);
    expect(
      harness.state.movements.filter((row) => row.type === "reservation_returned"),
    ).toMatchObject([
      { productId: "product-a", delta: 2, actorId: "admin-1" },
      { productId: "product-b", delta: 1, actorId: "admin-1" },
    ]);
  });

  it("acquires stock directly into a consumed reservation without an expiry", async () => {
    const harness = createHarness(
      [product("product-b", "Body Oil", 4), product("product-a", "Serum", 5)],
      [orderItem("line-b", "product-b", 1), orderItem("line-a", "product-a", 2)],
    );

    await harness.transaction((tx) =>
      service.tryAcquireConsumed(
        tx,
        "order-1",
        [allocation("line-b", "product-b", 1), allocation("line-a", "product-a", 2)],
        "delayed-approval:tx-1",
      ),
    );

    expect(harness.state.products.map((row) => row.stockQuantity)).toEqual([
      3, 3,
    ]);
    expect(harness.state.reservations[0]).toMatchObject({
      status: "consumed",
      expiresAt: null,
      consumedAt: NOW,
      releasedAt: null,
      returnedAt: null,
      releaseReason: null,
    });
    expect(harness.state.movements).toMatchObject([
      { productId: "product-a", type: "reservation_created", delta: -2 },
      { productId: "product-b", type: "reservation_created", delta: -1 },
    ]);
  });

  it("reports all immediate-acquisition shortages and leaves no decrement", async () => {
    const harness = createHarness(
      [product("product-a", "Serum", 1), product("product-b", "Body Oil", 0)],
      [orderItem("line-a", "product-a", 2), orderItem("line-b", "product-b", 3)],
    );

    const error = await captureInventoryError(
      harness.transaction((tx) =>
        service.tryAcquireConsumed(
          tx,
          "order-1",
          [allocation("line-b", "product-b", 3), allocation("line-a", "product-a", 2)],
          "delayed-approval:tx-2",
        ),
      ),
    );

    expect(error.getResponse()).toMatchObject({
      code: "OUT_OF_STOCK",
      details: {
        shortages: [
          { productId: "product-a", required: 2, available: 1, missing: 1 },
          { productId: "product-b", required: 3, available: 0, missing: 3 },
        ],
      },
    });
    expect(harness.state.products.map((row) => row.stockQuantity)).toEqual([
      1, 0,
    ]);
    expect(harness.state.reservations).toHaveLength(0);
    expect(harness.state.movements).toHaveLength(0);
  });

  it("uses cause-based idempotency keys to avoid duplicate movements and events", async () => {
    const harness = createHarness(
      [product("product-a", "Serum", 5)],
      [orderItem("line-a", "product-a", 2)],
    );
    const acquire = () =>
      harness.transaction((tx) =>
        service.tryAcquireConsumed(
          tx,
          "order-1",
          [allocation("line-a", "product-a", 2)],
          "delayed-approval:tx-1",
        ),
      );

    await acquire();
    await acquire();

    expect(harness.state.products[0].stockQuantity).toBe(3);
    expect(harness.state.reservations).toHaveLength(1);
    expect(harness.state.movements).toHaveLength(1);
    expect(new Set(harness.state.movements.map((row) => row.idempotencyKey)).size).toBe(1);
    expect(harness.state.events).toHaveLength(1);
    expect(new Set(harness.state.events.map((row) => row.idempotencyKey)).size).toBe(1);
  });
});
