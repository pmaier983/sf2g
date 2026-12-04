/**
 * Wrapped formatting helpers. Snapshot values are SI; display follows the
 * rider's unit toggle (useUnit).
 */
import type { UnitSystem } from "../UnitToggle";

const M_PER_MI = 1609.344;

export function distance(
  meters: number | null | undefined,
  unit: UnitSystem,
  digits = 0,
): string {
  if (meters == null) return "–";
  const v = unit === "km" ? meters / 1000 : meters / M_PER_MI;
  return `${v.toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: digits })} ${unit === "km" ? "km" : "mi"}`;
}

export function distanceNumber(
  meters: number,
  unit: UnitSystem,
  digits = 0,
): string {
  const v = unit === "km" ? meters / 1000 : meters / M_PER_MI;
  return v.toLocaleString("en-US", {
    maximumFractionDigits: digits,
    minimumFractionDigits: digits,
  });
}

export function elevation(
  meters: number | null | undefined,
  unit: UnitSystem,
): string {
  if (meters == null) return "–";
  return unit === "km"
    ? `${Math.round(meters).toLocaleString("en-US")} m`
    : `${Math.round(meters * 3.28084).toLocaleString("en-US")} ft`;
}

export function speed(
  mps: number | null | undefined,
  unit: UnitSystem,
): string {
  if (mps == null) return "–";
  return unit === "km"
    ? `${(mps * 3.6).toFixed(1)} km/h`
    : `${(mps * 2.236936).toFixed(1)} mph`;
}

/** 634 → "10:34" */
export function mmss(seconds: number | null | undefined): string {
  if (seconds == null) return "–";
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** 7173 → "1:59" (h:mm) */
export function hmm(seconds: number | null | undefined): string {
  if (seconds == null) return "–";
  const m = Math.round(seconds / 60);
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
}

/** 122808 → "34 h" */
export function hours(seconds: number | null | undefined): string {
  if (seconds == null) return "–";
  return `${Math.round(seconds / 3600).toLocaleString("en-US")} h`;
}

/** 361 → "6:01 am" */
export function clock(minute: number | null | undefined): string {
  if (minute == null) return "–";
  const m = Math.round(minute);
  const h = Math.floor(m / 60) % 24;
  const ampm = h < 12 ? "am" : "pm";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m % 60).padStart(2, "0")} ${ampm}`;
}

export function watts(w: number | null | undefined): string {
  return w == null ? "–" : `${Math.round(w)} W`;
}

export function pct(x: number | null | undefined, digits = 0): string {
  if (x == null) return "–";
  return `${(x * 100).toFixed(digits)}%`;
}

/** "2026-05-12" → "12 May" */
export function day(iso: string | null | undefined): string {
  if (!iso) return "–";
  const [, m, d] = iso.split("-").map(Number);
  const months = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];
  return `${d} ${months[m - 1]}`;
}

/** "2026-06" → "June" */
export function monthName(
  ym: string | null | undefined,
  short = false,
): string {
  if (!ym) return "–";
  const m = Number(ym.slice(5, 7));
  const long = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ];
  return short ? long[m - 1].slice(0, 3) : long[m - 1];
}

export function int(n: number | null | undefined): string {
  return n == null ? "–" : Math.round(n).toLocaleString("en-US");
}

export function ordinal(n: number): string {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`;
}

/** Least-squares line through (i, v) for non-null values. */
export function trendLine(
  values: (number | null)[],
): { a: number; b: number } | null {
  const pts = values
    .map((v, i) => [i, v] as const)
    .filter((p): p is readonly [number, number] => p[1] != null);
  if (pts.length < 2) return null;
  const n = pts.length;
  const sx = pts.reduce((s, p) => s + p[0], 0);
  const sy = pts.reduce((s, p) => s + p[1], 0);
  const sxx = pts.reduce((s, p) => s + p[0] * p[0], 0);
  const sxy = pts.reduce((s, p) => s + p[0] * p[1], 0);
  const den = n * sxx - sx * sx;
  if (den === 0) return null;
  const b = (n * sxy - sx * sy) / den;
  return { a: (sy - b * sx) / n, b };
}
