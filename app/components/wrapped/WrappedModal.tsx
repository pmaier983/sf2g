/**
 * SF2G Wrapped modal (docs/wrapped/PLAN.md Phase 4), mounted once in
 * __root.tsx.
 *
 * Auto-opens the newest published year from 15 December to 15 January (LA),
 * unless dismissed. Closing by any means records the dismissal server-side,
 * so it never auto-opens again on any device. /wrapped, the profile and the
 * mobile menu reopen any year (event `sf2g:open-wrapped`).
 *
 * Preview (`openWrapped(year, { preview: true })`, the admin-only "Preview as
 * me" button on /wrapped-audit) opens the admin's own deck for an unpublished
 * year with photos and sharing, but records no dismissal and no analytics.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { currentUserQueryOptions } from "../../queries/user";
import {
  myWrappedNotesQueryOptions,
  myWrappedPhotosQueryOptions,
  myWrappedQueryOptions,
  myWrappedStatusQueryOptions,
  wrappedVotesQueryOptions,
} from "../../queries/wrapped";
import {
  shouldAutoOpen,
  type SlideKey,
  type VoteChoice,
} from "../../lib/wrapped";
import { COPY } from "../../lib/wrapped-copy";
import { trackEvent } from "../../lib/analytics";
import { WrappedDeck } from "./WrappedDeck";
import { browserShareEnv, deliverShare, renderSlidePng } from "./share";

export const OPEN_WRAPPED_EVENT = "sf2g:open-wrapped";

export function openWrapped(year: number, opts: { preview?: boolean } = {}) {
  window.dispatchEvent(
    new CustomEvent(OPEN_WRAPPED_EVENT, {
      detail: { year, preview: opts.preview === true },
    }),
  );
}

/** Native <dialog> shell shared by the rider modal and the admin audit. */
export function WrappedDialog({
  open,
  onClose,
  label,
  children,
}: {
  open: boolean;
  onClose: () => void;
  label: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      if (typeof d.showModal === "function") d.showModal();
      else d.setAttribute("open", "");
    } else if (!open && d.open) {
      if (typeof d.close === "function") d.close();
      else d.removeAttribute("open");
    }
  }, [open]);
  if (!open) return null;
  return (
    <dialog
      ref={ref}
      className="wr-dialog"
      aria-label={label}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      <button
        type="button"
        className="wr-close"
        onClick={onClose}
        aria-label="Close SF2G Wrapped"
      >
        ✕
      </button>
      {children}
    </dialog>
  );
}

type OpenState = {
  year: number;
  source: "auto" | "button" | "preview";
} | null;

