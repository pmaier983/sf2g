/**
 * Share a Wrapped slide as an image (Phase 5). html-to-image is loaded on
 * first use so it stays out of the main bundle.
 */

export type ShareMethod = "share" | "download" | "download_copied" | "failed";

export interface ShareEnv {
  canShare?: (data: ShareData) => boolean;
  share?: (data: ShareData) => Promise<void>;
  download: (blob: Blob, filename: string) => void;
  /** Put the PNG on the clipboard (desktop: paste it straight into a chat). */
  copyImage: (blob: Blob) => Promise<void>;
}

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
    copyImage: async (blob) => {
      if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write)
        throw new Error("no image clipboard");
      await navigator.clipboard.write([
        new ClipboardItem({ [blob.type || "image/png"]: blob }),
      ]);
    },
  };
}

/**
 * Native share sheet with the PNG alone when the browser can share files (no
 * text or link: with a URL, many apps share only the link and drop the
 * image); otherwise download the PNG and put it on the clipboard.
 */
export async function deliverShare(
  blob: Blob,
  filename: string,
  title: string,
  env: ShareEnv,
): Promise<ShareMethod> {
  const file = new File([blob], filename, { type: "image/png" });
  const data: ShareData = { files: [file], title };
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
    await env.copyImage(blob);
    return "download_copied";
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
  const options = {
    pixelRatio,
    cacheBust: true,
    filter: (el: Node) =>
      !(el instanceof HTMLElement && el.dataset.shareExclude === "true"),
  };
  node.classList.add("wr-card--sharing");
  try {
    // WebKit (Safari, every iPhone browser) leaves out the background layer,
    // photo and gradient, on the first render of a node; the second is right.
    // A low-resolution warm-up does not help, so render twice in full.
    await toBlob(node, options).catch(() => null);
    const blob = await toBlob(node, options);
    if (!blob) throw new Error("empty image");
    return blob;
  } finally {
    node.classList.remove("wr-card--sharing");
  }
}
