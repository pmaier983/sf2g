/**
 * Derived data after `pnpm db:pull-prod` loads a snapshot: refreshes the
 * materialized views, reclassifies segment corridors and curates the
 * selectable segments when this checkout has curation — the same server
 * logic as the DevTools buttons, run against the LOCAL stack only.
 *
 * Loads the server modules through Vite so their imports resolve as in the app.
 */
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { LOCAL_SUPABASE } from "../app/test/local-supabase.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// Server code reads these; pin them to the local stack whatever .env.local says.
process.env.SUPABASE_URL = LOCAL_SUPABASE.url;
process.env.SUPABASE_ANON_KEY = LOCAL_SUPABASE.anonKey;
process.env.SUPABASE_SERVICE_ROLE_KEY = LOCAL_SUPABASE.serviceRoleKey;

const vite = await createServer({
  root: ROOT,
  configFile: false,
  appType: "custom",
  logLevel: "error",
  resolve: { alias: { "~": resolve(ROOT, "app") } },
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
});
const load = (path: string) =>
  vite.ssrLoadModule(path) as Promise<Record<string, unknown>>;
type Fn = (input?: unknown) => Promise<unknown>;

try {
  const cron = await load("/app/server/cron.ts");
  const { createServiceClient } = (await load("/app/lib/supabase.ts")) as {
    createServiceClient: () => {
      rpc: (fn: string) => Promise<{ error: { message: string } | null }>;
    };
  };
  for (const fn of (cron.MATERIALIZED_VIEW_REFRESHES as string[]) ?? []) {
    const { error } = await createServiceClient().rpc(fn);
    if (error) throw new Error(`${fn}: ${error.message}`);
    console.log(`refreshed ${fn}`);
  }

  const admin = await load("/app/server/segments-admin.ts");
  const reclassify = admin.reclassifySegmentCorridorsImpl as Fn | undefined;
  if (reclassify) {
    let cursor: number | null = null;
    let seen = 0;
    do {
      const r = (await reclassify({ cursor })) as {
        nextCursor: number | null;
        scanned?: number;
      };
      seen += r.scanned ?? 0;
      cursor = r.nextCursor;
    } while (cursor !== null);
    console.log(
      `reclassified segment corridors${seen ? ` (${seen} segments)` : ""}`,
    );
  }

  const curate = admin.curateSelectableSegmentsImpl as Fn | undefined;
  if (curate) {
    const r = (await curate({ corridor: "skyline" })) as {
      selected: { south: number; north: number };
    };
    console.log(
      `curated Skyline: ${r.selected.south} southbound, ${r.selected.north} northbound selectable segments`,
    );
  }
} finally {
  await vite.close();
}
