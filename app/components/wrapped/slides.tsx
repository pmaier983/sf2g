/**
 * One component per Wrapped slide (docs/wrapped/PLAN.md §5.0). Each renders
 * only its content; WrappedDeck adds the photo, scrim, progress and footer.
 * Every slide must render with every optional block null.
 */
import { Link } from "@tanstack/react-router";
import type { UnitSystem } from "../UnitToggle";
import type {
  ArchetypeLadder,
  Badge,
  FitnessHeadline,
  LadderMetric,
  LadderRow,
  Podium,
  WrappedData,
  YoyRow,
} from "../../lib/wrapped";
import {
  archetypeBlurb,
  archetypeTitle,
  BADGE_TITLES,
  COPY,
  IMPROVEMENT_LABELS,
  ladderTitle,
  MEMORABLE_REASONS,
  PODIUM_TITLES,
  routeName,
  SLIDE_EYEBROWS,
  YOY_LABELS,
} from "../../lib/wrapped-copy";
import * as f from "./format";
import {
  Avatar,
  CompanyGlyph,
  companyLabel,
  Medal,
  PrBadge,
  Rider,
  Seal,
  Stat,
  TrendChart,
} from "./parts";

export interface SlideProps {
  data: WrappedData;
  unit: UnitSystem;
  /** false in audit mode and share images: names are plain text */
  links: boolean;
  /** strava_activity_id → Strava description, fetched live (rider mode only) */
  notes?: Map<number, string>;
}

