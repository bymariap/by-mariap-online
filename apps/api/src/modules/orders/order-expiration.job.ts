import { Injectable, Logger } from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import { OrderExpirationService } from "./order-expiration.service";
import { OrderOperationsMetricsService } from "./order-operations-metrics.service";

@Injectable()
export class OrderExpirationJob {
  private readonly logger = new Logger(OrderExpirationJob.name);
  constructor(private readonly expiration: OrderExpirationService, private readonly metrics: OrderOperationsMetricsService) {}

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
    // Observe the queues even after a failed batch; keep monitoring failures
    // distinct from expiration failures so a committed release is not misreported.
    try {
      const snapshot = await this.metrics.snapshot();
      this.logger.log({ event: "order_operations", ...snapshot });
      const configured = Number(process.env.ORDER_OPERATIONS_ALERT_AGE_MINUTES);
      const thresholdMinutes = Number.isFinite(configured) && configured > 0 ? configured : 60;
      if (snapshot.maxPaymentReviewAgeMinutes > thresholdMinutes || snapshot.maxRefundPendingAgeMinutes > thresholdMinutes) {
        this.logger.warn({ event: "order_operations_alert", thresholdMinutes, ...snapshot });
      }
    } catch {
      this.logger.error({ event: "order_operations", outcome: "failure" });
    }
  }
}
