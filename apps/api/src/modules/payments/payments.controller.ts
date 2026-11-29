import { Body, Controller, Param, Post, Req } from "@nestjs/common";
import { Request } from "express";
import { Public } from "../../common/decorators/public.decorator";
import { PaymentsService } from "./payments.service";
import type { AuthUser } from "../../common/types/auth-user";
import { readGuestToken } from "../cart/guest-token";

@Controller()
export class PaymentsController {
  constructor(private svc: PaymentsService) {}

  @Public()
  @Post("store/payments/intent/:orderReference")
  intent(
    @Param("orderReference") orderReference: string,
    @Req() req: Request,
  ) {
    const user = (req as any).user as AuthUser | undefined;
    return this.svc.createIntent(orderReference, {
      userId: user?.id,
      guestToken: readGuestToken(req),
      sessionExpired: (req as any).authExpired === true,
    });
  }

  @Public()
  @Post("webhooks/wompi")
  async webhook(@Body() body: any) {
    await this.svc.processWebhook(body);
    return { ok: true };
  }
}
