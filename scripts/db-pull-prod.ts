/**
 * `pnpm db:pull-prod` — replace the LOCAL database with a snapshot of
 * production's data, then bring it up to this checkout's schema.
 *
 * Production is only read: `supabase migration list --linked` and
 * `supabase db dump --linked --data-only`. Every write goes to the local
 * stack (CLAUDE.md rule 1). Needs `supabase link` done once, and asks for
 * the production database password if the CLI does not have it.
 *
 * 1. finds the newest migration production has applied (or --version N);
 * 2. dumps production's public-schema data to a temp file (or --from-file);
 * 3. resets the local database to that migration, without fixtures;
 * 4. loads the dump with triggers off;
 * 5. replaces every rider's Strava tokens with placeholders;
 * 6. applies this checkout's newer migrations (`supabase migration up`);
 * 7. refreshes materialized views, reclassifies segment corridors and, where
 *    this checkout has it, curates the selectable segments;
 * 8. deletes the dump (unless --keep-dump or --from-file).
 *
 *   pnpm db:pull-prod                 # asks before wiping the local DB
 *   pnpm db:pull-prod --yes
 *   pnpm db:pull-prod --from-file dump.sql --version 050
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { parseMigrationList } from "../app/test/migration-drift.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DB_CONTAINER = "supabase_db_sf2g"; // supabase/config.toml project_id
const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const option = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

const step = (msg: string) => console.log(`\n\x1b[1m▸ ${msg}\x1b[0m`);
function fail(msg: string): never {
  console.error(`\n\x1b[31m✖ ${msg}\x1b[0m`);
  process.exit(1);
}
function run(cmd: string, cmdArgs: string[], input?: string) {
  const r = spawnSync(cmd, cmdArgs, {
    cwd: ROOT,
    input,
    stdio: [input === undefined ? "inherit" : "pipe", "inherit", "inherit"],
    maxBuffer: 1024 ** 3,
  });
  if (r.status !== 0) fail(`${[cmd, ...cmdArgs].join(" ")} failed`);
}
/** Runs SQL in the local database container (no local psql needed). */
const localSql = (sql: string) =>
  run(
    "docker",
    [
      "exec",
      "-i",
      DB_CONTAINER,
      "psql",
      "-q",
      "-o",
      "/dev/null",
      "-U",
      "postgres",
      "-d",
      "postgres",
      "-v",
      "ON_ERROR_STOP=1",
    ],
    sql,
  );

const localVersions = readdirSync(resolve(ROOT, "supabase/migrations"))
  .map((f) => /^(\d+)_.*\.sql$/.exec(f)?.[1])
  .filter((v): v is string => !!v)
  .sort();

// 1. Production's migration version
let version = option("--version");
const fromFile = option("--from-file");
if (!version) {
  if (fromFile) fail("--from-file needs --version (the dump's migration)");
  step("Reading production's applied migrations (read-only)");
  let listed: string;
  try {
    listed = execFileSync(
      "supabase",
      ["migration", "list", "--linked", "--output-format", "json"],
      { cwd: ROOT, encoding: "utf8", stdio: ["inherit", "pipe", "inherit"] },
    );
  } catch {
    fail(
      "Could not read production's migrations. Run `supabase link --project-ref <ref>` once, then retry.",
    );
  }
  const remote = (parseMigrationList(listed) ?? [])
    .map((m) => m.remote)
    .filter(Boolean)
    .sort();
  version = remote.at(-1);
  if (!version) fail("Production reported no applied migrations.");
}
if (!localVersions.includes(version))
  fail(
    `Production is on migration ${version}, which this checkout does not have. Pull main first.`,
  );
const newer = localVersions.filter((v) => v > version!);
console.log(
  `Production is on ${version}; this checkout adds ${newer.length ? newer.join(", ") : "nothing"}.`,
);

if (!flag("--yes")) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(
    "\nThis REPLACES everything in your local database. Continue? [y/N] ",
  );
  rl.close();
  if (!/^y(es)?$/i.test(answer.trim())) fail("Cancelled.");
}

// 2. Dump
const dumpPath = fromFile
  ? resolve(fromFile)
  : join(tmpdir(), `sf2g-prod-${Date.now()}.sql`);
const keepDump = !!fromFile || flag("--keep-dump");
try {
  if (!fromFile) {
    step("Dumping production data (read-only)");
    run("supabase", [
      "db",
      "dump",
      "--linked",
      "--data-only",
      "--schema",
      "public",
      "-f",
      dumpPath,
    ]);
  }
  if (!existsSync(dumpPath)) fail(`No dump at ${dumpPath}`);

  // 3. Local schema at production's version
  step(`Resetting the local database to migration ${version} (no fixtures)`);
  run("supabase", [
    "db",
    "reset",
    "--local",
    "--version",
    version,
    "--no-seed",
  ]);

  // 4. Load, with triggers off so ride/segment triggers do not refire.
  // Empty the public tables first: some migrations leave rows behind (051
  // queues a refresh_views job as sync_jobs id 1), and the dump's rows would
  // collide with them. Tables owned by extensions are left alone.
  step("Loading the data into the local database");
  localSql(
    `DO $$
DECLARE t text;
BEGIN
  SELECT string_agg(format('%I.%I', c.relnamespace::regnamespace, c.relname), ', ')
    INTO t
    FROM pg_class c
   WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
     AND NOT EXISTS (SELECT 1 FROM pg_depend d
                      WHERE d.classid = 'pg_class'::regclass
                        AND d.objid = c.oid AND d.deptype = 'e');
  IF t IS NOT NULL THEN
    EXECUTE 'TRUNCATE ' || t || ' RESTART IDENTITY CASCADE';
  END IF;
END $$;
SET session_replication_role = replica;\n${readFileSync(dumpPath, "utf8")}\nSET session_replication_role = DEFAULT;\n`,
  );

  // 5. Never keep riders' real tokens on a laptop
  step("Replacing riders' Strava tokens with placeholders");
  localSql(
    "UPDATE users SET strava_access_token = 'local', strava_refresh_token = 'local', strava_token_expires_at = '2000-01-01';",
  );

  // 6. This checkout's newer migrations
  if (newer.length) {
    step(`Applying ${newer.join(", ")}`);
    run("supabase", ["migration", "up", "--local"]);
  }
} finally {
  if (!keepDump) rmSync(dumpPath, { force: true });
}

// 7. Derived data
step("Refreshing views and segment corridors");
run(process.execPath, [resolve(ROOT, "scripts/db-pull-prod-post.ts")]);

console.log(
  "\n\x1b[32m✔ Local database now holds production's data.\x1b[0m `pnpm start` (or `pnpm dev`) to look at it; `pnpm db:reset` goes back to fixtures.",
);
