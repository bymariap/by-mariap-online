import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const API_BASE = "http://localhost:3001";

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function loadApi() {
  vi.stubEnv("VITE_API_BASE_URL", API_BASE);
  vi.resetModules();
  return import("./api");
}

describe("admin API authentication", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    vi.stubGlobal("location", {
      pathname: "/products",
      assign: vi.fn(),
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("refreshes an expired session and retries the original request once", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock
      .mockResolvedValueOnce(jsonResponse(401, { message: "Unauthorized" }))
      .mockResolvedValueOnce(jsonResponse(201, { ok: true }))
      .mockResolvedValueOnce(jsonResponse(200, { id: "product-1" }));
    const { api } = await loadApi();

    await expect(api.get("/admin/products/product-1")).resolves.toEqual({
      id: "product-1",
    });

    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      `${API_BASE}/auth/refresh`,
      expect.objectContaining({ method: "POST", credentials: "include" }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      `${API_BASE}/admin/products/product-1`,
      expect.objectContaining({ method: "GET", credentials: "include" }),
    );
  });

  it("uses one refresh request for simultaneous 401 responses", async () => {
    const fetchMock = vi.mocked(fetch);
    let releaseRefresh!: (response: Response) => void;
    const refreshResponse = new Promise<Response>((resolve) => {
      releaseRefresh = resolve;
    });
    const attempts = new Map<string, number>();

    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/auth/refresh")) return refreshResponse;

      const attempt = (attempts.get(url) ?? 0) + 1;
      attempts.set(url, attempt);
      return attempt === 1
        ? jsonResponse(401, { message: "Unauthorized" })
        : jsonResponse(200, { url });
    });
    const { api } = await loadApi();

    const first = api.get("/admin/products");
    const second = api.get("/admin/orders");
    await vi.waitFor(() => {
      expect(
        fetchMock.mock.calls.filter(([url]) =>
          String(url).endsWith("/auth/refresh"),
        ),
      ).toHaveLength(1);
    });
    releaseRefresh(jsonResponse(201, { ok: true }));

    await expect(Promise.all([first, second])).resolves.toHaveLength(2);
    expect(
      fetchMock.mock.calls.filter(([url]) =>
        String(url).endsWith("/auth/refresh"),
      ),
    ).toHaveLength(1);
  });

  it("redirects to login when the refresh token is rejected", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock
      .mockResolvedValueOnce(jsonResponse(401, { message: "Unauthorized" }))
      .mockResolvedValueOnce(jsonResponse(401, { message: "Unauthorized" }));
    const { api } = await loadApi();

    await expect(api.get("/admin/products")).rejects.toEqual(
      expect.objectContaining({ status: 401 }),
    );

    expect(location.assign).toHaveBeenCalledWith("/login");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not refresh or redirect a valid session that lacks permission", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(jsonResponse(403, { message: "Forbidden" }));
    const { api } = await loadApi();

    await expect(api.get("/admin/products")).rejects.toEqual(
      expect.objectContaining({ status: 403 }),
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(location.assign).not.toHaveBeenCalled();
  });
});
