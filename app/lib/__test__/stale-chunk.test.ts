/**
 * After a deploy, a tab opened earlier asks for code files the deploy
 * replaced ("Importing a module script failed." on Safari). The app reloads
 * once to pick up the new build instead of showing the error page.
 */
import { describe, expect, it, vi } from "vitest";
import { isStaleChunkError, reloadOnceForStaleChunk } from "../stale-chunk";

function memoryStorage(): Pick<Storage, "getItem" | "setItem"> {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
  };
}

describe("isStaleChunkError", () => {
  it.each([
    "Importing a module script failed.", // Safari
    "Failed to fetch dynamically imported module: https://sf2ging.com/assets/x.js", // Chrome
    "error loading dynamically imported module: https://sf2ging.com/assets/x.js", // Firefox
    "Unable to preload CSS for /assets/x.css", // Vite
  ])("recognises %s", (message) => {
    expect(isStaleChunkError(new Error(message))).toBe(true);
    expect(isStaleChunkError(new TypeError(message))).toBe(true);
  });

  it("ignores other errors", () => {
    expect(isStaleChunkError(new Error("Failed to fetch leaderboard"))).toBe(
      false,
    );
    expect(isStaleChunkError("Importing a module script failed.")).toBe(true);
    expect(isStaleChunkError(null)).toBe(false);
  });
});

describe("reloadOnceForStaleChunk", () => {
  it("reloads once, then not again within a minute (no reload loop)", () => {
    const storage = memoryStorage();
    const reload = vi.fn();
    expect(reloadOnceForStaleChunk({ storage, reload, now: 1_000 })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(reloadOnceForStaleChunk({ storage, reload, now: 30_000 })).toBe(
      false,
    );
    expect(reload).toHaveBeenCalledTimes(1);
    // A later deploy can reload again.
    expect(reloadOnceForStaleChunk({ storage, reload, now: 120_000 })).toBe(
      true,
    );
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("does not reload when storage is unavailable", () => {
    const reload = vi.fn();
    const storage = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(reloadOnceForStaleChunk({ storage, reload, now: 1 })).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });
});
