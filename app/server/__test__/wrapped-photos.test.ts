/**
 * Ride photos (Phase 6): fetched from Strava with the session rider's token,
 * never stored; any failure means no photos, so slides keep their gradients.
 */
import { describe, expect, it, vi } from "vitest";
import fixture from "../../test/wrapped-fixture.json";
import type { WrappedData } from "../../lib/wrapped";
import {
  fetchMyWrappedPhotosImpl,
  fetchWrappedPhotoBytesImpl,
  MAX_PHOTO_RIDES,
  photoRideIds,
  type PhotoDeps,
} from "../wrapped-impl";

const base = fixture as unknown as WrappedData;

function withRides(n: number): WrappedData {
  const d = structuredClone(base);
  d.backgrounds = {};
  d.memorable = {
    ...(d.memorable ?? { rides: [] }),
    rides: Array.from({ length: n }, (_, i) => ({
      ...(d.memorable?.rides[0] ?? ({} as never)),
      strava_activity_id: 1000 + i,
      photo_count: 2,
    })),
  } as WrappedData["memorable"];
  return d;
}

function deps(data: WrappedData | null, over: Partial<PhotoDeps> = {}) {
  const rpc = vi.fn(async () => ({ data, error: null }));
  const fetchFn = vi.fn(async (url: string | URL | Request) => {
    const u = String(url);
    if (u.includes("/photos")) {
      return new Response(
        JSON.stringify([
          { urls: { "1200": `https://img.test/${u.split("/")[6]}.jpg` } },
        ]),
      );
    }
    return new Response(new Uint8Array([1, 2, 3]), {
      headers: { "content-type": "image/jpeg" },
    });
  });
  const token = vi.fn(async () => "tok");
  const d: PhotoDeps = {
    db: () => ({ rpc }) as unknown as ReturnType<PhotoDeps["db"]>,
    sessionUserId: async () => base.rider.user_id,
    token,
    fetch: fetchFn as unknown as typeof fetch,
    ...over,
  };
  return { d, rpc, fetchFn, token };
}

describe("fetchMyWrappedPhotosImpl", () => {
  it("asks Strava for at most MAX_PHOTO_RIDES rides", async () => {
    const data = withRides(25);
    expect(photoRideIds(data)).toHaveLength(MAX_PHOTO_RIDES);
    const { d, fetchFn } = deps(data);
    const out = await fetchMyWrappedPhotosImpl({ year: 2026 }, d);
    expect(fetchFn).toHaveBeenCalledTimes(MAX_PHOTO_RIDES);
    expect(out[0]).toEqual({
      strava_activity_id: 1000,
      urls: ["https://img.test/1000.jpg"],
    });
  });

  it("returns [] when the token cannot be refreshed", async () => {
    const { d, fetchFn } = deps(withRides(3), {
      token: vi.fn(async () => Promise.reject(new Error("deauthorized"))),
    });
    expect(await fetchMyWrappedPhotosImpl({ year: 2026 }, d)).toEqual([]);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("drops rides whose photo call fails", async () => {
    const { d } = deps(withRides(2), {
      fetch: vi.fn(
        async () => new Response("nope", { status: 429 }),
      ) as unknown as typeof fetch,
    });
    expect(await fetchMyWrappedPhotosImpl({ year: 2026 }, d)).toEqual([]);
  });

  it("uses the session rider's token, whatever the input", async () => {
    const { d, token } = deps(withRides(1));
    await fetchMyWrappedPhotosImpl(
      { year: 2026, user_id: "someone-else" } as never,
      d,
    );
    expect(token).toHaveBeenCalledWith(base.rider.user_id);
  });

  it("returns [] without a session", async () => {
    const { d, fetchFn } = deps(withRides(1), {
      sessionUserId: async () => null,
    });
    expect(await fetchMyWrappedPhotosImpl({ year: 2026 }, d)).toEqual([]);
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

describe("fetchWrappedPhotoBytesImpl", () => {
  it("returns a data URL for one of the rider's own photo rides", async () => {
    const { d } = deps(withRides(2));
    expect(
      await fetchWrappedPhotoBytesImpl(
        { year: 2026, strava_activity_id: 1001 },
        d,
      ),
    ).toBe("data:image/jpeg;base64,AQID");
  });

  it("refuses any other activity id without calling Strava", async () => {
    const { d, fetchFn } = deps(withRides(2));
    expect(
      await fetchWrappedPhotoBytesImpl(
        { year: 2026, strava_activity_id: 42 },
        d,
      ),
    ).toBeNull();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("refuses non-images", async () => {
    const { d } = deps(withRides(1), {
      fetch: vi.fn(async (u: string | URL | Request) =>
        String(u).includes("/photos")
          ? new Response(
              JSON.stringify([{ urls: { "1200": "https://img.test/x" } }]),
            )
          : new Response("<html>", {
              headers: { "content-type": "text/html" },
            }),
      ) as unknown as typeof fetch,
    });
    expect(
      await fetchWrappedPhotoBytesImpl(
        { year: 2026, strava_activity_id: 1000 },
        d,
      ),
    ).toBeNull();
  });
});
