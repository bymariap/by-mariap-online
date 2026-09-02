import { readReservationTtlMinutes } from "./reservation-config";

describe("readReservationTtlMinutes", () => {
  const originalValue = process.env.ORDER_RESERVATION_TTL_MINUTES;

  afterEach(() => {
    if (originalValue === undefined) {
      delete process.env.ORDER_RESERVATION_TTL_MINUTES;
    } else {
      process.env.ORDER_RESERVATION_TTL_MINUTES = originalValue;
    }
  });

  it("defaults to the approved 30 minute checkout reservation", () => {
    delete process.env.ORDER_RESERVATION_TTL_MINUTES;

    expect(readReservationTtlMinutes()).toBe(30);
  });

  it("accepts a configured positive integer", () => {
    process.env.ORDER_RESERVATION_TTL_MINUTES = "45";

    expect(readReservationTtlMinutes()).toBe(45);
  });

  it.each(["", "0", "-1", "1.5", "minutes"])(
    "rejects invalid TTL value %j during configuration",
    (value) => {
      process.env.ORDER_RESERVATION_TTL_MINUTES = value;

      expect(() => readReservationTtlMinutes()).toThrow(
        "ORDER_RESERVATION_TTL_MINUTES must be a positive integer",
      );
    },
  );
});
