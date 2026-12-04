# SF2G Wrapped: runbook

The yearly per-rider recap. Design: [docs/wrapped/PLAN.md](../wrapped/PLAN.md).
Everything here is done by Phillip against production. Agents never write to
production.

## What runs where

| Piece                                                       | Where                                                     |
| ----------------------------------------------------------- | --------------------------------------------------------- |
| Ride social fields (kudos, photos, PRs, `device_watts`)     | migration 052, written by sync                            |
| Snapshots (`wrapped`, `wrapped_years`), all RPCs            | migration 053                                             |
| Server functions                                            | `app/server/wrapped.ts` → `app/server/wrapped-impl.ts`    |
| Rider modal                                                 | `app/components/wrapped/`, mounted in `__root.tsx`        |
| Admin audit                                                 | `/wrapped-audit` (each function calls `assertAdmin()`)    |
| Cron                                                        | `0 17 1 12 *` (1 Dec, 09:00 PST) + the existing `*/5` tick |

## Deploy order

1. `supabase db push --linked --dry-run`, then `supabase db push --linked`.
   This applies 052 and 053. Both are additive, and the running Worker
   ignores the new columns and tables.
2. `pnpm deploy`. The new Worker writes the 052 columns on every sync and
   carries the Wrapped cron.
3. Backfill the 052 columns (below). Rides synced before step 2 have NULL
   kudos, photos and PR counts until their rider's history is fetched again.

Rollback: unpublish (below), then redeploy the previous Worker. Migration
053's header lists what to drop. Nothing else depends on it.

## 1. Backfill the ride social fields

Queue one history re-import per connected rider. The `*/5` tick drains the
queue within the Strava rate limit (a rate limit re-queues a job 15 minutes
out), so a large club takes a day or so. The jobs page back through each
rider's whole history.

```sql
select enqueue_sync_job('backfill', u.id, '{}',
         jsonb_build_object('before', extract(epoch from now())::bigint))
from users u
where u.deauthorized_at is null
  and u.strava_refresh_token <> ''
  and u.strava_scopes ilike '%activity:read_all%';
```

Progress: `select kind, status, count(*) from sync_jobs where kind = 'backfill' group by 1, 2;`

Done when no `backfill` job is `queued` or `running`. A rider whose jobs
failed still gets a Wrapped; only the kudos, photo and PR numbers are
missing for them.

## 2. Generate

Open **https://sf2ging.com/wrapped-audit** while signed in as an admin
(`ADMIN_USER_IDS`). DevTools only appears on localhost, against the local
database, so you cannot launch from there.

- **Generate Wrapped** creates the year (default cutoff: 30 Nov) **on
  hold**, then builds stale riders 10 at a time until none remain. A held
  year is never published by the cron. Nobody sees it until you click
  **Publish**, so you can deploy, generate and audit silently. For the full club,
  each batch is one RPC of under 100 ms of SQL.
- **Regenerate everyone** bumps the generation, so every rider is rebuilt.
  Use it after changing the cutoff or fixing data.
- A rider whose build fails gets an error row (filter: _Generation errors_)
  and a row in `app_errors` (scope `wrapped`). That rider does not block
  anyone else.

The cron does the same thing by itself:

- On **1 Dec, 17:00 UTC**, it creates the year if it is missing (not held),
  generates a batch, and publishes once no rider is stale. A year you
  already started by hand stays held.
- Every `*/5` tick in December continues generation for an existing year.
  It never creates one.

To hold a cron-created year too (or release one), set `hold` directly:

```sql
update wrapped_years set hold = true where year = 2026;
```

If you deploy after 1 Dec, the cron has already fired for that year. Use
**Generate Wrapped** on the audit page. The year stays held until you
publish it.

## 3. Audit

On `/wrapped-audit`:

- Filter by flag (for example `short_deck`, `no_partners` or `estimated_watts`),
  sort by rides or by most flags, and click **View**. The view is read-only:
  it does not dismiss, send analytics, load photos or link names.
- Use ‹ › to step through riders.

Things worth checking before publishing:

- The top riders (sort: most rides).
- A few one-ride riders, who get the short deck.
- Anyone with an error.

## 4. Publish

Click **Publish**. From then on:

- Every rider who has a snapshot sees it open automatically on their next
  visit, for 31 days after `published_at`.
- Closing it, by any route, stores `dismissed_at`, so it never opens
  automatically again on any device.
- The rider's own profile has a "2026 Wrapped" button for every
  published year, and that works indefinitely.

Click **Unpublish** to hide it again. Dismissals are kept.

## Watching it

- PostHog events: `wrapped_opened` (`source`: auto/button),
  `wrapped_slide_viewed`, `wrapped_completed`, `wrapped_dismissed` and
  `wrapped_shared` (`method`: share/download/failed).
- Photos come from Strava when the modal opens, using the rider's own token
  and at most 10 calls. They are never stored. If a rider needs to
  reconnect, or Strava rate-limits, that rider gets route-coloured
  gradients instead.
- Errors: `select * from app_errors where scope = 'wrapped' order by occurred_at desc;`
