/**
 * Share images: WebKit (Safari, and every iPhone browser) leaves the slide's
 * background layer out of the first html-to-image render, so the shared
 * image had no ride photo. Rendering twice fixes it.
 */
import { describe, expect, it, vi } from "vitest";
import { renderSlidePng } from "../share";

const { toBlob } = vi.hoisted(() => ({ toBlob: vi.fn() }));
vi.mock("html-to-image", () => ({ toBlob }));

describe("renderSlidePng", () => {
  it("renders twice and keeps the second image (WebKit drops the background on the first)", async () => {
    const first = new Blob(["first"], { type: "image/png" });
    const second = new Blob(["second"], { type: "image/png" });
    toBlob.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const node = document.createElement("div");
    expect(await renderSlidePng(node)).toBe(second);
    expect(toBlob).toHaveBeenCalledTimes(2);
    // Same options both times: a low-resolution warm-up does not help.
    expect(toBlob.mock.calls[0][1]).toEqual(toBlob.mock.calls[1][1]);
    expect(node.classList.contains("wr-card--sharing")).toBe(false);
  });

  it("still returns the image when the warm-up pass fails", async () => {
    toBlob.mockReset();
    const blob = new Blob(["ok"], { type: "image/png" });
    toBlob
      .mockRejectedValueOnce(new Error("decode"))
      .mockResolvedValueOnce(blob);
    expect(await renderSlidePng(document.createElement("div"))).toBe(blob);
  });
});
