import { describe, expect, it } from "vitest";
import {
  buildStorefrontReturnUrl,
  buildWompiRedirectUrl,
  parseWompiReturnParams,
} from "./wompi";
import type { PaymentIntentDTO } from "@bymariap/types";

const intent: PaymentIntentDTO = {
  reference: "BMR-ABC123",
  amountInCents: 9200000,
  currency: "COP",
  publicKey: "pub_test_example",
  integritySignature: "signed-by-backend",
};

describe("Wompi return URLs", () => {
  it("reserva id para la transacción de Wompi y usa orderRef para el pedido", () => {
    expect(
      buildStorefrontReturnUrl("https://store.example.com/", intent.reference),
    ).toBe(
      "https://store.example.com/checkout/confirmacion?orderRef=BMR-ABC123",
    );
  });

  it("normaliza la base del checkout sin crear barras dobles", () => {
    const url = buildWompiRedirectUrl(
      intent,
      "https://store.example.com/checkout/confirmacion?orderRef=BMR-ABC123",
      "https://checkout.wompi.co/p/",
    );

    expect(url.startsWith("https://checkout.wompi.co/p/?")).toBe(true);
    expect(url).not.toContain("/p//?");
  });

  it("separa la referencia propia del id de transacción agregado por Wompi", () => {
    expect(
      parseWompiReturnParams(
        new URLSearchParams(
          "orderRef=BMR-ABC123&id=12068605-1787605516-206898&env=test",
        ),
      ),
    ).toEqual({
      orderReference: "BMR-ABC123",
      transactionId: "12068605-1787605516-206898",
    });
  });

  it("mantiene compatibilidad con retornos antiguos que contienen dos id", () => {
    expect(
      parseWompiReturnParams(
        new URLSearchParams("id=BMR-ABC123&id=transaction-123"),
      ),
    ).toEqual({
      orderReference: "BMR-ABC123",
      transactionId: "transaction-123",
    });
  });
});
