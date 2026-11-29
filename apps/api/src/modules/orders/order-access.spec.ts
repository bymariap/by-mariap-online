import {
  hashGuestAccessToken,
  matchesGuestAccessToken,
} from "./order-access";

describe("guest order access tokens", () => {
  it("hashes a token deterministically as SHA-256 hex", () => {
    const first = hashGuestAccessToken("guest-token-1");
    const second = hashGuestAccessToken("guest-token-1");

    expect(first).toBe(second);
    expect(first).toMatch(/^[a-f0-9]{64}$/);
  });

  it("matches only the token used to create the stored hash", () => {
    const storedHash = hashGuestAccessToken("guest-token-1");

    expect(matchesGuestAccessToken("guest-token-1", storedHash)).toBe(true);
    expect(matchesGuestAccessToken("guest-token-2", storedHash)).toBe(false);
  });

  it("rejects missing and malformed values without throwing", () => {
    expect(matchesGuestAccessToken(undefined, undefined)).toBe(false);
    expect(matchesGuestAccessToken("guest-token-1", null)).toBe(false);
    expect(matchesGuestAccessToken("guest-token-1", "not-hex")).toBe(false);
    expect(matchesGuestAccessToken("guest-token-1", "ab")).toBe(false);
  });
});
