import { describe, expect, it } from "vitest";
import { hasPermission } from "@/lib/permissions";

describe("hasPermission", () => {
  it.each([
    [["*"], "orders:write:refund"],
    [["orders:write:refund"], "orders:write:refund"],
    [["orders:write"], "orders:write:refund"],
  ])("accepts %j for %s", (owned, required) => {
    expect(hasPermission(owned, required)).toBe(true);
  });

  it.each([
    [["orders:read"], "orders:write:refund"],
    [["orders:write:status"], "orders:write:refund"],
    [["orders:write:refund"], "orders:write"],
  ])("rejects %j for %s", (owned, required) => {
    expect(hasPermission(owned, required)).toBe(false);
  });
});
