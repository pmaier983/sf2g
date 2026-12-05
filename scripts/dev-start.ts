/**
 * `pnpm start` — one command from a cold laptop to http://localhost:5173.
 *
 * 1. starts Docker if it is not running (Colima, else Docker Desktop on macOS);
 * 2. starts the local Supabase stack (`pnpm db:start`, a no-op when running);
 * 3. creates .env.local from .env.example when missing, and refuses to go on
 *    unless it points at the local stack;
 * 4. resets the database with fixtures when its migrations differ from this
 *    checkout or it holds no rides (or always, with --reset);
 * 5. runs the dev server (`vite dev`, same as `pnpm dev`). Other arguments go to Vite, e.g. `pnpm start --port 3000`.
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { dockerStartCommand, localEnvProblem } from "../app/test/dev-start.ts";
import { LOCAL_SUPABASE } from "../app/test/local-supabase.ts";
import {
  describeDrift,
  hasDrift,
  migrationDrift,
  parseMigrationList,
} from "../app/test/migration-drift.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const forceReset = args.includes("--reset");
const viteArgs = args.filter((a) => a !== "--reset");

const step = (msg: string) => console.log(`\n\x1b[1m▸ ${msg}\x1b[0m`);
function fail(msg: string): never {
  console.error(`\n\x1b[31m✖ ${msg}\x1b[0m`);
  process.exit(1);
}
const ok = (cmd: string, cmdArgs: string[]) =>
  spawnSync(cmd, cmdArgs, { cwd: ROOT, stdio: "ignore" }).status === 0;
const has = (cmd: string) =>
  cmd === "docker-desktop"
    ? existsSync("/Applications/Docker.app")
    : ok("sh", ["-c", `command -v ${cmd}`]);
function run(cmd: string, cmdArgs: string[]) {
  const r = spawnSync(cmd, cmdArgs, { cwd: ROOT, stdio: "inherit" });
  if (r.status !== 0) fail(`${[cmd, ...cmdArgs].join(" ")} failed`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// 1. Docker
for (const tool of ["docker", "supabase"])
  if (!has(tool))
    fail(
      `${tool} is not installed. On macOS: brew install ${tool === "supabase" ? "supabase/tap/supabase" : "colima docker"}`,
    );
if (!ok("docker", ["info"])) {
  const start = dockerStartCommand(process.platform, has);
  if (!start)
    fail("Docker is not running. Start it (e.g. `colima start`) and rerun.");
  step(`Starting Docker (${start.join(" ")})`);
  run(start[0], start.slice(1));
  for (let i = 0; !ok("docker", ["info"]); i++) {
    if (i >= 60) fail("Docker did not come up within two minutes.");
    await sleep(2000);
  }
}

// 2. Supabase
step("Starting local Supabase");
run("pnpm", ["db:start"]);

// 3. .env.local
const envPath = resolve(ROOT, ".env.local");
if (!existsSync(envPath)) {
  copyFileSync(resolve(ROOT, ".env.example"), envPath);
  console.log(
    "Created .env.local from .env.example (add Strava keys to log in).",
  );
}
const envProblem = localEnvProblem(readFileSync(envPath, "utf8"));
if (envProblem) fail(envProblem);

// 4. Reset when stale
async function resetReason(): Promise<string | null> {
  if (forceReset) return "--reset";
  try {
    const listed = execFileSync(
      "supabase",
      ["migration", "list", "--local", "--output-format", "json"],
      { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );
    const entries = parseMigrationList(listed);
    if (entries) {
      const drift = migrationDrift(entries);
      if (hasDrift(drift))
        return `local migrations differ from this checkout (${describeDrift(drift)})`;
    }
  } catch {
    // Inconclusive: fall through to the row check.
  }
  const res = await fetch(`${LOCAL_SUPABASE.url}/rest/v1/rides?select=id`, {
    method: "HEAD",
    headers: {
      apikey: LOCAL_SUPABASE.serviceRoleKey,
      Authorization: `Bearer ${LOCAL_SUPABASE.serviceRoleKey}`,
      Prefer: "count=exact",
    },
  }).catch(() => null);
  const total = Number(res?.headers.get("content-range")?.split("/")[1]);
  if (!res?.ok || !total) return "the database has no rides";
  return null;
}
const reason = await resetReason();
if (reason) {
  step(`Resetting the local database with fixtures: ${reason}`);
  run("pnpm", ["db:reset"]);
} else {
  console.log("Database matches this checkout; keeping its data.");
}

// 5. Dev server
step("Starting the dev server");
// The Vite shim execs node, so signals reach Vite itself (through `pnpm dev`
// they would stop at pnpm and leave Vite holding the port).
const dev = spawn(
  resolve(ROOT, "node_modules/.bin/vite"),
  ["dev", ...viteArgs],
  {
    cwd: ROOT,
    stdio: "inherit",
  },
);
for (const sig of ["SIGINT", "SIGTERM"] as const)
  process.on(sig, () => dev.kill(sig));
dev.on("exit", (code) => process.exit(code ?? 0));
