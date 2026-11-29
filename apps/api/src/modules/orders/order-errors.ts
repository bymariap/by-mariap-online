import { HttpException, HttpStatus } from "@nestjs/common";
import type { InventoryShortageLineDTO } from "@bymariap/types";

export type OrderErrorCode =
  | "OUT_OF_STOCK"
  | "INVENTORY_INCONSISTENT"
  | "CART_CHANGED"
  | "ORDER_EXPIRED"
  | "RESERVATION_INACTIVE";

export interface OrderErrorResponse {
  code: OrderErrorCode;
  message: string;
  details?: Record<string, unknown>;
}

export class OrderInventoryError extends HttpException {
  constructor(
    response: OrderErrorResponse,
    status: HttpStatus = HttpStatus.CONFLICT,
  ) {
    super(response, status);
  }
}

export function outOfStockError(
  shortages: InventoryShortageLineDTO[],
): OrderInventoryError {
  return new OrderInventoryError({
    code: "OUT_OF_STOCK",
    message: "Insufficient stock for one or more products",
    details: { shortages },
  });
}

export function inventoryInconsistentError(
  productId: string,
): OrderInventoryError {
  return new OrderInventoryError(
    {
      code: "INVENTORY_INCONSISTENT",
      message: "Inventory changed unexpectedly",
      details: { productId },
    },
    HttpStatus.INTERNAL_SERVER_ERROR,
  );
}

export function cartChangedError(itemId: string): OrderInventoryError {
  return new OrderInventoryError({
    code: "CART_CHANGED",
    message: "Cart changed during checkout",
    details: { itemId },
  });
}
