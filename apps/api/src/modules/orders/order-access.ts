import { createHash, timingSafeEqual } from "crypto";

const SHA256_HEX_LENGTH = 64;

export function hashGuestAccessToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function matchesGuestAccessToken(
  token: string | undefined,
  storedHash: string | null | undefined,
): boolean {
  if (!token || !storedHash || storedHash.length !== SHA256_HEX_LENGTH) {
    return false;
  }
  if (!/^[a-f0-9]{64}$/i.test(storedHash)) return false;

  const candidate = Buffer.from(hashGuestAccessToken(token), "hex");
  const stored = Buffer.from(storedHash, "hex");
  if (candidate.length !== stored.length) return false;

  return timingSafeEqual(candidate, stored);
}
