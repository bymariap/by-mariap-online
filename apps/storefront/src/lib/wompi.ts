import type { PaymentIntentDTO } from "@bymariap/types";

export function buildWompiRedirectUrl(
  intent: PaymentIntentDTO,
  redirectUrl: string,
  configuredBase = process.env.NEXT_PUBLIC_WOMPI_REDIRECT_BASE!,
): string {
  // URLSearchParams encodes ':' as '%3A' — Wompi requires 'signature%3Aintegrity'
  // (URL-encoded colon), which URLSearchParams produces automatically.
  const params = new URLSearchParams({
    "public-key": intent.publicKey,
    currency: intent.currency,
    "amount-in-cents": String(intent.amountInCents),
    reference: intent.reference,
    "signature:integrity": intent.integritySignature,
    "redirect-url": redirectUrl,
  });
  const checkoutUrl = new URL(
    configuredBase.endsWith("/") ? configuredBase : `${configuredBase}/`,
  );
  checkoutUrl.search = params.toString();
  return checkoutUrl.toString();
}

export function buildStorefrontReturnUrl(
  siteUrl: string,
  orderReference: string,
): string {
  const returnUrl = new URL("/checkout/confirmacion", siteUrl);
  returnUrl.searchParams.set("orderRef", orderReference);
  return returnUrl.toString();
}

export function parseWompiReturnParams(searchParams: URLSearchParams): {
  orderReference: string | null;
  transactionId: string | null;
} {
  const wompiIds = searchParams.getAll("id").filter(Boolean);
  const explicitOrderReference = searchParams.get("orderRef");

  if (explicitOrderReference) {
    return {
      orderReference: explicitOrderReference,
      transactionId: wompiIds.at(-1) ?? null,
    };
  }

  return {
    orderReference: wompiIds[0] ?? null,
    transactionId: wompiIds.length > 1 ? wompiIds.at(-1)! : null,
  };
}
