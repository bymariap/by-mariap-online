import { Logger } from "@nestjs/common";
import { CronExpression } from "@nestjs/schedule";
import { SCHEDULE_CRON_OPTIONS } from "@nestjs/schedule/dist/schedule.constants";
import { mockDeep } from "jest-mock-extended";
import { OrderExpirationJob } from "./order-expiration.job";
import { OrderExpirationService } from "./order-expiration.service";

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
    const job = new OrderExpirationJob(service);
    await job.run();
    expect(service.expireBatch).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith({ event: "order_expiration", outcome: "success", claimed: 5, expired: 3, released: 3, skipped: 2 });
    await job.run();
    expect(service.expireBatch).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledTimes(2);
  });

  it("logs one sanitized failure and lets the next run retry", async () => {
    const service = mockDeep<OrderExpirationService>();
    service.expireBatch.mockRejectedValueOnce(new Error("sensitive payment payload"))
      .mockResolvedValue({ claimed: 0, expired: 0, released: 0, skipped: 0 });
    const errorLog = jest.spyOn(Logger.prototype, "error").mockImplementation(() => {});
    const successLog = jest.spyOn(Logger.prototype, "log").mockImplementation(() => {});
    const job = new OrderExpirationJob(service);
    await job.run();
    expect(errorLog).toHaveBeenCalledTimes(1);
    expect(errorLog).toHaveBeenCalledWith({ event: "order_expiration", outcome: "failure" });
    expect(successLog).not.toHaveBeenCalled();
    await job.run();
    expect(successLog).toHaveBeenCalledTimes(1);
  });
});
