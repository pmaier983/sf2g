/**
 * app/ssr.tsx maps each Cron Trigger expression to its job. Every mapped
 * expression must be declared in wrangler.jsonc, or it never fires.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const runScheduledTick = vi.fn();
const runReportTick = vi.fn();
const runWrappedTick = vi.fn();
const reportError = vi.fn();

vi.mock("../scheduled", () => ({ runScheduledTick }));
vi.mock("../report", () => ({ runReportTick }));
vi.mock("../wrapped-impl", () => ({ runWrappedTick }));
vi.mock("../report-error", () => ({ reportError }));
vi.mock("../posthog-proxy", () => ({ handlePostHogProxy: vi.fn() }));
vi.mock("@tanstack/react-start/server", () => ({
  createStartHandler: () => vi.fn(),
  defaultStreamHandler: vi.fn(),
}));

const { runScheduled, REPORT_CRONS, WRAPPED_CRON } = await import("../../ssr");

describe("runScheduled", () => {
  beforeEach(() => vi.clearAllMocks());

  it("runs SF2G Wrapped on the 1 December cron, creating the year", async () => {
    await runScheduled(WRAPPED_CRON);
    expect(runWrappedTick).toHaveBeenCalledWith({ create: true });
    expect(runScheduledTick).not.toHaveBeenCalled();
    expect(runReportTick).not.toHaveBeenCalled();
  });

  it("runs the queue tick for the 5-minute cron", async () => {
    await runScheduled("*/5 * * * *");
    expect(runScheduledTick).toHaveBeenCalledOnce();
    expect(runWrappedTick).not.toHaveBeenCalled();
  });

  it("records a crash instead of throwing", async () => {
    runWrappedTick.mockRejectedValueOnce(new Error("wrapped_tick: down"));
    await expect(runScheduled(WRAPPED_CRON)).resolves.toBeUndefined();
    expect(reportError).toHaveBeenCalledWith("scheduled", expect.any(Error), {
      cron: WRAPPED_CRON,
    });
  });

  it("every mapped cron is declared in wrangler.jsonc", () => {
    const wrangler = readFileSync(
      resolve(__dirname, "../../../wrangler.jsonc"),
      "utf8",
    );
    for (const cron of [WRAPPED_CRON, ...Object.keys(REPORT_CRONS)]) {
      expect(wrangler).toContain(`"${cron}"`);
    }
  });
});
