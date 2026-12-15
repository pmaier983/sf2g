/**
 * Ride photos (Phase 6): fetched from Strava with the session rider's token,
 * never stored; any failure means no photos, so slides keep their gradients.
 */
import { describe, expect, it, vi } from "vitest";
import fixture from "../../test/wrapped-fixture.json";
import type { WrappedData } from "../../lib/wrapped";
import {
  cleanDescription,
  fetchMyWrappedPhotosImpl,
  fetchMyWrappedRideNotesImpl,
  MAX_NOTE_CHARS,
  fetchWrappedAvatarBytesImpl,
  fetchWrappedPhotoBytesImpl,
  MAX_PHOTO_RIDES,
  MAX_SHARE_AVATARS,
  wrappedAvatarUrls,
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

describe("fetchMyWrappedRideNotesImpl", () => {
  const notesFetch = (descriptions: Record<number, unknown>) =>
    vi.fn(async (u: string | URL | Request) => {
      const id = Number(String(u).split("/activities/")[1].split("?")[0]);
      return id in descriptions
        ? new Response(JSON.stringify({ description: descriptions[id] }))
        : new Response("nope", { status: 404 });
    });

  it("returns the Strava description of each memorable ride, at most 3", async () => {
    const data = withRides(5);
    const ids = data.memorable!.rides.map((r) => r.strava_activity_id);
    const fetchFn = notesFetch({
      [ids[0]]: "Headwind\n\n all the way.",
      [ids[1]]: "",
      [ids[2]]: null,
    });
    const { d } = deps(data, { fetch: fetchFn as unknown as typeof fetch });
    expect(await fetchMyWrappedRideNotesImpl({ year: 2026 }, d)).toEqual([
      { strava_activity_id: ids[0], description: "Headwind all the way." },
    ]);
    expect(fetchFn).toHaveBeenCalledTimes(3);
    expect(String(fetchFn.mock.calls[0][0])).toContain(`/activities/${ids[0]}`);
  });

  it("returns [] without a session or a token, without calling Strava", async () => {
    const fetchFn = notesFetch({});
    const noSession = deps(withRides(3), {
      sessionUserId: async () => null,
      fetch: fetchFn as unknown as typeof fetch,
    });
    expect(
      await fetchMyWrappedRideNotesImpl({ year: 2026 }, noSession.d),
    ).toEqual([]);
    const noToken = deps(withRides(3), {
      token: async () => {
        throw new Error("revoked");
      },
      fetch: fetchFn as unknown as typeof fetch,
    });
    expect(
      await fetchMyWrappedRideNotesImpl({ year: 2026 }, noToken.d),
    ).toEqual([]);
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

describe("cleanDescription", () => {
  it("collapses whitespace and drops empty or non-string values", () => {
    expect(cleanDescription("  a\n\n  b  ")).toBe("a b");
    expect(cleanDescription("   ")).toBeNull();
    expect(cleanDescription(42)).toBeNull();
  });

  it("caps long descriptions on a word boundary", () => {
    const out = cleanDescription("word ".repeat(200))!;
    expect(out.length).toBeLessThanOrEqual(MAX_NOTE_CHARS + 1);
    expect(out.endsWith("word…")).toBe(true);
  });
});

describe("fetchWrappedAvatarBytesImpl", () => {
  const avatar = (n: number) =>
    `https://dgalywyr863hv.cloudfront.net/pictures/athletes/${n}/large.jpg`;
  function withAvatars(n: number): WrappedData {
    const d = structuredClone(base);
    d.archetype.ladders[0].rows = Array.from({ length: n }, (_, i) => ({
      ...d.archetype.ladders[0].rows[0],
      user_id: `u${i}`,
      avatar_url: avatar(i),
    }));
    return d;
  }

  it("collects every https avatar in the document", () => {
    const urls = wrappedAvatarUrls(withAvatars(3));
    expect([...urls].filter((u) => u.startsWith("https://dgalywyr"))).toEqual([
      avatar(0),
      avatar(1),
      avatar(2),
    ]);
    for (const u of urls) expect(u.startsWith("https://")).toBe(true);
  });

  it("fetches only avatars from the rider's own Wrapped, as data URLs", async () => {
    const { d, fetchFn } = deps(withAvatars(2));
    const out = await fetchWrappedAvatarBytesImpl(
      { year: 2026, urls: [avatar(0), "https://evil.test/x.png", avatar(0)] },
      d,
    );
    expect(Object.keys(out)).toEqual([avatar(0)]);
    expect(out[avatar(0)]).toMatch(/^data:image\/jpeg;base64,/);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn).toHaveBeenCalledWith(avatar(0));
  });

  it("caps the number of fetches and survives failures", async () => {
    const data = withAvatars(MAX_SHARE_AVATARS + 5);
    const { d, fetchFn } = deps(data, {
      fetch: vi.fn(async () => new Response("nope", { status: 404 })) as never,
    });
    const urls = Array.from({ length: MAX_SHARE_AVATARS + 5 }, (_, i) =>
      avatar(i),
    );
    expect(await fetchWrappedAvatarBytesImpl({ year: 2026, urls }, d)).toEqual(
      {},
    );
    expect(d.fetch).toHaveBeenCalledTimes(MAX_SHARE_AVATARS);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("returns {} when the rider has no Wrapped", async () => {
    const { d, fetchFn } = deps(null);
    expect(
      await fetchWrappedAvatarBytesImpl({ year: 2026, urls: [avatar(0)] }, d),
    ).toEqual({});
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
