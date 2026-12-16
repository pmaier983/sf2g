/**
 * The mobile menu's Wrapped button: shown only for a rider with a published
 * (or individually released) year; opens the newest year's deck.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { renderWithProviders } from "../../../test/render";
import type { WrappedStatus } from "../../../lib/wrapped";

const status = vi.fn<() => Promise<WrappedStatus[]>>(async () => []);
vi.mock("../../../server/wrapped", () => ({
  fetchMyWrappedStatus: () => status(),
}));

const { WrappedMenuButton } = await import("../WrappedMenuButton");
const { OPEN_WRAPPED_EVENT } = await import("../WrappedModal");

const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 20)));

afterEach(cleanup);

describe("WrappedMenuButton", () => {
  it("shows nothing without a published year", async () => {
    status.mockResolvedValueOnce([]);
    renderWithProviders(<WrappedMenuButton />);
    await settle();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("opens the newest published year and closes the menu", async () => {
    status.mockResolvedValueOnce([
      { year: 2025, published_at: "2025-12-01T17:00:00Z", dismissed: true },
      { year: 2026, published_at: "2026-12-16T05:00:00Z", dismissed: false },
    ]);
    const onOpen = vi.fn();
    const opened = vi.fn();
    const listener = (e: Event) =>
      opened((e as CustomEvent<{ year: number }>).detail.year);
    window.addEventListener(OPEN_WRAPPED_EVENT, listener);
    renderWithProviders(<WrappedMenuButton onOpen={onOpen} />);
    await settle();
    fireEvent.click(
      await screen.findByRole("button", { name: /2026 Wrapped/ }),
    );
    expect(onOpen).toHaveBeenCalled();
    expect(opened).toHaveBeenCalledWith(2026);
    window.removeEventListener(OPEN_WRAPPED_EVENT, listener);
  });
});
