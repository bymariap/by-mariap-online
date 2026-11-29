import type { PaymentIntentDTO } from "@bymariap/types";
import { buildStorefrontReturnUrl, buildWompiRedirectUrl } from "@/lib/wompi";

/** Validates the intent returned by the API and sends the buyer to Wompi. */
export function redirectToWompi(intent: PaymentIntentDTO, reference: string) {
  if (
    !intent || intent.reference !== reference || intent.currency !== "COP" ||
    !Number.isSafeInteger(intent.amountInCents) || intent.amountInCents <= 0 ||
    !intent.publicKey?.trim() || !intent.integritySignature?.trim()
  ) {
    throw new Error("No pudimos validar el enlace de pago. Vuelve a consultar tu pedido.");
  }
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? window.location.origin;
  const redirectUrl = buildStorefrontReturnUrl(siteUrl, reference);
  window.location.href = buildWompiRedirectUrl(intent, redirectUrl);
}