// ---------------------------------------------------------------------------
// 1. Intro
// ---------------------------------------------------------------------------
export function IntroSlide({ data, unit }: SlideProps) {
  const i = data.intro;
  const h = i.highlight_ride;
  if (data.summary.short && h) {
    const others = h.group_size - 1;
    return (
      <>
        <p className="wr-eyebrow">Your {data.year}</p>
        <h2>
          You rode <em>{routeName(h.route)}</em>
          {others > 0
            ? ` with ${others} other${others === 1 ? "" : "s"}`
            : ""}{" "}
          on {f.day(h.ride_date)}.
        </h2>
        <p>
          {i.rides === 1 ? "One SF2G" : `${i.rides} SF2Gs`},{" "}
          {f.distance(i.distance_meters, unit)}.{" "}
          {i.first_year ? "Your first year of SF2G." : ""}
        </p>
      </>
    );
  }
  const earthPct = i.earth_fraction * 100;
  return (
    <>
      <p className="wr-eyebrow">Your {data.year}</p>
      <div className="wr-big">{f.int(i.rides)}</div>
      <h2>
        SF2Gs
        {i.first_year ? (
          <>
            {" "}
            in your <em>first year</em>
          </>
        ) : null}
      </h2>
      <p>
        That's{" "}
        <b>{earthPct >= 10 ? earthPct.toFixed(0) : earthPct.toFixed(1)}%</b> of
        the way around the Earth, and <b>{i.everests.toFixed(1)}</b> Everests of
        climbing.
      </p>
      {i.ai_chip_hours != null && (
        <p className="wr-sub">
          You put out {i.energy_kwh?.toFixed(1)} kWh: enough to run a
          data-centre AI chip (about 700 W) for {f.int(i.ai_chip_hours)} hours.
        </p>
      )}
      <div className="wr-grid">
        <Stat
          value={f.distance(i.distance_meters, unit)}
          label="SF2G distance"
        />
        <Stat value={f.elevation(i.elevation_meters, unit)} label="climbed" />
        <Stat value={f.hours(i.moving_seconds)} label="in the saddle" />
        <Stat value={f.int(i.ride_days)} label="ride days" />
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// 2. Archetype (+ ladder, + Certified seal)
// ---------------------------------------------------------------------------
function badgeReason(b: Badge, unit: UnitSystem): string {
  if (b.key === "majority") return "Most of your riding is SF2G";
  const basis =
    b.basis === "distance" ? (unit === "km" ? "kilometres" : "miles") : "rides";
  const pctLabel = b.key === "top_10" ? "Top 10%" : "Top 25%";
  return `${pctLabel} by ${basis}: #${b.rank} of ${b.of} riders`;
}

export function ladderValue(
  metric: LadderMetric,
  v: number,
  unit: UnitSystem,
): string {
  switch (metric) {
    case "speed":
      return f.speed(v, unit);
    case "start_minute":
      return f.clock(v);
    case "rides_gained":
      return `+${f.int(v)}`;
    default:
      return f.int(v);
  }
}

/**
 * A leaderboard as a podium: 2nd, 1st, 3rd on steps with avatars, then the
 * next `listMax` places as rows, then the rider's own row when lower.
 */
export function LadderPodium({
  ladder,
  unit,
  links,
  listMax,
}: {
  ladder: ArchetypeLadder;
  unit: UnitSystem;
  links: boolean;
  listMax: number;
}) {
  const title = ladderTitle(ladder.metric, ladder.route);
  const top = ladder.rows.slice(0, 3);
  const rest = ladder.rows.slice(3);
  const shown = rest.slice(0, listMax);
  const me = rest.slice(listMax).find((r) => r.me);
  const order = [top[1], top[0], top[2]].filter((r): r is LadderRow => !!r);
  const value = (v: number) => ladderValue(ladder.metric, v, unit);
  return (
    <div className="wr-ladder" aria-label={title}>
      <p className="wr-label">{title}</p>
      <div className="wr-pod">
        {order.map((r) => {
          const place = top.indexOf(r) + 1;
          return (
            <div
              key={r.user_id}
              className={`wr-pod__col wr-pod__col--${place}${r.me ? " wr-pod__col--me" : ""}`}
            >
              <Avatar person={r} size={place === 1 ? 52 : 40} />
              <span className="wr-pod__name">
                {r.me ? <b>You</b> : <Rider person={r} linked={links} />}
              </span>
              <span className="wr-pod__value">{value(r.value)}</span>
              <div className="wr-pod__step">
                <Medal rank={r.rank} />
              </div>
            </div>
          );
        })}
      </div>
      {[...shown, ...(me ? [me] : [])].map((r) => (
        <div key={r.user_id} className={`wr-row${r.me ? " wr-row--me" : ""}`}>
          <span className="wr-row__who">
            <Medal rank={r.rank} />
            <Avatar person={r} size={22} />
            {r.me ? <b>You</b> : <Rider person={r} linked={links} />}
          </span>
          <span>{value(r.value)}</span>
        </div>
      ))}
    </div>
  );
}

export function ArchetypeSlide({ data, unit, links }: SlideProps) {
  const a = data.archetype;
  const s = data.share_of_riding;
  const badge = s.badges[0] ?? null;
  const vsAvg =
    s.community_avg_distance > 0
      ? s.my_distance / s.community_avg_distance
      : null;
  return (
    <>
      <p className="wr-eyebrow">You are</p>
      <h2>{archetypeTitle(a.key, a.route)}</h2>
      {a.secondary && (
        <p className="wr-sub">
          Part-time {archetypeTitle(a.secondary, a.route)}
        </p>
      )}
      <p>{archetypeBlurb(a.key, a.route)}</p>
      {(a.ladders ?? []).map((l) => (
        <LadderPodium
          key={l.archetype}
          ladder={l}
          unit={unit}
          links={links}
          // Two leaderboards share the card: podiums only (plus "You").
          listMax={(a.ladders?.length ?? 0) > 1 ? 0 : 4}
        />
      ))}
      {badge ? (
        <div className="wr-certified">
          <Seal />
          <div>
            <b>{BADGE_TITLES[badge.key]}</b>
            <span>{badgeReason(badge, unit)}</span>
          </div>
        </div>
      ) : null}
      <p className="wr-sub">
        {f.pct(s.sf2g_share_distance)} of your riding was SF2G
        {vsAvg != null && vsAvg >= 1.05
          ? `, ${vsAvg.toFixed(1)}× the community average.`
          : `, ${f.distance(s.my_distance, unit)} in all.`}
      </p>
    </>
  );
}

// ---------------------------------------------------------------------------
// 3. Fitness
// ---------------------------------------------------------------------------
function headlineText(h: FitnessHeadline, betterCount: number): string {
  switch (h.key) {
    case "mussel_rock":
      return `${f.mmss(h.seconds)} off Mussel Rock`;
    case "best_month":
      return `Your strongest month was ${f.monthName(h.month)}`;
    default:
      return betterCount > 1
        ? COPY.fitnessYes(betterCount)
        : `${IMPROVEMENT_LABELS[h.key]}: ${f.pct(h.change)} better`;
  }
}

function improvementValue(key: string, v: number, unit: UnitSystem): string {
  switch (key) {
    case "mussel_rock":
      return f.mmss(v);
    case "watts":
      return f.watts(v);
    case "heartrate":
      return `${Math.round(v)} bpm`;
    case "watts_per_beat":
      return v.toFixed(2);
    case "speed":
      return f.speed(v, unit);
    case "time_to_office":
      return f.hmm(v);
    default:
      return String(v);
  }
}

export function FitnessSlide({ data, unit }: SlideProps) {
  const fit = data.fitness;
  if (!fit) return null;
  const better = fit.improvements.filter((i) => i.status === "better");
  const months = fit.by_month;
  const labels = months.map((m) => f.monthName(m.month, true));
  const prevByMonth = new Map(
    (fit.vs_previous?.months ?? []).map((m) => [m.month.slice(5), m]),
  );
  const hasPower = months.filter((m) => m.watts != null).length >= 3;
  const hasOffice =
    fit.office != null &&
    months.filter((m) => m.office_seconds != null).length >= 3;
  const route = routeName(fit.route);
  const mr = fit.mussel_rock;
  const powerValues = months.map((m) => (hasPower ? m.watts : m.speed_mps));
  const first = powerValues.find((v) => v != null);
  const last = [...powerValues].reverse().find((v) => v != null);
  const fmtPower = (v: number | null | undefined) =>
    v == null ? "–" : hasPower ? f.watts(v) : f.speed(v, unit);
  const officeValues = months.map((m) => m.office_seconds);
  const oFirst = officeValues.find((v) => v != null);
  const oLast = [...officeValues].reverse().find((v) => v != null);
  return (
    <>
      <p className="wr-eyebrow">Did you get fitter?</p>
      <h2>{headlineText(fit.headline, better.length)}</h2>
      {months.length >= 3 && (
        <TrendChart
          title={
            hasPower ? `Average power on ${route}` : `Average speed on ${route}`
          }
          caption={`${fmtPower(first)} → ${fmtPower(last)}${fit.watts_estimated && hasPower ? " (estimated)" : ""}`}
          labels={labels}
          values={powerValues}
          previous={
            fit.vs_previous?.months
              ? months.map((m) => {
                  const p = prevByMonth.get(m.month.slice(5));
                  return (hasPower ? p?.watts : p?.speed_mps) ?? null;
                })
              : undefined
          }
        />
      )}
      {hasOffice && (
        <TrendChart
          title={
            fit.office!.basis === "office"
              ? `Time to ${companyLabel(fit.office!.company)}`
              : `Time on ${route}`
          }
          caption={`${f.hmm(oFirst)} → ${f.hmm(oLast)}`}
          labels={labels}
          values={officeValues}
          previous={
            fit.vs_previous?.months
              ? months.map(
                  (m) =>
                    prevByMonth.get(m.month.slice(5))?.office_seconds ?? null,
                )
              : undefined
          }
          lowerIsBetter
        />
      )}
      <div className="wr-list">
        {mr && (
          <div className="wr-row">
            <span className="wr-row__who">
              Mussel Rock {mr.is_pr && <PrBadge />}
            </span>
            <span>
              <b>{f.mmss(mr.best_seconds)}</b>
            </span>
          </div>
        )}
        {fit.improvements
          .filter((i) => i.key !== "mussel_rock" && i.key !== "time_to_office")
          .map((i) => (
            <div className="wr-row" key={i.key}>
              <span className="wr-row__who">{IMPROVEMENT_LABELS[i.key]}</span>
              <span>
                {i.status === "steady"
                  ? "steady"
                  : `${improvementValue(i.key, i.early, unit)} → ${improvementValue(i.key, i.late, unit)}`}
              </span>
            </div>
          ))}
        {fit.fastest_commute_seconds != null && (
          <div className="wr-row">
            <span className="wr-row__who">
              Fastest commute <PrBadge />
            </span>
            <span>{f.hmm(fit.fastest_commute_seconds)}</span>
          </div>
        )}
        {fit.strava_pr_count != null && fit.strava_pr_count > 0 && (
          <div className="wr-row">
            <span className="wr-row__who">Strava PRs on SF2Gs</span>
            <span>{f.int(fit.strava_pr_count)}</span>
          </div>
        )}
      </div>
      {mr?.is_pr && <p className="wr-flag">{COPY.musselPr}</p>}
    </>
  );
}

// ---------------------------------------------------------------------------
// 4. Year over year
// ---------------------------------------------------------------------------
function yoyValue(r: YoyRow, v: number | null, unit: UnitSystem): string {
  if (v == null) return "–";
  switch (r.key) {
    case "distance_meters":
    case "longest_ride_meters":
      return f.distance(v, unit);
    case "elevation_meters":
      return f.elevation(v, unit);
    case "moving_seconds":
      return f.hours(v);
    case "avg_speed_mps":
      return f.speed(v, unit);
    case "avg_real_watts":
      return f.watts(v);
    case "earliest_start_minute":
      return f.clock(v);
    case "longest_week_streak":
      return `${v} wk`;
    default:
      return f.int(v);
  }
}

export function YoySlide({ data, unit }: SlideProps) {
  const y = data.yoy;
  if (!y) return null;
  const rows = y.rows.filter((r) => r.current != null && r.previous != null);
  const route = data.archetype.route;
  const label = (r: YoyRow) =>
    YOY_LABELS[r.key].replace("{Route}", routeName(route));
  if (y.thin_previous) {
    return (
      <>
        <p className="wr-eyebrow">This year vs last</p>
        <h2>{COPY.firstFullYear}</h2>
        <div className="wr-list">
          {rows.map((r) => (
            <div className="wr-row" key={r.key}>
              <span className="wr-row__who">{label(r)}</span>
              <span>
                <b>{yoyValue(r, r.current, unit)}</b>
              </span>
            </div>
          ))}
        </div>
        <p className="wr-sub">
          Last year:{" "}
          {rows
            .slice(0, 3)
            .map(
              (r) =>
                `${yoyValue(r, r.previous, unit)} ${label(r).toLowerCase()}`,
            )
            .join(", ")}
          .
        </p>
      </>
    );
  }
  const rides = y.rows.find((r) => r.key === "rides")!;
  const up = (rides.current ?? 0) >= (rides.previous ?? 0);
  return (
    <>
      <p className="wr-eyebrow">This year vs last</p>
      <h2>
        {up ? (
          <>
            <em>{f.int(rides.current)}</em> SF2Gs, up from{" "}
            {f.int(rides.previous)}
          </>
        ) : (
          <>Every number, up or down</>
        )}
      </h2>
      <table className="wr-table">
        <thead>
          <tr>
            <th scope="col"></th>
            <th scope="col">{data.year - 1}</th>
            <th scope="col">{data.year}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const cur = r.current!;
            const prev = r.previous!;
            // Earlier start = smaller number; arrows show direction only, never red.
            const arrow = cur === prev ? "=" : cur > prev ? "↑" : "↓";
            return (
              <tr key={r.key}>
                <th scope="row">{label(r)}</th>
                <td>{yoyValue(r, prev, unit)}</td>
                <td>
                  {yoyValue(r, cur, unit)} <i className="wr-arrow">{arrow}</i>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </>
  );
}

// ---------------------------------------------------------------------------
// 5. Epic
// ---------------------------------------------------------------------------
export function EpicSlide({ data, unit, links }: SlideProps) {
  const e = data.epic;
  if (!e) return null;
  const r = e.ride;
  const tagline =
    e.tier === "crazy"
      ? COPY.epicCrazy
      : e.tier === "big"
        ? COPY.epicBig
        : COPY.epicLongest;
  return (
    <>
      <p className="wr-eyebrow">
        {e.tier === "longest"
          ? "Your longest ride"
          : "What the hell did you do?"}
      </p>
      <div className="wr-big">
        {f.distanceNumber(r.distance_meters, unit, 1)}
      </div>
      <h2>
        {unit === "km" ? "kilometres" : "miles"}. <em>{tagline}</em>
      </h2>
      <p>
        {routeName(r.route)}, {f.day(r.ride_date)} ·{" "}
        {f.elevation(r.elevation_gain_meters, unit)} ·{" "}
        {f.hmm(r.moving_time_seconds)} moving
        {r.companions.length > 0 && (
          <>
            {" "}
            · with{" "}
            {r.companions.map((c, i) => (
              <span key={c.user_id}>
                {i > 0 ? ", " : ""}
                <Rider person={c} linked={links} />
              </span>
            ))}
          </>
        )}
      </p>
      {e.community_rank != null && (
        <p className="wr-sub">
          The{" "}
          {e.community_rank === 1
            ? "longest"
            : `${f.ordinal(e.community_rank)}-longest`}{" "}
          SF2G anyone rode this year.
        </p>
      )}
      {e.weird_routes.length > 0 && (
        <p className="wr-flag">
          {COPY.weirdRoutes}{" "}
          {e.weird_routes
            .map(
              (w) =>
                `${routeName(w.route)} ×${w.rides}${w.riders <= 3 ? ` (one of ${w.riders})` : ""}`,
            )
            .join(", ")}
        </p>
      )}
      {(e.fastest || e.slowest) && (
        <div className="wr-list">
          {e.fastest && (
            <div className="wr-row">
              <span className="wr-row__who">
                Fastest: {f.day(e.fastest.ride_date)}
                {e.fastest.companions.length > 0 &&
                  ` with ${e.fastest.companions.map((c) => c.name.split(" ")[0]).join(", ")}`}
              </span>
              <span>{f.speed(e.fastest.speed_mps, unit)}</span>
            </div>
          )}
          {e.slowest && (
            <div className="wr-row">
              <span className="wr-row__who">
                Most relaxed: {f.day(e.slowest.ride_date)}
                {e.slowest.companions.length > 0 &&
                  ` with ${e.slowest.companions.map((c) => c.name.split(" ")[0]).join(", ")}`}
              </span>
              <span>{f.speed(e.slowest.speed_mps, unit)}</span>
            </div>
          )}
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// 6. Crew
// ---------------------------------------------------------------------------
export function CrewSlide({ data, unit, links }: SlideProps) {
  const c = data.crew;
  if (!c || c.top.length === 0) return null;
  const best = c.top[0];
  const outside = (p: typeof data.puller, chip: string) =>
    p && !c.top.some((m) => m.user_id === p.partner.user_id) ? (
      <p className="wr-sub">
        Your {chip}: <Rider person={p.partner} linked={links} /> (
        {p.shared_rides} rides)
      </p>
    ) : null;
  return (
    <>
      <p className="wr-eyebrow">Your crew</p>
      <div className="wr-buddy">
        <Avatar person={best} size={56} />
        <h2>
          <Rider person={best} linked={links} />
        </h2>
      </div>
      <p>
        Your best buddy: <b>{best.shared_rides}</b> SF2G
        {best.shared_rides === 1 ? "" : "s"} together.
      </p>
      <div className="wr-list">
        {c.top.map((m, i) => (
          <div className="wr-row" key={m.user_id}>
            <span className="wr-row__who">
              <Medal rank={i + 1} />
              <Rider person={m} linked={links} />
              {m.chip === "puller" && (
                <span className="wr-chip wr-chip--fast">{COPY.pullerChip}</span>
              )}
              {m.chip === "scenic" && (
                <span className="wr-chip wr-chip--slow">{COPY.scenicChip}</span>
              )}
            </span>
            <span>{m.shared_rides}</span>
          </div>
        ))}
      </div>
      {outside(data.puller, COPY.pullerChip)}
      {outside(data.scenic, COPY.scenicChip)}
      {data.puller && (
        <p className="wr-sub">
          With {data.puller.partner.name.split(" ")[0]} you rode{" "}
          {f.speed(data.puller.delta_mps, unit)} faster.
          {data.scenic &&
            ` With ${data.scenic.partner.name.split(" ")[0]}, ${f.speed(-data.scenic.delta_mps, unit)} slower. Time to enjoy the view.`}
        </p>
      )}
      {!data.puller && data.scenic && (
        <p className="wr-sub">
          With {data.scenic.partner.name.split(" ")[0]} you rode{" "}
          {f.speed(-data.scenic.delta_mps, unit)} slower. Time to enjoy the
          view.
        </p>
      )}
      {data.effect && (
        <p className="wr-flag">
          {data.effect.riders} riders went faster when you were in the group.
        </p>
      )}
      <p className="wr-sub">
        {c.partner_count} riding partner{c.partner_count === 1 ? "" : "s"}
        {c.biggest_group && (
          <>
            {" · biggest group: "}
            {links ? (
              <Link
                to="/group-rides/$groupRideId"
                params={{ groupRideId: c.biggest_group.group_ride_id }}
                search={{
                  date: c.biggest_group.ride_date,
                  route: c.biggest_group.route,
                  riders: "",
                }}
                className="wr-rider"
              >
                {c.biggest_group.rider_count} riders on{" "}
                {f.day(c.biggest_group.ride_date)}
              </Link>
            ) : (
              `${c.biggest_group.rider_count} riders on ${f.day(c.biggest_group.ride_date)}`
            )}
          </>
        )}
      </p>
    </>
  );
}

// ---------------------------------------------------------------------------
// 6b. Tow truck, 6c. Solo
// ---------------------------------------------------------------------------
/** Tow truck: how many riders went faster with you, and who pulled most. */
export function TowSlide({ data, unit, links }: SlideProps) {
  const t = data.tow;
  if (!t) return null;
  const me = t.ladder.rows.find((r) => r.me);
  return (
    <>
      <p className="wr-eyebrow">{SLIDE_EYEBROWS.tow}</p>
      {t.riders > 0 ? (
        <>
          <div className="wr-big">{f.int(t.riders)}</div>
          <h2>rider{t.riders === 1 ? "" : "s"} went faster with you</h2>
          {me && me.rank <= 3 && (
            <p className="wr-flag">#{me.rank} tow truck in SF2G this year.</p>
          )}
        </>
      ) : (
        <h2>The tow trucks</h2>
      )}
      <p className="wr-sub">{COPY.towCaveat}</p>
      <LadderPodium ladder={t.ladder} unit={unit} links={links} listMax={4} />
    </>
  );
}

export function SoloSlide({ data, unit, links }: SlideProps) {
  const s = data.solo;
  if (!s) return null;
  const strava = s.strava_known > 0;
  return (
    <>
      <p className="wr-eyebrow">{SLIDE_EYEBROWS.solo}</p>
      <div className="wr-big">{f.int(strava ? s.both_solo : s.sf2g_solo)}</div>
      <h2>solo SF2G{(strava ? s.both_solo : s.sf2g_solo) === 1 ? "" : "s"}</h2>
      {(strava ? s.both_solo : s.sf2g_solo) === 0 && (
        <p className="wr-flag">Not one SF2G alone. Always had company.</p>
      )}
      <div className="wr-grid">
        <Stat
          value={`${f.int(s.sf2g_solo)} / ${f.int(s.rides)}`}
          label="no other SF2G rider"
        />
        {strava && (
          <Stat
            value={`${f.int(s.strava_solo)} / ${f.int(s.strava_known)}`}
            label="Strava saw nobody else"
          />
        )}
      </div>
      <p className="wr-sub">{COPY.soloCaveat}</p>
      {s.ladder && (
        <LadderPodium ladder={s.ladder} unit={unit} links={links} listMax={3} />
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// 7. Memorable
// ---------------------------------------------------------------------------
/** "10 riders · 2,520 ft · 2:26 · fastest on the route" */
export function memorableDetails(
  r: NonNullable<WrappedData["memorable"]>["rides"][number],
  unit: UnitSystem,
): string {
  return [
    r.group_size > 1 ? `${r.group_size} riders` : "Solo",
    r.elevation_meters ? `${f.elevation(r.elevation_meters, unit)} up` : null,
    r.moving_seconds ? `${f.hmm(r.moving_seconds)} moving` : null,
    r.kudos_count ? `${r.kudos_count} kudos` : null,
    r.comment_count ? `${r.comment_count} comments` : null,
    r.photo_count ? `${r.photo_count} photos` : null,
    ...r.reasons
      .filter((x) => !["kudos", "comments", "big_group", "photos"].includes(x))
      .map((x) => MEMORABLE_REASONS[x]),
  ]
    .filter(Boolean)
    .join(" · ");
}

export function MemorableSlide({ data, unit, notes }: SlideProps) {
  const m = data.memorable;
  if (!m || m.rides.length === 0) return null;
  const cheers = (m.kudos_total ?? 0) + (m.comment_total ?? 0);
  return (
    <>
      <p className="wr-eyebrow">Most memorable rides</p>
      <h2>
        {m.rides[0].name ??
          `${routeName(m.rides[0].route)}, ${f.day(m.rides[0].ride_date)}`}
      </h2>
      <div className="wr-list">
        {m.rides.map((r, i) => {
          const note = notes?.get(r.strava_activity_id);
          return (
            <div className="wr-memo" key={r.strava_activity_id}>
              <div className="wr-row">
                <span className="wr-row__who">
                  <b>{f.day(r.ride_date)}</b> {routeName(r.route)}
                </span>
                <span>{f.distance(r.distance_meters, unit)}</span>
              </div>
              {i > 0 && r.name && <p className="wr-memo__name">{r.name}</p>}
              {note && <p className="wr-memo__note">{note}</p>}
              <p className="wr-sub">{memorableDetails(r, unit)}</p>
            </div>
          );
        })}
      </div>
      {cheers > 0 && (
        <p className="wr-sub">
          The community cheered you on {f.int(cheers)} times.
        </p>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// 8. Podiums
// ---------------------------------------------------------------------------
export function podiumTitle(
  p: Pick<Podium, "category" | "route" | "company" | "rank">,
): string {
  return PODIUM_TITLES[p.category]
    .replace("{Route}", routeName(p.route))
    .replace("{Company}", companyLabel(p.company))
    .replace("{rank}", String(p.rank));
}

function podiumValue(p: Podium, v: number, unit: UnitSystem): string {
  switch (p.category) {
    case "fastest":
      return f.speed(v, unit);
    case "most_watts":
      return f.watts(v);
    case "earliest":
      return f.clock(v);
    case "longest_streak":
      return `${v} weeks`;
    case "most_distance":
      return f.distance(v, unit);
    case "mussel_rock":
      return f.mmss(v);
    default:
      return f.int(v);
  }
}

export function PodiumsSlide({ data, unit, links }: SlideProps) {
  const ps = data.podiums;
  if (ps.length === 0) return null;
  const full = ps.slice(0, 4);
  const rest = ps.slice(4);
  return (
    <>
      <p className="wr-eyebrow">Podiums</p>
      <h2>
        {ps.filter((p) => p.rank === 1).length > 0
          ? `${ps.filter((p) => p.rank === 1).length}× number one`
          : `${ps.length} podium${ps.length === 1 ? "" : "s"}`}
      </h2>
      {full.map((p) => (
        <div
          className="wr-podium"
          key={`${p.category}:${p.route ?? p.company ?? ""}`}
        >
          <p className="wr-label">
            {p.category === "top_commuter" && (
              <CompanyGlyph company={p.company} />
            )}
            {podiumTitle(p)}
          </p>
          {p.top.map((t) => (
            <div
              key={t.user_id}
              className={`wr-row${t.user_id === data.rider.user_id ? " wr-row--me" : ""}`}
            >
              <span className="wr-row__who">
                <Medal rank={t.rank} />
                {t.user_id === data.rider.user_id ? (
                  <b>You</b>
                ) : (
                  <Rider person={t} linked={links} />
                )}
              </span>
              <span>{podiumValue(p, t.value, unit)}</span>
            </div>
          ))}
        </div>
      ))}
      {rest.length > 0 && (
        <div className="wr-list">
          {rest.map((p) => (
            <div
              className="wr-row"
              key={`${p.category}:${p.route ?? p.company ?? ""}`}
            >
              <span className="wr-row__who">
                <Medal rank={p.rank} />
                {podiumTitle(p)}
              </span>
              <span>{podiumValue(p, p.value, unit)}</span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// 9. Community
// ---------------------------------------------------------------------------
export function CommunitySlide({ data, unit, links }: SlideProps) {
  const c = data.community;
  return (
    <>
      <p className="wr-eyebrow">The community</p>
      <div className="wr-big">{f.int(c.riders)}</div>
      <h2>riders SF2G'd in {data.year}</h2>
      <div className="wr-grid">
        <Stat value={f.int(c.total_rides)} label="SF2Gs" />
        <Stat
          value={f.distance(c.total_distance_meters, unit)}
          label="together"
        />
        <Stat value={f.int(c.new_riders)} label="first-timers" />
        <Stat value={f.int(c.group_rides)} label="group rides" />
      </div>
      {c.biggest_group && (
        <p>
          Biggest bunch:{" "}
          {links ? (
            <Link
              to="/group-rides/$groupRideId"
              params={{ groupRideId: c.biggest_group.group_ride_id }}
              search={{
                date: c.biggest_group.ride_date,
                route: c.biggest_group.route,
                riders: "",
              }}
              className="wr-rider"
            >
              {c.biggest_group.rider_count} riders on{" "}
              {routeName(c.biggest_group.route)},{" "}
              {f.day(c.biggest_group.ride_date)}
            </Link>
          ) : (
            `${c.biggest_group.rider_count} riders on ${routeName(c.biggest_group.route)}, ${f.day(c.biggest_group.ride_date)}`
          )}
        </p>
      )}
      {c.fitness_trend && c.fitness_trend.median_change > 0 && (
        <p className="wr-flag">
          SF2Gers got fitter: watts per heartbeat up{" "}
          {f.pct(c.fitness_trend.median_change, 1)} from the first half of the
          year to the second ({c.fitness_trend.riders} riders).
        </p>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// 10. Summary
// ---------------------------------------------------------------------------
export function SummarySlide({ data, unit, links }: SlideProps) {
  const s = data.summary;
  return (
    <>
      <p className="wr-eyebrow">SF2G Wrapped {data.year}</p>
      <h2>{s.name}</h2>
      <p className="wr-archetype">
        {s.certified && s.certified.key !== "top_25" && <Seal size={26} />}
        {archetypeTitle(s.archetype, s.route)}
      </p>
      <div className="wr-grid">
        <Stat value={f.int(s.rides)} label="SF2Gs" />
        <Stat
          value={f.distance(s.distance_meters, unit)}
          label="SF2G distance"
        />
      </div>
      <div className="wr-list">
        {s.best_buddy && (
          <div className="wr-row">
            <span className="wr-row__who">Best buddy</span>
            <span>
              <Rider person={s.best_buddy} linked={links} />
            </span>
          </div>
        )}
        {s.podiums.map((p) => (
          <div
            className="wr-row"
            key={`${p.category}:${p.route ?? p.company ?? ""}`}
          >
            <span className="wr-row__who">
              <Medal rank={p.rank} />
              {podiumTitle(p)}
            </span>
          </div>
        ))}
        {s.epic && (
          <div className="wr-row">
            <span className="wr-row__who">
              {s.epic.tier === "crazy" ? "Craziest ride" : "Longest ride"}
            </span>
            <span>{f.distance(s.epic.distance_meters, unit, 1)}</span>
          </div>
        )}
        {s.fitness_headline && (
          <div className="wr-row">
            <span className="wr-row__who">Fitness</span>
            <span>{headlineText(s.fitness_headline, 1)}</span>
          </div>
        )}
      </div>
      {s.short ? (
        <p className="wr-sub">{COPY.shortSummary}</p>
      ) : s.nudge?.kind === "beat_last_year" ? (
        <p className="wr-sub">
          {s.nudge.rides_needed} more SF2G
          {s.nudge.rides_needed === 1 ? "" : "s"} beats last year's{" "}
          {s.nudge.previous_rides}.
        </p>
      ) : s.nudge?.kind === "ride_with" ? (
        <p className="wr-sub">
          Next year, ride with <Rider person={s.nudge.user} linked={links} />:{" "}
          {s.nudge.rides} SF2Gs on {routeName(s.nudge.route)} and you've never
          shared one.
        </p>
      ) : null}
    </>
  );
}

export const SLIDE_COMPONENTS = {
  intro: IntroSlide,
  archetype: ArchetypeSlide,
  fitness: FitnessSlide,
  yoy: YoySlide,
  epic: EpicSlide,
  crew: CrewSlide,
  tow: TowSlide,
  solo: SoloSlide,
  memorable: MemorableSlide,
  podiums: PodiumsSlide,
  community: CommunitySlide,
  summary: SummarySlide,
} as const;
