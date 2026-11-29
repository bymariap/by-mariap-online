import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UnauthorizedException,
} from "@nestjs/common";
import { Request, Response } from "express";
import { Public } from "../../common/decorators/public.decorator";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { RequirePermissions } from "../../common/decorators/require-permissions.decorator";
import type { AuthUser } from "../../common/types/auth-user";
import { OrdersService } from "./orders.service";
import { CreateOrderDto } from "./dto/create-order.dto";
import { UpdateOrderStatusDto } from "./dto/update-order-status.dto";
import { CancelOrderDto } from "./dto/cancel-order.dto";
import { RecordRefundDto } from "./dto/record-refund.dto";
import { ListOrdersQueryDto } from "./dto/list-orders-query.dto";
import { ensureGuestToken, readGuestToken } from "../cart/guest-token";

@Controller()
export class OrdersController {
  constructor(private svc: OrdersService) {}

  @Public()
  @Post("store/orders")
  create(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() dto: CreateOrderDto,
  ) {
    const user = (req as any).user as AuthUser | undefined;
    if (user) {
      return this.svc.createFromCart(
        { userId: user.id, guestToken: null },
        dto,
      );
    }
    const guestToken = readGuestToken(req);
    if (!guestToken) {
      ensureGuestToken(req, res);
      throw new UnauthorizedException("No cart found");
    }
    return this.svc.createFromCart({ userId: null, guestToken }, dto);
  }

  @Public()
  @Get("store/orders/:reference")
  byReference(@Param("reference") reference: string, @Req() req: Request) {
    const user = (req as any).user as AuthUser | undefined;
    return this.svc.findByReference(reference, {
      userId: user?.id,
      guestToken: readGuestToken(req),
      sessionExpired: (req as any).authExpired === true,
    });
  }

  @Get("me/orders")
  myOrders(@CurrentUser() user: AuthUser) {
    return this.svc.listForUser(user.id);
  }

  @Get("me/orders/:id")
  myOrder(@Param("id") id: string, @CurrentUser() user: AuthUser) {
    return this.svc.findMineById(id, user.id);
  }

  @Get("admin/orders")
  @RequirePermissions("orders:read")
  list(@Query() query: ListOrdersQueryDto) {
    return this.svc.listAdmin(query);
  }

  @Get("admin/orders/:id")
  @RequirePermissions("orders:read")
  get(@Param("id") id: string) {
    return this.svc.findAdminById(id);
  }

  @Patch("admin/orders/:id/status")
  @RequirePermissions("orders:write:status")
  setStatus(@Param("id") id: string, @Body() dto: UpdateOrderStatusDto) {
    return this.svc.updateStatus(id, dto.status);
  }

  @Post("admin/orders/:id/allocate-inventory")
  @RequirePermissions("orders:write:status")
  allocateInventory(@Param("id") id: string, @CurrentUser() user: AuthUser) {
    return this.svc.allocateInventory(id, user.id);
  }

  @Post("admin/orders/:id/cancel")
  @RequirePermissions("orders:write:cancel")
  cancel(
    @Param("id") id: string,
    @Body() dto: CancelOrderDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.svc.cancelAdmin(id, dto, user.id);
  }

  @Post("admin/orders/:id/refund")
  @RequirePermissions("orders:write:refund")
  recordRefund(
    @Param("id") id: string,
    @Body() dto: RecordRefundDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.svc.recordRefund(id, dto, user.id);
  }
}
