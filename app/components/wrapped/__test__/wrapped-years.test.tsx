/**
 * /wrapped: every year's Wrapped for the signed-in rider, newest first;
 * a connect prompt when signed out; an empty state with no years yet.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { renderWithProviders } from "../../../test/render";
import type { WrappedStatus } from "../../../lib/wrapped";

const status = vi.fn<() => Promise<WrappedStatus[]>>(async () => []);
vi.mock("../../../server/wrapped", () => ({
  fetchMyWrappedStatus: () => status(),
}));

const { WrappedYears } = await import("../WrappedYears");
const { OPEN_WRAPPED_EVENT } = await import("../WrappedModal");

const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 20)));

afterEach(cleanup);

describe("WrappedYears", () => {
  it("asks a signed-out visitor to connect Strava", async () => {
    renderWithProviders(<WrappedYears signedIn={false} />);
    await settle();
    expect(screen.getByAltText("Connect with Strava")).toBeTruthy();
    expect(status).not.toHaveBeenCalled();
  });

  it("says when a rider has no Wrapped yet", async () => {
    status.mockResolvedValueOnce([]);
    renderWithProviders(<WrappedYears signedIn />);
    await settle();
    expect(screen.getByText(/No Wrapped yet/)).toBeTruthy();
  });

  it("lists every year newest first and opens the one clicked", async () => {
    status.mockResolvedValueOnce([
      {
        year: 2019,
        published_at: "2026-12-16T18:00:00Z",
        dismissed: false,
        rides: 1,
        archetype: "lone_wolf",
        route: "bayway",
      },
      {
        year: 2025,
        published_at: "2026-12-16T18:00:00Z",
        dismissed: false,
        rides: 52,
        archetype: "route_hero",
        route: "bayway",
      },
    ]);
    const opened = vi.fn();
    const listener = (e: Event) =>
      opened((e as CustomEvent<{ year: number }>).detail.year);
    window.addEventListener(OPEN_WRAPPED_EVENT, listener);
    renderWithProviders(<WrappedYears signedIn />);
    await settle();
    const cards = screen.getAllByRole("button", { name: /Wrapped/ });
    expect(cards.map((c) => c.textContent)).toEqual([
      expect.stringContaining("2025"),
      expect.stringContaining("2019"),
    ]);
    expect(cards[0].textContent).toContain("52 SF2Gs");
    expect(cards[0].textContent).toContain("Bayway Hero");
    expect(cards[1].textContent).toContain("1 SF2G");
    fireEvent.click(cards[1]);
    expect(opened).toHaveBeenCalledWith(2019);
    window.removeEventListener(OPEN_WRAPPED_EVENT, listener);
  });
});
