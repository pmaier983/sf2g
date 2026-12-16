/**
 * Small Wrapped building blocks: medals, the Certified seal, the PR badge,
 * company glyphs, rider links and the monthly line chart.
 */
import { Link } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import { COMPANY_ICON_SVGS } from "../../lib/company-icons";
import { COMPANY_COLORS, COMPANY_LABELS } from "../../lib/office-locations";
import type { DestinationCompany } from "../../lib/database.types";
import type { WrappedPerson } from "../../lib/wrapped";
import { trendLine } from "./format";

export function Medal({ rank }: { rank: number }) {
  if (rank > 3) return <span className="wr-rank">{rank}</span>;
  const cls = rank === 1 ? "gold" : rank === 2 ? "silver" : "bronze";
  return (
    <span className={`wr-medal wr-medal--${cls}`} aria-label={`rank ${rank}`}>
      {rank}
    </span>
  );
}

export function Seal({ size = 44 }: { size?: number }) {
  return (
    <svg
      className="wr-seal"
      width={size}
      height={size}
      viewBox="0 0 48 48"
      aria-hidden="true"
    >
      <path
        fill="var(--wr-gold)"
        d="M24 2l4.6 4.2 6.2-.9 2.3 5.8 5.8 2.3-.9 6.2L46 24l-4.2 4.6.9 6.2-5.8 2.3-2.3 5.8-6.2-.9L24 46l-4.6-4.2-6.2.9-2.3-5.8-5.8-2.3.9-6.2L2 24l4.2-4.6-.9-6.2 5.8-2.3 2.3-5.8 6.2.9z"
      />
      <path
        d="M15 24.5l6 6 12-13"
        fill="none"
        stroke="var(--wr-night)"
        strokeWidth="4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Our own gold "PR" badge (not Strava's trophy artwork). */
export function PrBadge() {
  return (
    <span className="wr-pr" title="Personal best">
      PR
    </span>
  );
}

export function CompanyGlyph({ company }: { company: string | null }) {
  if (!company || !(company in COMPANY_ICON_SVGS)) return null;
  const c = company as DestinationCompany;
  return (
    <span
      className="wr-co"
      style={{ background: COMPANY_COLORS[c] }}
      aria-label={COMPANY_LABELS[c]}
    >
      <svg
        viewBox="0 0 24 24"
        width="26"
        height="26"
        dangerouslySetInnerHTML={{ __html: COMPANY_ICON_SVGS[c] }}
      />
    </span>
  );
}

export function companyLabel(company: string | null): string {
  return (company && COMPANY_LABELS[company as DestinationCompany]) || "Office";
}

/** Another rider's name, linking to their profile (plain text in audit/share). */
export function Rider({
  person,
  linked = true,
}: {
  person: WrappedPerson;
  linked?: boolean;
}) {
  if (!linked) return <b>{person.name}</b>;
  return (
    <Link
      to="/profile/$userId"
      params={{ userId: person.user_id }}
      className="wr-rider"
    >
      {person.name}
    </Link>
  );
}

export function Avatar({
  person,
  size = 28,
}: {
  person: WrappedPerson;
  size?: number;
}) {
  // A broken or expired avatar URL falls back to the initial.
  const [failed, setFailed] = useState(false);
  if (!person.avatar_url || failed) {
    return (
      <span
        className="wr-avatar wr-avatar--empty"
        style={{ width: size, height: size, fontSize: Math.round(size * 0.45) }}
      >
        {person.name.slice(0, 1)}
      </span>
    );
  }
  return (
    <img
      className="wr-avatar"
      src={person.avatar_url}
      alt=""
      width={size}
      height={size}
      // No crossOrigin: Strava's avatar host sends no CORS headers, so a CORS
      // request fails and the avatar never shows. Share images inline them
      // through fetchWrappedAvatarBytes instead.
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  );
}

/** Overlapping profile photos (+N when there are more than `max`). */
export function Faces({
  people,
  size = 26,
  max = 12,
}: {
  people: WrappedPerson[];
  size?: number;
  max?: number;
}) {
  if (people.length === 0) return null;
  const shown = people.slice(0, max);
  const more = people.length - shown.length;
  return (
    <span
      className="wr-faces"
      role="img"
      aria-label={people.map((p) => p.name).join(", ")}
    >
      {shown.map((p) => (
        <Avatar key={p.user_id} person={p} size={size} />
      ))}
      {more > 0 && (
        <span className="wr-faces__more" style={{ height: size }}>
          +{more}
        </span>
      )}
    </span>
  );
}

export function Stat({ value, label }: { value: ReactNode; label: ReactNode }) {
  return (
    <div className="wr-stat">
      <b>{value}</b>
      <span>{label}</span>
    </div>
  );
}

/**
 * A small monthly line chart with a dashed least-squares trend line and an
 * optional faint previous-year line. Inline SVG so it renders in share images.
 */
export function TrendChart({
  title,
  caption,
  labels,
  values,
  previous,
  lowerIsBetter = false,
}: {
  title: string;
  caption: string;
  labels: string[];
  values: (number | null)[];
  previous?: (number | null)[];
  lowerIsBetter?: boolean;
}) {
  const W = 300;
  const H = 60;
  const all = [...values, ...(previous ?? [])].filter(
    (v): v is number => v != null,
  );
  if (all.length < 2) return null;
  let min = Math.min(...all);
  let max = Math.max(...all);
  if (max - min < 1e-9) {
    min -= 1;
    max += 1;
  }
  const n = Math.max(values.length, 2);
  const x = (i: number) => (i / (n - 1)) * W;
  // Higher on the chart = better.
  const y = (v: number) => {
    const t = (v - min) / (max - min);
    return lowerIsBetter ? 4 + t * (H - 8) : H - 4 - t * (H - 8);
  };
  const path = (vs: (number | null)[]) =>
    vs
      .map((v, i) =>
        v == null ? null : `${x(i).toFixed(1)},${y(v).toFixed(1)}`,
      )
      .filter(Boolean)
      .join(" ");
  const t = trendLine(values);
  return (
    <figure className="wr-chart">
      <header>
        <b>{title}</b>
        <span>{caption}</span>
      </header>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`${title}: ${caption}`}
      >
        {previous && (
          <polyline
            points={path(previous)}
            fill="none"
            stroke="var(--wr-mute)"
            strokeOpacity="0.45"
            strokeWidth="1.5"
            vectorEffect="non-scaling-stroke"
          />
        )}
        <polyline
          points={path(values)}
          fill="none"
          stroke="var(--wr-dawn)"
          strokeWidth="2.5"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
        {t && (
          <line
            x1={x(0)}
            y1={y(t.a)}
            x2={x(n - 1)}
            y2={y(t.a + t.b * (n - 1))}
            stroke="var(--wr-ink)"
            strokeOpacity="0.7"
            strokeDasharray="4 4"
            strokeWidth="1.5"
            vectorEffect="non-scaling-stroke"
          />
        )}
      </svg>
      <div className="wr-axis">
        <span>{labels[0]}</span>
        <span>{labels[labels.length - 1]}</span>
      </div>
    </figure>
  );
}
