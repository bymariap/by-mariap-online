const DEFAULT_RESERVATION_TTL_MINUTES = 30;

export function readReservationTtlMinutes(): number {
  const configured = process.env.ORDER_RESERVATION_TTL_MINUTES;
  if (configured === undefined) return DEFAULT_RESERVATION_TTL_MINUTES;

  if (!/^\d+$/.test(configured)) {
    throw new Error(
      "ORDER_RESERVATION_TTL_MINUTES must be a positive integer",
    );
  }

  const minutes = Number(configured);
  if (!Number.isSafeInteger(minutes) || minutes <= 0) {
    throw new Error(
      "ORDER_RESERVATION_TTL_MINUTES must be a positive integer",
    );
  }

  return minutes;
}
