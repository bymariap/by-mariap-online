import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fetchMock = vi.fn();

function json(status: number, body: unknown = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function load() {
  vi.resetModules();
  return import("./client");
}

describe("api client session refresh", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("NEXT_PUBLIC_API_BASE_URL", "http://api.test");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("refreshes once on 401 and retries the original request", async () => {
    fetchMock
      .mockResolvedValueOnce(json(401, { code: "SESSION_EXPIRED" }))
      .mockResolvedValueOnce(json(201, { ok: true }))
      .mockResolvedValueOnce(json(200, { id: "o1" }));
    const { api } = await load();

    await expect(api.get("/store/orders/BMR-1")).resolves.toEqual({ id: "o1" });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[1][0]).toBe("http://api.test/auth/refresh");
    expect(fetchMock.mock.calls[1][1]).toMatchObject({
      method: "POST",
      credentials: "include",
    });
    expect(fetchMock.mock.calls[2][0]).toBe("http://api.test/store/orders/BMR-1");
  });

  it("shares a single refresh between concurrent 401s", async () => {
    let refreshes = 0;
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("/auth/refresh")) {
        refreshes += 1;
        await new Promise((r) => setTimeout(r, 10));
        return json(201, { ok: true });
      }
      const seen = fetchMock.mock.calls.filter((c) => c[0] === url).length;
      return seen === 1 ? json(401) : json(200, { url });
    });
    const { api } = await load();

    await Promise.all([api.get("/me/orders/a"), api.get("/me/orders/b")]);

    expect(refreshes).toBe(1);
  });

  it("surfaces the original 401 when the refresh fails and does not retry", async () => {
    fetchMock
      .mockResolvedValueOnce(json(401, { code: "SESSION_EXPIRED", message: "x" }))
      .mockResolvedValueOnce(json(401));
    const { api, ApiError } = await load();

    const err = (await api.get("/me/orders/a").catch((e: unknown) => e)) as InstanceType<typeof ApiError>;

    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(401);
    expect(err.body).toMatchObject({ code: "SESSION_EXPIRED" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("retries only once when the retried request is still 401", async () => {
    fetchMock
      .mockResolvedValueOnce(json(401))
      .mockResolvedValueOnce(json(201))
      .mockResolvedValueOnce(json(401, { code: "SESSION_EXPIRED" }));
    const { api } = await load();

    await expect(api.get("/me/orders/a")).rejects.toMatchObject({ status: 401 });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("never refreshes for /auth/* calls", async () => {
    fetchMock.mockResolvedValueOnce(json(401, { message: "bad credentials" }));
    const { api } = await load();

    await expect(api.post("/auth/login", {})).rejects.toMatchObject({ status: 401 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("allows a new refresh after a previous one settled", async () => {
    fetchMock
      .mockResolvedValueOnce(json(401))
      .mockResolvedValueOnce(json(201))
      .mockResolvedValueOnce(json(200, {}))
      .mockResolvedValueOnce(json(401))
      .mockResolvedValueOnce(json(201))
      .mockResolvedValueOnce(json(200, {}));
    const { api } = await load();

    await api.get("/me/orders/a");
    await api.get("/me/orders/a");

    expect(
      fetchMock.mock.calls.filter((c) => String(c[0]).endsWith("/auth/refresh")),
    ).toHaveLength(2);
  });
});
