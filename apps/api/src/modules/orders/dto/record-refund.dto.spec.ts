import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { RecordRefundDto } from "./record-refund.dto";

describe("RecordRefundDto", () => {
  it("normalizes the external reference and accepts an optional note", async () => {
    const dto = plainToInstance(RecordRefundDto, {
      refundReference: "  BANK-REF-123  ",
      note: "  Confirmed in the bank portal  ",
      attachment: "https://example.test/proof.pdf",
    });

    expect(await validate(dto, { whitelist: true })).toHaveLength(0);
    expect(dto).toEqual({
      refundReference: "BANK-REF-123",
      note: "Confirmed in the bank portal",
    });
  });

  it.each([{}, { refundReference: "" }, { refundReference: "   " }])(
    "rejects a missing or blank external reference: %j",
    async (input) => {
      const dto = plainToInstance(RecordRefundDto, input);

      expect(await validate(dto, { whitelist: true })).not.toHaveLength(0);
    },
  );
});
