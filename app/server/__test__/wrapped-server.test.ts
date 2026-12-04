/**
 * Wrapped server functions: session binding, input validation and the
 * December cron gate. The SQL behind each RPC is covered by
 * __test__/db/wrapped-access.test.ts against the local database.
 */
import { describe, expect, it, vi } from "vitest";
import {
  dismissWrappedImpl,
  fetchMyWrappedImpl,
  fetchMyWrappedStatusImpl,
  runWrappedTick,
  validateGenerate,
  type WrappedDeps,
} from "../wrapped-impl";

function fakeDeps(userId: string | null) {
  const rpc = vi.fn(async (_fn: string, _args: Record<string, unknown>) => ({
    data: null as unknown,
    error: null,
  }));
  const deps = {
    db: () => ({ rpc }) as unknown as ReturnType<WrappedDeps["db"]>,
    sessionUserId: async () => userId,
  } satisfies WrappedDeps;
  return { deps, rpc };
}

describe("rider functions", () => {
  it("return nothing and make no request without a session", async () => {
    const { deps, rpc } = fakeDeps(null);
    expect(await fetchMyWrappedStatusImpl(deps)).toEqual([]);
    expect(await fetchMyWrappedImpl({ year: 2026 }, deps)).toBeNull();
    expect(await dismissWrappedImpl({ year: 2026 }, deps)).toEqual({
      ok: false,
    });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("use the session rider, ignoring any id in the input", async () => {
    const { deps, rpc } = fakeDeps("me");
    const sneaky = { year: 2026, userId: "someone-else" } as { year: number };
    await fetchMyWrappedImpl(sneaky, deps);
    await dismissWrappedImpl(sneaky, deps);
    expect(rpc.mock.calls).toEqual([
      ["wrapped_for_rider", { p_user: "me", p_year: 2026 }],
      ["dismiss_wrapped", { p_user: "me", p_year: 2026 }],
    ]);
  });

  it("read an unpublished year only for preview, still the session rider", async () => {
    const { deps, rpc } = fakeDeps("me");
    await fetchMyWrappedImpl({ year: 2026, preview: true }, deps);
    expect(rpc.mock.calls).toEqual([
      [
        "wrapped_for_rider",
        { p_user: "me", p_year: 2026, p_include_unpublished: true },
      ],
    ]);
  });

  it("make one request each", async () => {
    const { deps, rpc } = fakeDeps("me");
    rpc.mockResolvedValueOnce({
      data: [
        { year: 2026, published_at: "2026-12-01T17:00:00Z", dismissed: false },
      ],
      error: null,
    });
    expect(await fetchMyWrappedStatusImpl(deps)).toEqual([
      { year: 2026, published_at: "2026-12-01T17:00:00Z", dismissed: false },
    ]);
    expect(rpc).toHaveBeenCalledTimes(1);
  });
});

describe("validateGenerate", () => {
  it("accepts a year with an optional cutoff inside it", () => {
    expect(validateGenerate({ year: 2026 })).toEqual({
      year: 2026,
      cutoff: undefined,
      regenerate: false,
    });
    expect(
      validateGenerate({ year: 2026, cutoff: "2026-11-30", regenerate: true }),
    ).toEqual({ year: 2026, cutoff: "2026-11-30", regenerate: true });
  });

  it("rejects bad years and cutoffs outside the year", () => {
    expect(() => validateGenerate({ year: "x" })).toThrow();
    expect(() =>
      validateGenerate({ year: 2026, cutoff: "2025-11-30" }),
    ).toThrow();
    expect(() =>
      validateGenerate({ year: 2026, cutoff: "30/11/2026" }),
    ).toThrow();
  });
});

describe("runWrappedTick", () => {
  it("does nothing outside December unless it is the 1 December cron", async () => {
    const { deps, rpc } = fakeDeps(null);
    const nov = new Date("2026-11-15T20:00:00Z");
    expect(await runWrappedTick({ create: false, now: nov }, deps)).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("uses the LA date: 1 Dec 00:30 UTC is still November in LA", async () => {
    const { deps, rpc } = fakeDeps(null);
    const late = new Date("2026-12-01T00:30:00Z");
    expect(await runWrappedTick({ create: false, now: late }, deps)).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("creates the year on the cron and continues in December", async () => {
    const { deps, rpc } = fakeDeps(null);
    rpc.mockResolvedValue({ data: 4, error: null });
    const dec1 = new Date("2026-12-01T17:00:00Z");
    expect(await runWrappedTick({ create: true, now: dec1 }, deps)).toBe(4);
    await runWrappedTick(
      { create: false, now: new Date("2026-12-09T12:00:00Z") },
      deps,
    );
    expect(rpc.mock.calls).toEqual([
      ["wrapped_tick", { p_year: 2026, p_create: true, p_limit: 10 }],
      ["wrapped_tick", { p_year: 2026, p_create: false, p_limit: 10 }],
    ]);
  });
});
