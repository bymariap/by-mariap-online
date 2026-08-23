import { Body, Controller, Headers, Param, Post, Req } from "@nestjs/common";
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
    });
  }

  @Public()
  @Post("webhooks/wompi")
  async webhook(
    @Body() body: any,
    @Headers("x-event-checksum") headerChecksum: string,
  ) {
    await this.svc.processWebhook(body, headerChecksum ?? "");
    return { ok: true };
  }
}
