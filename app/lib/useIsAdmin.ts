/**
 * Whether the signed-in rider is an admin, from the root route's loader
 * (getPublicConfig). Only for showing or hiding UI: every admin server
 * function still checks assertAdmin() itself.
 */
import { useRouterState } from "@tanstack/react-router";

export function useIsAdmin(): boolean {
  return useRouterState({
    select: (s) =>
      Boolean(
        (s.matches[0]?.loaderData as { isAdmin?: boolean } | undefined)
          ?.isAdmin,
      ),
  });
}
