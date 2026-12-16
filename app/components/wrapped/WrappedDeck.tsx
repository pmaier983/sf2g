/**
 * The Wrapped story card: progress segments, the current slide over its ride
 * photo (or a route-coloured gradient), the SF2G footer, and navigation —
 * tap halves / swipe on touch, Back / Next buttons and arrow keys on desktop.
 * Used by the rider's modal and the admin audit.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useUnit } from "../../lib/useUnit";
import { slidesFor, type SlideKey, type WrappedData } from "../../lib/wrapped";
import { COPY, SLIDE_EYEBROWS } from "../../lib/wrapped-copy";
import { SLIDE_COMPONENTS, type LookbackProps, type VoteProps } from "./slides";

export const SWIPE_THRESHOLD_PX = 40;

export interface WrappedDeckProps {
  data: WrappedData;
  /** strava_activity_id → photo URLs (rider mode only) */
  photos?: Map<number, string[]>;
  /** strava_activity_id → Strava description (rider mode only) */
  notes?: Map<number, string>;
  /** false in audit mode: names are plain text */
  links?: boolean;
  onSlideView?: (key: SlideKey, index: number) => void;
  onComplete?: () => void;
  onShare?: (key: SlideKey, card: HTMLElement) => void;
  sharing?: boolean;
  /** The last slide's vote (results, and onVote when the rider can vote) */
  vote?: VoteProps;
  /** The rider's other years: adds a final look-back slide when non-empty */
  lookback?: LookbackProps;
}

const ROUTE_COLORS: Record<string, [string, string]> = {
  bayway: ["#1d6b1d", "#0c1424"],
  skyline: ["#2a4f9e", "#0c1424"],
  hmbw: ["#b84a00", "#0c1424"],
  royale: ["#8a0000", "#0c1424"],
  fleaway: ["#5b3aa8", "#0c1424"],
  mebw: ["#05788c", "#0c1424"],
  febw: ["#a8306a", "#0c1424"],
};

export function slideBackground(
  data: WrappedData,
  key: SlideKey,
  photos?: Map<number, string[]>,
): { photo: string | null; gradient: string } {
  const [a, b] = ROUTE_COLORS[data.intro.main_route] ?? ["#33415c", "#0c1424"];
  const gradient = `linear-gradient(160deg, ${a} 0%, ${b} 75%)`;
  const id = data.backgrounds[key];
  const photo = id != null ? (photos?.get(id)?.[0] ?? null) : null;
  return { photo, gradient };
}

export function WrappedDeck({
  data,
  photos,
  notes,
  links = true,
  onSlideView,
  onComplete,
  onShare,
  sharing = false,
  vote,
  lookback,
}: WrappedDeckProps) {
  const unit = useUnit();
  const hasLookback =
    (lookback?.years ?? []).filter((y) => y.year !== data.year).length > 0;
  const slides = useMemo(
    () => slidesFor(data, { lookback: hasLookback }),
    [data, hasLookback],
  );
  const [index, setIndex] = useState(0);
  const cardRef = useRef<HTMLDivElement>(null);
  const pointer = useRef<{ x: number; y: number; type: string } | null>(null);
  const key = slides[Math.min(index, slides.length - 1)];
  const last = index >= slides.length - 1;

  useEffect(() => {
    setIndex(0);
  }, [data]);

  useEffect(() => {
    onSlideView?.(key, index);
    if (last) onComplete?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, index]);

  const go = useCallback(
    (delta: number) =>
      setIndex((i) => Math.max(0, Math.min(slides.length - 1, i + delta))),
    [slides.length],
  );

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowRight") {
      e.preventDefault();
      go(1);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      go(-1);
    }
  };

  const onPointerDown = (e: React.PointerEvent) => {
    pointer.current = { x: e.clientX, y: e.clientY, type: e.pointerType };
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const start = pointer.current;
    pointer.current = null;
    if (!start || start.type === "mouse") return;
    if ((e.target as HTMLElement).closest("a, button")) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    if (Math.abs(dx) >= SWIPE_THRESHOLD_PX && Math.abs(dx) > Math.abs(dy)) {
      go(dx < 0 ? 1 : -1);
      return;
    }
    if (Math.abs(dx) < 10 && Math.abs(dy) < 10) {
      const rect = cardRef.current?.getBoundingClientRect();
      if (!rect) return;
      go(e.clientX - rect.left < rect.width / 3 ? -1 : 1);
    }
  };

  const Slide = SLIDE_COMPONENTS[key];
  const bg = slideBackground(data, key, photos);
  const dense =
    key === "yoy" ||
    key === "podiums" ||
    key === "tow" ||
    key === "community" ||
    key === "summary" ||
    key === "lookback" ||
    (key === "archetype" && (data.archetype.ladders?.length ?? 0) > 1);

  return (
    <div className="wr-deck" onKeyDown={onKeyDown}>
      <div
        ref={cardRef}
        className={`wr-card${dense ? " wr-card--dense" : ""}`}
        style={{ ["--wr-gradient" as string]: bg.gradient }}
        onPointerDown={onPointerDown}
        onPointerUp={onPointerUp}
        data-slide={key}
      >
        <div className="wr-bg" aria-hidden="true">
          {bg.photo && (
            <img
              key={bg.photo}
              className="wr-bg__photo"
              src={bg.photo}
              alt=""
              // No crossOrigin: Strava's photo host sends no CORS headers
              // (share images inline the photo server-side instead).
              referrerPolicy="no-referrer"
              onError={(e) =>
                ((e.currentTarget as HTMLImageElement).style.display = "none")
              }
            />
          )}
        </div>
        <div className="wr-scrim" aria-hidden="true" />
        <div className="wr-watermark" aria-hidden="true">
          sf2ging.com
        </div>
        <div className="wr-bars" aria-hidden="true">
          {slides.map((s, i) => (
            <i key={s} className={i <= index ? "on" : ""} />
          ))}
        </div>
        <section
          className="wr-slide"
          aria-roledescription="slide"
          aria-label={`${SLIDE_EYEBROWS[key]} (${index + 1} of ${slides.length})`}
          aria-live="polite"
        >
          <Slide
            data={data}
            unit={unit}
            links={links}
            notes={notes}
            vote={vote}
            lookback={lookback}
          />
        </section>
        <footer className="wr-mark">
          <b>SF2G WRAPPED</b>
          <span>sf2ging.com</span>
        </footer>
      </div>
      <div className="wr-nav" data-share-exclude="true">
        <button type="button" onClick={() => go(-1)} disabled={index === 0}>
          Back
        </button>
        <span>
          {index + 1} / {slides.length}
        </span>
        {onShare && (
          <button
            type="button"
            onClick={() => cardRef.current && onShare(key, cardRef.current)}
            disabled={sharing}
            aria-label={`Share this slide as an image (${COPY.shareText(data.year)})`}
          >
            {sharing ? "…" : "Share"}
          </button>
        )}
        <button
          type="button"
          className="wr-nav__next"
          onClick={() => go(1)}
          disabled={last}
          autoFocus
        >
          Next
        </button>
      </div>
    </div>
  );
}
