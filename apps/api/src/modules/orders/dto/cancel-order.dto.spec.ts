import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { CancelOrderDto } from "./cancel-order.dto";

describe("CancelOrderDto", () => {
  it.each([
    "customer_request",
    "stock_issue",
    "payment_issue",
    "duplicate_order",
    "fraud_risk",
  ])("accepts the public %s reason without a note", async (reasonCode) => {
    const dto = plainToInstance(CancelOrderDto, { reasonCode });

    expect(await validate(dto, { whitelist: true })).toHaveLength(0);
  });

  it("trims an other note and strips fields outside the command contract", async () => {
    const dto = plainToInstance(CancelOrderDto, {
      reasonCode: "other",
      note: "  Requested by phone  ",
      cancellationSource: "system",
    });

    expect(await validate(dto, { whitelist: true })).toHaveLength(0);
    expect(dto).toEqual({
      reasonCode: "other",
      note: "Requested by phone",
    });
  });

  it.each([
    {},
    { reasonCode: "reservation_timeout" },
    { reasonCode: "payment_declined" },
    { reasonCode: "other" },
    { reasonCode: "other", note: "   " },
  ])("rejects missing, internal, or incomplete cancellation data: %j", async (input) => {
    const dto = plainToInstance(CancelOrderDto, input);

    expect(await validate(dto, { whitelist: true })).not.toHaveLength(0);
  });
});
