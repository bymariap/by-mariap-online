import { Module } from "@nestjs/common";
import { OrdersController } from "./orders.controller";
import { OrdersService } from "./orders.service";
import { CartModule } from "../cart/cart.module";
import { ShippingModule } from "../shipping/shipping.module";
import { OrderInventoryService } from "./order-inventory.service";
import { OrderLockService } from "./order-lock.service";
import { OrderExpirationService } from "./order-expiration.service";
import { OrderExpirationJob } from "./order-expiration.job";
import { OrderOperationsMetricsService } from "./order-operations-metrics.service";

@Module({
  imports: [CartModule, ShippingModule],
  controllers: [OrdersController],
  providers: [OrdersService, OrderLockService, OrderInventoryService, OrderExpirationService, OrderExpirationJob, OrderOperationsMetricsService],
  exports: [OrdersService, OrderLockService, OrderInventoryService, OrderOperationsMetricsService],
})
export class OrdersModule {}
