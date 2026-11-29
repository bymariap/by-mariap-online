import { Logger } from "@nestjs/common";
import { CronExpression } from "@nestjs/schedule";
import { SCHEDULE_CRON_OPTIONS } from "@nestjs/schedule/dist/schedule.constants";
import { mockDeep } from "jest-mock-extended";
import { OrderExpirationJob } from "./order-expiration.job";
import { OrderExpirationService } from "./order-expiration.service";
import { OrderOperationsMetricsService } from "./order-operations-metrics.service";

const snapshot = { activeReservations: 4, overdueReservations: 1, paymentReviewOrders: 2, refundPendingPayments: 1, maxPaymentReviewAgeMinutes: 20, maxRefundPendingAgeMinutes: 60 };
function metrics() {
  const service = mockDeep<OrderOperationsMetricsService>();
  service.snapshot.mockResolvedValue({ ...snapshot });
  return service;
}

describe("OrderExpirationJob", () => {
  afterEach(() => jest.restoreAllMocks());

  it("registers the job for every minute", () => {
    expect(Reflect.getMetadata(SCHEDULE_CRON_OPTIONS, OrderExpirationJob.prototype.run))
      .toMatchObject({ cronTime: CronExpression.EVERY_MINUTE });
  });

  it("delegates each run and emits one structured count log without payment data", async () => {
    const service = mockDeep<OrderExpirationService>();
    service.expireBatch.mockResolvedValue({ claimed: 5, expired: 3, released: 3, skipped: 2 });
    const log = jest.spyOn(Logger.prototype, "log").mockImplementation(() => {});
    const job = new OrderExpirationJob(service, metrics());
    await job.run();
    expect(service.expireBatch).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledWith({ event: "order_expiration", outcome: "success", claimed: 5, expired: 3, released: 3, skipped: 2 });
    expect(log).toHaveBeenCalledWith({ event: "order_operations", ...snapshot });
    await job.run();
    expect(service.expireBatch).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledTimes(4);
  });

  it("logs one sanitized failure and lets the next run retry", async () => {
    const service = mockDeep<OrderExpirationService>();
    service.expireBatch.mockRejectedValueOnce(new Error("sensitive payment payload"))
      .mockResolvedValue({ claimed: 0, expired: 0, released: 0, skipped: 0 });
    const errorLog = jest.spyOn(Logger.prototype, "error").mockImplementation(() => {});
    const successLog = jest.spyOn(Logger.prototype, "log").mockImplementation(() => {});
    const job = new OrderExpirationJob(service, metrics());
    await job.run();
    expect(errorLog).toHaveBeenCalledTimes(1);
    expect(errorLog).toHaveBeenCalledWith({ event: "order_expiration", outcome: "failure" });
    expect(successLog).toHaveBeenCalledWith({ event: "order_operations", ...snapshot });
    await job.run();
    expect(successLog).toHaveBeenCalledTimes(3);
  });

  it.each([
    [undefined, 60, 60, false], [undefined, 60.1, 0, true],
    ["15", 0, 16, true], ["invalid", 61, 0, true], ["0", 61, 0, true],
  ])("warns only above the valid configured or default age (%s)", async (threshold, reviewAge, refundAge, warned) => {
    const previous = process.env.ORDER_OPERATIONS_ALERT_AGE_MINUTES;
    if (threshold === undefined) delete process.env.ORDER_OPERATIONS_ALERT_AGE_MINUTES;
    else process.env.ORDER_OPERATIONS_ALERT_AGE_MINUTES = threshold;
    try {
      const expiration = mockDeep<OrderExpirationService>();
      expiration.expireBatch.mockResolvedValue({ claimed: 0, expired: 0, released: 0, skipped: 0 });
      const operations = metrics();
      operations.snapshot.mockResolvedValue({ ...snapshot, maxPaymentReviewAgeMinutes: reviewAge, maxRefundPendingAgeMinutes: refundAge });
      jest.spyOn(Logger.prototype, "log").mockImplementation(() => {});
      const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
      await new OrderExpirationJob(expiration, operations).run();
      expect(warn).toHaveBeenCalledTimes(warned ? 1 : 0);
      if (warned) expect(warn).toHaveBeenCalledWith(expect.objectContaining({ event: "order_operations_alert", thresholdMinutes: threshold === "15" ? 15 : 60 }));
    } finally {
      if (previous === undefined) delete process.env.ORDER_OPERATIONS_ALERT_AGE_MINUTES;
      else process.env.ORDER_OPERATIONS_ALERT_AGE_MINUTES = previous;
    }
  });

  it("sanitizes snapshot failures without misreporting a completed expiration batch", async () => {
    const expiration = mockDeep<OrderExpirationService>();
    expiration.expireBatch.mockResolvedValue({ claimed: 1, expired: 1, released: 1, skipped: 0 });
    const operations = metrics();
    operations.snapshot.mockRejectedValue(new Error("private@example.test"));
    const log = jest.spyOn(Logger.prototype, "log").mockImplementation(() => {});
    const error = jest.spyOn(Logger.prototype, "error").mockImplementation(() => {});
    await new OrderExpirationJob(expiration, operations).run();
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ event: "order_expiration", outcome: "success" }));
    expect(error).toHaveBeenCalledWith({ event: "order_operations", outcome: "failure" });
  });
});
