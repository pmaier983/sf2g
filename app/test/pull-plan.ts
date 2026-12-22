/**
 * Which migrations `pnpm db:pull-prod` applies before and after it loads
 * production's data. Kept apart from the script so it can be tested.
 */
export interface PullPlan {
  /** Applied in production: the schema the dump must be loaded into. */
  applied: string[];
  /** Only in this checkout: applied on top of the loaded data. */
  pending: string[];
  /** The `pending` ones numbered below production's newest migration. */
  outOfOrder: string[];
  /** Applied in production without a file here: the dump may not fit. */
  unknown: string[];
}

/**
 * Compares by membership, not by "newest version": production can be on 058
 * without 053-056 when a branch's migrations are overtaken by another's.
 */
export function planPull(
  localVersions: string[],
  productionVersions: string[],
): PullPlan {
  const local = new Set(localVersions);
  const production = new Set(productionVersions);
  const newest = [...production].sort().at(-1) ?? "";
  const pending = [...local].filter((v) => !production.has(v)).sort();
  return {
    applied: [...local].filter((v) => production.has(v)).sort(),
    pending,
    outOfOrder: pending.filter((v) => v < newest),
    unknown: [...production].filter((v) => !local.has(v)).sort(),
  };
}