export function WrappedModal() {
  const qc = useQueryClient();
  const [mounted, setMounted] = useState(false);
  const [open, setOpen] = useState<OpenState>(null);
  const autoChecked = useRef(false);
  const { data: user } = useQuery({
    ...currentUserQueryOptions(),
    enabled: mounted,
  });
  const { data: status } = useQuery({
    ...myWrappedStatusQueryOptions(),
    enabled: mounted && !!user,
  });
  const year = open?.year ?? 0;
  const preview = open?.source === "preview";
  const { data, isLoading } = useQuery({
    ...myWrappedQueryOptions(year, preview),
    enabled: !!open,
  });
  const { data: photoList } = useQuery({
    ...myWrappedPhotosQueryOptions(year, preview),
    enabled: !!open && !!data,
  });
  const { data: noteList } = useQuery({
    ...myWrappedNotesQueryOptions(year, preview),
    enabled: !!open && !!data?.memorable,
  });
  const notes = useMemo(
    () =>
      new Map(
        (noteList ?? []).map((n) => [n.strava_activity_id, n.description]),
      ),
    [noteList],
  );
  const photos = useMemo(
    () => new Map((photoList ?? []).map((p) => [p.strava_activity_id, p.urls])),
    [photoList],
  );
  const { data: votes } = useQuery({
    ...wrappedVotesQueryOptions(year),
    enabled: !!open && !!data,
  });
  const castVote = useMutation({
    mutationFn: async (choice: VoteChoice) => {
      const { castWrappedVote } = await import("../../server/wrapped");
      return castWrappedVote({ data: { year, choice } });
    },
    onSuccess: (results) => {
      qc.setQueryData(wrappedVotesQueryOptions(year).queryKey, results);
      track("wrapped_voted", { year, choice: results?.mine });
    },
  });

  useEffect(() => setMounted(true), []);

  // Auto-open once per page load when a published, undismissed year is fresh.
  useEffect(() => {
    if (!status || autoChecked.current) return;
    autoChecked.current = true;
    const due = shouldAutoOpen(status, new Date());
    if (due) setOpen({ year: due.year, source: "auto" });
  }, [status]);

  // Profile button / DevTools.
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{ year?: number; preview?: boolean }>)
        .detail;
      const y = Number(detail?.year);
      if (Number.isInteger(y))
        setOpen({ year: y, source: detail?.preview ? "preview" : "button" });
    };
    window.addEventListener(OPEN_WRAPPED_EVENT, handler);
    return () => window.removeEventListener(OPEN_WRAPPED_EVENT, handler);
  }, []);

  // Analytics, keeping admin previews out of the rider numbers.
  const track = useCallback(
    (event: string, props: Record<string, unknown>) => {
      if (!preview) trackEvent(event, props);
    },
    [preview],
  );

  useEffect(() => {
    if (open && data)
      track("wrapped_opened", { year: open.year, source: open.source });
  }, [open, data, track]);

  const dismiss = useMutation({
    mutationFn: async (y: number) => {
      const { dismissWrapped } = await import("../../server/wrapped");
      return dismissWrapped({ data: { year: y } });
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["wrappedStatus"] }),
  });

  const close = useCallback(() => {
    if (!open) return;
    if (open.source !== "preview") {
      const already = status?.find((s) => s.year === open.year)?.dismissed;
      if (!already) dismiss.mutate(open.year);
      trackEvent("wrapped_dismissed", { year: open.year, source: open.source });
    }
    setOpen(null);
  }, [open, status, dismiss]);

  // Look back: the rider's other years, newest first. Opening one counts as
  // having seen the current year (records its dismissal, like closing).
  const otherYears = useMemo(
    () =>
      preview || !open
        ? []
        : (status ?? []).filter((s) => s.year !== open.year),
    [status, open, preview],
  );
  const switchTo = useCallback(
    (y: number) => {
      if (!open) return;
      const already = status?.find((s) => s.year === open.year)?.dismissed;
      if (!already) dismiss.mutate(open.year);
      track("wrapped_lookback", { from: open.year, to: y });
      setOpen({ year: y, source: "button" });
    },
    [open, status, dismiss, track],
  );

  const [sharing, setSharing] = useState(false);
  const share = useCallback(
    async (key: SlideKey, card: HTMLElement) => {
      if (!data) return;
      setSharing(true);
      try {
        await inlinePhotoForShare(
          card,
          data.year,
          data.backgrounds[key],
          preview,
        );
        await inlineAvatarsForShare(card, data.year, preview);
        const blob = await renderSlidePng(card);
        const method = await deliverShare(
          blob,
          `sf2g-wrapped-${data.year}-${key}.png`,
          COPY.shareText(data.year),
          browserShareEnv(),
        );
        if (method !== "share") {
          const { toast } = await import("../Toast");
          toast.success(
            method === "download_copied"
              ? "Image saved and copied. Paste it anywhere."
              : "Image saved.",
          );
        }
        track("wrapped_shared", { year: data.year, slide: key, method });
      } catch {
        const { toast } = await import("../Toast");
        toast.error("Couldn't make the image. Try a screenshot instead.");
        track("wrapped_shared", {
          year: data.year,
          slide: key,
          method: "failed",
        });
      } finally {
        setSharing(false);
      }
    },
    [data, preview, track],
  );

  if (!mounted || !open) return null;
  return (
    <WrappedDialog
      open={!!open}
      onClose={close}
      label={`SF2G Wrapped ${open.year}`}
    >
      {preview && (
        <div className="wr-audit-banner">Preview, only you can see this</div>
      )}
      {data ? (
        <WrappedDeck
          data={data}
          photos={photos}
          notes={notes}
          onSlideView={(key, index) =>
            track("wrapped_slide_viewed", {
              year: open.year,
              slide: key,
              index,
            })
          }
          onComplete={() => track("wrapped_completed", { year: open.year })}
          onShare={share}
          sharing={sharing}
          vote={{
            results: votes,
            onVote: (c) => castVote.mutate(c),
            busy: castVote.isPending,
          }}
          lookback={{ years: otherYears, onOpen: switchTo }}
        />
      ) : (
        <div className="wr-loading">
          {isLoading
            ? "Loading your year…"
            : preview
              ? "No snapshot for you this year. Generate it first."
              : "Loading your year…"}
        </div>
      )}
    </WrappedDialog>
  );
}

/**
 * Swap the slide's avatars for data URLs (Strava's avatar host sends no CORS
 * headers, so the canvas cannot read them). Any that fail become the initial.
 */
async function inlineAvatarsForShare(
  card: HTMLElement,
  year: number,
  preview = false,
) {
  const imgs = [...card.querySelectorAll<HTMLImageElement>("img.wr-avatar")];
  const urls = imgs.map((i) => i.src).filter((u) => u.startsWith("https://"));
  if (urls.length === 0) return;
  let map: Record<string, string> = {};
  try {
    const { fetchWrappedAvatarBytes } = await import("../../server/wrapped");
    map = await fetchWrappedAvatarBytes({ data: { year, urls, preview } });
  } catch {
    // fall through: every avatar is hidden below
  }
  await Promise.all(
    imgs.map(async (img) => {
      const d = map[img.src];
      if (d) {
        img.src = d;
        await img.decode().catch(() => undefined);
      } else if (img.src.startsWith("https://")) {
        img.style.visibility = "hidden";
      }
    }),
  );
}

/**
 * Swap the slide's Strava photo for a same-origin data URL before rendering
 * the PNG (a canvas cannot export a cross-origin image without CORS).
 */
async function inlinePhotoForShare(
  card: HTMLElement,
  year: number,
  activityId?: number,
  preview = false,
) {
  const img = card.querySelector<HTMLImageElement>(".wr-bg__photo");
  if (!img || activityId == null || img.src.startsWith("data:")) return;
  try {
    const { fetchWrappedPhotoBytes } = await import("../../server/wrapped");
    const dataUrl = await fetchWrappedPhotoBytes({
      data: { year, strava_activity_id: activityId, preview },
    });
    if (dataUrl) {
      img.src = dataUrl;
      await img.decode().catch(() => undefined);
    } else {
      img.style.display = "none";
    }
  } catch {
    img.style.display = "none";
  }
}
