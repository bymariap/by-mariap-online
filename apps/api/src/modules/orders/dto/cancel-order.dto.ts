import { Transform } from "class-transformer";
import { IsIn, IsNotEmpty, IsString, ValidateIf } from "class-validator";

const ADMIN_CANCELLATION_REASONS = [
  "customer_request",
  "stock_issue",
  "payment_issue",
  "duplicate_order",
  "fraud_risk",
  "other",
] as const;

export class CancelOrderDto {
  @IsIn(ADMIN_CANCELLATION_REASONS)
  reasonCode!: (typeof ADMIN_CANCELLATION_REASONS)[number];

  @Transform(({ value }) =>
    typeof value === "string" ? value.trim() || undefined : value,
  )
  @ValidateIf(
    (dto: CancelOrderDto) => dto.reasonCode === "other" || dto.note !== undefined,
  )
  @IsString()
  @IsNotEmpty()
  note?: string;
}
