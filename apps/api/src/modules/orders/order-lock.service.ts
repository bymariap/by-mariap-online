import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";

@Injectable()
export class OrderLockService {
  async lock(tx: Prisma.TransactionClient, orderId: string): Promise<void> {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('order'), hashtext(${orderId}))`;
  }
}
