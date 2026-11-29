import { afterEach, describe, expect, it } from "vitest";
import config from "../../next.config.mjs";

const originalInternalBase = process.env.API_INTERNAL_BASE_URL;

describe("Next API proxy", () => {
  afterEach(() => {
    process.env.API_INTERNAL_BASE_URL = originalInternalBase;
  });

  it("publica API y webhook bajo /api usando el destino interno", async () => {
    process.env.API_INTERNAL_BASE_URL = "http://localhost:3001/";

    const rewrites = await config.rewrites!();

    expect(rewrites).toContainEqual({
      source: "/api/:path*",
      destination: "http://localhost:3001/:path*",
    });
  });
});
