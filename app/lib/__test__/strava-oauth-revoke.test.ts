import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { revokeToken } from "../strava-oauth";
import { STRAVA_DEAUTHORIZE_URL, STRAVA_REVOKE_URL } from "../constants";

/**
 * Strava makes POST /oauth/revoke the only deauthorization endpoint on
 * June 1, 2027. revokeToken must treat /oauth/revoke as the call that decides
 * success, and keep /oauth/deauthorize only as a best-effort extra and a
 * fallback, so Disconnect keeps working once /oauth/deauthorize is gone.
 */

type Route = "ok" | "fail" | "throw";

function mockFetch(routes: { revoke: Route; deauthorize: Route }) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const spy = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      calls.push({ url, init });
      const route =
        url === STRAVA_REVOKE_URL
          ? routes.revoke
          : url === STRAVA_DEAUTHORIZE_URL
            ? routes.deauthorize
            : undefined;
      if (!route) throw new Error(`unexpected fetch ${url}`);
      if (route === "throw") throw new TypeError("network down");
      return route === "ok"
        ? new Response("", { status: 200 })
        : new Response("gone", { status: 404 });
    });
  return { calls, spy };
}

describe("revokeToken", () => {
  beforeEach(() => {
    vi.stubEnv("STRAVA_CLIENT_ID", "123");
    vi.stubEnv("STRAVA_CLIENT_SECRET", "shh");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("calls /oauth/revoke first, with Basic auth and the token", async () => {
    const { calls } = mockFetch({ revoke: "ok", deauthorize: "ok" });

    await revokeToken("tok");

    expect(calls[0].url).toBe(STRAVA_REVOKE_URL);
    const headers = calls[0].init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Basic ${btoa("123:shh")}`);
    const body = new URLSearchParams(String(calls[0].init?.body));
    expect(body.get("token")).toBe("tok");
    expect(body.get("token_type_hint")).toBe("access_token");
  });

  it("succeeds when /oauth/deauthorize is gone (after June 1, 2027)", async () => {
    mockFetch({ revoke: "ok", deauthorize: "fail" });
    await expect(revokeToken("tok")).resolves.toBeUndefined();
  });

  it("succeeds when /oauth/deauthorize throws a network error", async () => {
    mockFetch({ revoke: "ok", deauthorize: "throw" });
    await expect(revokeToken("tok")).resolves.toBeUndefined();
  });

  it("still calls /oauth/deauthorize while it exists", async () => {
    const { calls } = mockFetch({ revoke: "ok", deauthorize: "ok" });
    await revokeToken("tok");
    expect(calls.map((c) => c.url)).toEqual([
      STRAVA_REVOKE_URL,
      STRAVA_DEAUTHORIZE_URL,
    ]);
  });

  it("falls back to /oauth/deauthorize when /oauth/revoke fails", async () => {
    const { calls } = mockFetch({ revoke: "fail", deauthorize: "ok" });
    await expect(revokeToken("tok")).resolves.toBeUndefined();
    expect(calls.map((c) => c.url)).toEqual([
      STRAVA_REVOKE_URL,
      STRAVA_DEAUTHORIZE_URL,
    ]);
  });

  it("falls back to /oauth/deauthorize when /oauth/revoke throws", async () => {
    mockFetch({ revoke: "throw", deauthorize: "ok" });
    await expect(revokeToken("tok")).resolves.toBeUndefined();
  });

  it("throws when both endpoints fail", async () => {
    mockFetch({ revoke: "fail", deauthorize: "fail" });
    await expect(revokeToken("tok")).rejects.toThrow(/revoke/i);
  });

  it("throws without calling Strava when client credentials are missing", async () => {
    vi.stubEnv("STRAVA_CLIENT_SECRET", "");
    const { spy } = mockFetch({ revoke: "ok", deauthorize: "ok" });
    await expect(revokeToken("tok")).rejects.toThrow(/STRAVA_CLIENT_SECRET/);
    expect(spy).not.toHaveBeenCalled();
  });
});
