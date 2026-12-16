/**
 * "Your 2026 Wrapped" in the mobile menu, for a rider with a published (or
 * individually released) year. Opens the newest one.
 */
import { useQuery } from "@tanstack/react-query";
import { myWrappedStatusQueryOptions } from "../../queries/wrapped";
import { openWrapped } from "./WrappedModal";

export function WrappedMenuButton({ onOpen }: { onOpen?: () => void }) {
  const { data } = useQuery(myWrappedStatusQueryOptions());
  const year = Math.max(0, ...(data ?? []).map((s) => s.year));
  if (!year) return null;
  return (
    <button
      type="button"
      className="wrapped-menu-button"
      onClick={() => {
        onOpen?.();
        openWrapped(year);
      }}
    >
      <span aria-hidden="true">🎁</span> Your {year} Wrapped
    </button>
  );
}
