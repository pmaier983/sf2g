/**
 * Sharing a slide: native share sheet with the image alone when the browser
 * can share files, otherwise download + copy the image. And the scrim keeps text
 * legible on the brightest possible ride photo.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { deliverShare, type ShareEnv } from "../share";

const blob = new Blob(["png"], { type: "image/png" });

function env(over: Partial<ShareEnv> = {}) {
  return {
    download: vi.fn(),
    copyImage: vi.fn(async () => undefined),
    ...over,
  } satisfies ShareEnv;
}

describe("deliverShare", () => {
  it("shares the PNG alone, no link, when files can be shared", async () => {
    const share = vi.fn(async (_d: ShareData) => undefined);
    const e = env({ canShare: () => true, share });
    expect(await deliverShare(blob, "a.png", "My SF2G Wrapped", e)).toBe(
      "share",
    );
    const data = share.mock.calls[0][0] as ShareData;
    expect(data.files?.[0].name).toBe("a.png");
    expect(data.files?.[0].type).toBe("image/png");
    // A URL or text makes many apps (iOS Messages, WhatsApp) send only that.
    expect(data.url).toBeUndefined();
    expect(data.text).toBeUndefined();
    expect(e.download).not.toHaveBeenCalled();
  });

  it("treats closing the share sheet as done", async () => {
    const abort = Object.assign(new Error("x"), { name: "AbortError" });
    const e = env({
      canShare: () => true,
      share: vi.fn(async () => Promise.reject(abort)),
    });
    expect(await deliverShare(blob, "a.png", "t", e)).toBe("share");
    expect(e.download).not.toHaveBeenCalled();
  });

  it("downloads and copies the image when the share sheet fails", async () => {
    const e = env({
      canShare: () => true,
      share: vi.fn(async () => Promise.reject(new Error("no"))),
    });
    expect(await deliverShare(blob, "a.png", "t", e)).toBe("download_copied");
    expect(e.download).toHaveBeenCalledWith(blob, "a.png");
    expect(e.copyImage).toHaveBeenCalledWith(blob);
  });

  it("downloads when files cannot be shared (desktop)", async () => {
    const share = vi.fn();
    const e = env({ canShare: () => false, share });
    expect(await deliverShare(blob, "a.png", "t", e)).toBe("download_copied");
    expect(share).not.toHaveBeenCalled();
  });

  it("still downloads when the clipboard is blocked", async () => {
    const e = env({
      copyImage: vi.fn(async () => Promise.reject(new Error("denied"))),
    });
    expect(await deliverShare(blob, "a.png", "t", e)).toBe("download");
    expect(e.download).toHaveBeenCalled();
  });
});

// --- scrim contrast ----------------------------------------------------------

type RGB = [number, number, number];
const lum = ([r, g, b]: RGB) => {
  const c = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(b);
};
const contrast = (a: RGB, b: RGB) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const hex = (h: string): RGB =>
  [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as RGB;

describe("scrim", () => {
  const css = readFileSync(
    new URL("../../../styles/wrapped.css", import.meta.url),
    "utf8",
  );
  const scrim = css.match(/\.wr-scrim\s*\{[^}]*\}/)![0];
  const stops = [
    ...scrim.matchAll(/rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)/g),
  ].map((m) => ({ rgb: [+m[1], +m[2], +m[3]] as RGB, a: +m[4] }));
  const token = (name: string) =>
    hex(css.match(new RegExp(`--wr-${name}:\\s*(#[0-9a-f]{6})`, "i"))![1]);
  const white: RGB = [255, 255, 255];

  it("keeps text readable over a pure white photo at every stop", () => {
    expect(stops.length).toBeGreaterThanOrEqual(2);
    for (const { rgb, a } of stops) {
      const bg = rgb.map((v, i) => v * a + white[i] * (1 - a)) as RGB;
      expect(contrast(token("ink"), bg)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(token("mute"), bg)).toBeGreaterThanOrEqual(3);
    }
  });
});
