/**
 * Share a Wrapped slide as an image (Phase 5). html-to-image is loaded on
 * first use so it stays out of the main bundle.
 */

export type ShareMethod = "share" | "download" | "failed";

export interface ShareEnv {
  canShare?: (data: ShareData) => boolean;
  share?: (data: ShareData) => Promise<void>;
  download: (blob: Blob, filename: string) => void;
  copyLink: (url: string) => Promise<void>;
}

export const SHARE_URL = "https://sf2ging.com";

/** Output size of a shared slide (9:16 story). */
export const SHARE_WIDTH = 1080;
export const SHARE_HEIGHT = 1920;

export function browserShareEnv(): ShareEnv {
  return {
    canShare:
      typeof navigator !== "undefined" &&
      typeof navigator.canShare === "function"
        ? (d) => navigator.canShare(d)
        : undefined,
    share:
      typeof navigator !== "undefined" && typeof navigator.share === "function"
        ? (d) => navigator.share(d)
        : undefined,
    download: (blob, filename) => {
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    },
    copyLink: async (url) => {
      await navigator.clipboard?.writeText(url);
    },
  };
}

/**
 * Native share sheet with the PNG when the browser can share files;
 * otherwise download the PNG and copy the link.
 */
export async function deliverShare(
  blob: Blob,
  filename: string,
  text: string,
  env: ShareEnv,
): Promise<ShareMethod> {
  const file = new File([blob], filename, { type: "image/png" });
  const data: ShareData = { files: [file], text, url: SHARE_URL };
  if (env.canShare && env.share && env.canShare(data)) {
    try {
      await env.share(data);
      return "share";
    } catch (err) {
      // The rider closed the share sheet: nothing to do.
      if ((err as { name?: string })?.name === "AbortError") return "share";
    }
  }
  env.download(blob, filename);
  try {
    await env.copyLink(SHARE_URL);
  } catch {
    // clipboard blocked: the download still happened
  }
  return "download";
}

/** Render a slide element to a 1080×1920 PNG. */
export async function renderSlidePng(node: HTMLElement): Promise<Blob> {
  const { toBlob } = await import("html-to-image");
  const rect = node.getBoundingClientRect();
  const pixelRatio = SHARE_WIDTH / Math.max(rect.width, 1);
  node.classList.add("wr-card--sharing");
  try {
    const blob = await toBlob(node, {
      pixelRatio,
      cacheBust: true,
      filter: (el) =>
        !(el instanceof HTMLElement && el.dataset.shareExclude === "true"),
    });
    if (!blob) throw new Error("empty image");
    return blob;
  } finally {
    node.classList.remove("wr-card--sharing");
  }
}
