import { Prisma } from "@prisma/client";
import { MODULE_METADATA } from "@nestjs/common/constants";
import { OrderInventoryService } from "./order-inventory.service";
import { OrderLockService } from "./order-lock.service";
import { OrdersModule } from "./orders.module";

describe("OrderLockService", () => {
  it("acquires the PostgreSQL transaction lock for the order namespace and id", async () => {
    const queryRaw = jest.fn().mockResolvedValue([{ acquired: 1 }]);
    const tx = {
      $queryRaw: queryRaw,
    } as unknown as Prisma.TransactionClient;

    await new OrderLockService().lock(tx, "order-42");

    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(queryRaw).toHaveBeenCalledWith(
      [
        "\n      WITH order_lock AS (\n        SELECT pg_advisory_xact_lock(hashtext('order'), hashtext(",
        "))\n      )\n      SELECT 1::int AS \"acquired\" FROM order_lock\n    ",
      ],
      "order-42",
    );
  });

  it("registers and exports both transaction primitives from OrdersModule", () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      OrdersModule,
    );
    const exports = Reflect.getMetadata(MODULE_METADATA.EXPORTS, OrdersModule);

    expect(providers).toEqual(
      expect.arrayContaining([OrderLockService, OrderInventoryService]),
    );
    expect(exports).toEqual(
      expect.arrayContaining([OrderLockService, OrderInventoryService]),
    );
  });
});
