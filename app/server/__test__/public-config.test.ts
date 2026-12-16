import { describe, expect, it } from "vitest";
import { getPublicConfigImpl } from "../public-config";

const ADMIN = "5194a0d6-ae79-422d-8270-3555b09a7c68";
const PROD = {
  NODE_ENV: "production",
  ADMIN_USER_IDS: `${ADMIN}, 00000000-0000-4000-8000-000000000001`,
  POSTHOG_KEY: "phc_test",
};

describe("getPublicConfigImpl", () => {
  it("returns the PostHog key only when it looks like one", () => {
    expect(getPublicConfigImpl(PROD, null).posthogKey).toBe("phc_test");
    expect(
      getPublicConfigImpl({ ...PROD, POSTHOG_KEY: "nope" }, null).posthogKey,
    ).toBeNull();
  });

  it("marks a signed-in admin so the browser shows DevTools", () => {
    expect(getPublicConfigImpl(PROD, ADMIN).isAdmin).toBe(true);
  });

  it("does not mark other riders or signed-out visitors", () => {
    expect(
      getPublicConfigImpl(PROD, "11111111-1111-4111-8111-111111111111").isAdmin,
    ).toBe(false);
    expect(getPublicConfigImpl(PROD, null).isAdmin).toBe(false);
    expect(
      getPublicConfigImpl({ ...PROD, ADMIN_USER_IDS: undefined }, ADMIN)
        .isAdmin,
    ).toBe(false);
  });
});
