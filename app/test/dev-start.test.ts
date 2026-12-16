import { describe, expect, it } from "vitest";
import { dockerStartCommand, localEnvProblem } from "./dev-start";

describe("localEnvProblem", () => {
  it("accepts the local Supabase URL", () => {
    expect(localEnvProblem("SUPABASE_URL=http://127.0.0.1:54321\n")).toBeNull();
    expect(
      localEnvProblem('# comment\nSUPABASE_URL="http://localhost:54321/"\n'),
    ).toBeNull();
  });

  it("refuses a missing URL", () => {
    expect(localEnvProblem("STRAVA_CLIENT_ID=1\n")).toMatch(/SUPABASE_URL/);
  });

  it("refuses anything that is not the local stack", () => {
    expect(
      localEnvProblem("SUPABASE_URL=https://abcdefghijklmnop.supabase.co"),
    ).toMatch(/hosted/);
    expect(localEnvProblem("SUPABASE_URL=https://example.com")).toMatch(
      /127\.0\.0\.1:54321/,
    );
  });

  it("ignores commented-out lines", () => {
    expect(
      localEnvProblem(
        "# SUPABASE_URL=https://example.com\nSUPABASE_URL=http://127.0.0.1:54321",
      ),
    ).toBeNull();
  });
});

describe("dockerStartCommand", () => {
  const has =
    (...cmds: string[]) =>
    (c: string) =>
      cmds.includes(c);

  it("prefers Colima on macOS", () => {
    expect(
      dockerStartCommand("darwin", has("colima", "docker-desktop")),
    ).toEqual(["colima", "start"]);
  });

  it("falls back to Docker Desktop on macOS", () => {
    expect(dockerStartCommand("darwin", has("docker-desktop"))).toEqual([
      "open",
      "-a",
      "Docker",
    ]);
  });

  it("returns null when it cannot start Docker itself", () => {
    expect(dockerStartCommand("darwin", has())).toBeNull();
    expect(dockerStartCommand("linux", has("colima"))).toEqual([
      "colima",
      "start",
    ]);
    expect(dockerStartCommand("linux", has())).toBeNull();
  });
});
