/**
 * Stale code after a deploy. Cloudflare serves only the latest build's
 * hashed files, so a tab opened before a deploy fails the first time it
 * lazy-loads a file the deploy replaced ("Importing a module script failed."
 * on Safari). Reloading once fetches the new build. A guard in
 * sessionStorage stops a reload loop when the file is really missing.
 */

const STALE_CHUNK =
  /Importing a module script failed|Failed to fetch dynamically imported module|error loading dynamically imported module|Unable to preload CSS|ChunkLoadError|Loading chunk \S+ failed/i;

const KEY = "sf2g:stale-chunk-reload";
const MIN_GAP_MS = 60_000;

export function isStaleChunkError(error: unknown): boolean {
  const message =
    typeof error === "string"
      ? error
      : error && typeof error === "object" && "message" in error
        ? String((error as { message: unknown }).message)
        : "";
  return STALE_CHUNK.test(message);
}

interface ReloadDeps {
  storage: Pick<Storage, "getItem" | "setItem">;
  reload: () => void;
  now: number;
}

/** Reload the page unless it already did so in the last minute. */
export function reloadOnceForStaleChunk(
  deps: ReloadDeps = {
    storage: window.sessionStorage,
    reload: () => window.location.reload(),
    now: Date.now(),
  },
): boolean {
  try {
    const last = deps.storage.getItem(KEY);
    if (last !== null && deps.now - Number(last) < MIN_GAP_MS) return false;
    deps.storage.setItem(KEY, String(deps.now));
  } catch {
    return false;
  }
  deps.reload();
  return true;
}
