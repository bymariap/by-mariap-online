import { IsEnum } from "class-validator";
import { OrderStatus } from "@prisma/client";

export class UpdateOrderStatusDto {
  // Service-level transition validation owns the 409 response for invalid targets.
  @IsEnum(OrderStatus)
  status!: OrderStatus;
}
