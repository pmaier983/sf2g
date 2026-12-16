/**
 * Pure decisions for `pnpm start` (scripts/dev-start.ts): is .env.local safe
 * to run against, and how to start Docker when it is not running.
 *
 * No imports, so the script can load this file directly with Node's type
 * stripping.
 */

const LOCAL_URLS = new Set([
  "http://127.0.0.1:54321",
  "http://localhost:54321",
]);

/** The last uncommented SUPABASE_URL in an env file, unquoted. */
function supabaseUrl(envText: string): string | null {
  let url: string | null = null;
  for (const raw of envText.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?SUPABASE_URL\s*=\s*(.*)$/.exec(raw);
    if (m) url = m[1].trim().replace(/^(['"])(.*)\1$/, "$2");
  }
  return url;
}

/**
 * Why .env.local must not be used for local dev, or null when it points at
 * the local Supabase stack (CLAUDE.md rule 1).
 */
export function localEnvProblem(envText: string): string | null {
  const url = supabaseUrl(envText);
  if (!url) return "SUPABASE_URL is not set in .env.local";
  if (/\.supabase\.(co|com)\b/.test(url))
    return "SUPABASE_URL in .env.local points at a hosted Supabase project; local dev must use http://127.0.0.1:54321";
  if (!LOCAL_URLS.has(url.replace(/\/+$/, "")))
    return `SUPABASE_URL in .env.local is ${url}; local dev must use http://127.0.0.1:54321`;
  return null;
}

/**
 * The command that starts a Docker daemon here, or null when the rider has to
 * start it themselves. `has("docker-desktop")` means Docker.app is installed.
 */
export function dockerStartCommand(
  platform: string,
  has: (cmd: string) => boolean,
): string[] | null {
  if (has("colima")) return ["colima", "start"];
  if (platform === "darwin" && has("docker-desktop"))
    return ["open", "-a", "Docker"];
  return null;
}
