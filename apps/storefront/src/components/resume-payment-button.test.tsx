import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ResumePaymentButton, canResumePayment } from "./resume-payment-button";
import type { OrderDTO } from "@bymariap/types";

const { apiPost, ApiError, navigate, toastError } = vi.hoisted(() => ({
  apiPost: vi.fn(),
  ApiError: class ApiError extends Error {
    constructor(public status: number, public body: unknown, message: string) {
      super(message);
    }
  },
  navigate: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: { error: toastError } }));
vi.mock("@/lib/api/client", () => ({ api: { post: apiPost }, ApiError }));

const NOW = new Date("2026-09-01T12:00:00.000Z");
const future = "2026-09-01T12:20:00.000Z";
const past = "2026-09-01T11:59:00.000Z";

function order(overrides: Partial<OrderDTO> = {}): OrderDTO {
  return {
    id: "o1",
    reference: "ORDER-123",
    status: "pending",
    payment: { provider: "wompi", status: "pending", providerTxId: null, amount: 92000, currency: "COP", updatedAt: "2026-09-01T11:50:00.000Z" },
    reservation: { status: "active", expiresAt: future },
    ...overrides,
  } as OrderDTO;
}

const intent = {
  reference: "ORDER-123", amountInCents: 9200000, currency: "COP",
  publicKey: "pub_test", integritySignature: "signed-by-backend",
};

describe("canResumePayment", () => {
  it("is true only for a pending order with pending payment and an active, unexpired reservation", () => {
    expect(canResumePayment(order(), NOW)).toBe(true);
    expect(canResumePayment(order({ status: "paid" }), NOW)).toBe(false);
    expect(canResumePayment(order({ status: "expired" }), NOW)).toBe(false);
    expect(canResumePayment(order({ payment: null }), NOW)).toBe(false);
    expect(
      canResumePayment(order({ payment: { ...order().payment!, status: "approved" } }), NOW),
    ).toBe(false);
    expect(canResumePayment(order({ reservation: null }), NOW)).toBe(false);
    expect(
      canResumePayment(order({ reservation: { status: "released", expiresAt: future } }), NOW),
    ).toBe(false);
    expect(
      canResumePayment(order({ reservation: { status: "active", expiresAt: past } }), NOW),
    ).toBe(false);
    expect(
      canResumePayment(order({ reservation: { status: "active", expiresAt: null } }), NOW),
    ).toBe(false);
  });
});

describe("ResumePaymentButton", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    const realWindow = window;
    vi.stubGlobal("window", new Proxy(realWindow, {
      get(target, key) {
        if (key === "location") return { origin: "http://localhost", set href(url: string) { navigate(url); } };
        return Reflect.get(target, key);
      },
    }));
    vi.stubEnv("NEXT_PUBLIC_WOMPI_REDIRECT_BASE", "https://checkout.wompi.test/p/");
    apiPost.mockReset();
    navigate.mockReset();
    toastError.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("renders nothing when the order cannot be paid", () => {
    render(<ResumePaymentButton order={order({ status: "paid" })} onUnavailable={vi.fn()} />);
    expect(screen.queryByRole("button", { name: /completar pago/i })).not.toBeInTheDocument();
  });

  it("requests an intent and redirects to Wompi", async () => {
    apiPost.mockResolvedValue(intent);
    const user = userEvent.setup({ advanceTimers: () => {} });
    render(<ResumePaymentButton order={order()} onUnavailable={vi.fn()} />);

    await user.click(screen.getByRole("button", { name: /completar pago/i }));

    expect(apiPost).toHaveBeenCalledWith("/store/payments/intent/ORDER-123");
    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
    const url = new URL(navigate.mock.calls[0][0]);
    expect(url.searchParams.get("reference")).toBe("ORDER-123");
    expect(url.searchParams.get("redirect-url")).toContain("/checkout/confirmacion?orderRef=ORDER-123");
  });

  it("disables the button while the request is in flight", async () => {
    let resolve!: (v: unknown) => void;
    apiPost.mockReturnValue(new Promise((r) => { resolve = r; }));
    const user = userEvent.setup({ advanceTimers: () => {} });
    render(<ResumePaymentButton order={order()} onUnavailable={vi.fn()} />);

    await user.click(screen.getByRole("button", { name: /completar pago/i }));
    expect(screen.getByRole("button")).toBeDisabled();
    await user.click(screen.getByRole("button"));
    expect(apiPost).toHaveBeenCalledTimes(1);
    resolve(intent);
  });

  it.each(["ORDER_EXPIRED", "RESERVATION_INACTIVE"])(
    "refetches through onUnavailable on 409 %s and re-enables the button",
    async (code) => {
      apiPost.mockRejectedValue(new ApiError(409, { code }, "Conflict"));
      const onUnavailable = vi.fn();
      const user = userEvent.setup({ advanceTimers: () => {} });
      render(<ResumePaymentButton order={order()} onUnavailable={onUnavailable} />);

      await user.click(screen.getByRole("button", { name: /completar pago/i }));

      await waitFor(() => expect(onUnavailable).toHaveBeenCalledTimes(1));
      expect(navigate).not.toHaveBeenCalled();
      expect(screen.getByRole("button")).toBeEnabled();
    },
  );

  it("shows a toast and re-enables the button on other failures", async () => {
    apiPost.mockRejectedValue(new Error("network"));
    const onUnavailable = vi.fn();
    const user = userEvent.setup({ advanceTimers: () => {} });
    render(<ResumePaymentButton order={order()} onUnavailable={onUnavailable} />);

    await user.click(screen.getByRole("button", { name: /completar pago/i }));

    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(onUnavailable).not.toHaveBeenCalled();
    expect(screen.getByRole("button")).toBeEnabled();
  });
});
