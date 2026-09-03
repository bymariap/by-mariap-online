import { Injectable, Logger } from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import { OrderExpirationService } from "./order-expiration.service";

@Injectable()
export class OrderExpirationJob {
  private readonly logger = new Logger(OrderExpirationJob.name);
  constructor(private readonly expiration: OrderExpirationService) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async run(): Promise<void> {
    try {
      const { claimed, expired, released, skipped } = await this.expiration.expireBatch();
      this.logger.log({
        event: "order_expiration", outcome: "success",
        claimed, expired, released, skipped,
      });
    } catch {
      // Database errors may embed query values; never log raw payment/order data.
      this.logger.error({ event: "order_expiration", outcome: "failure" });
    }
  }
}
