# Performance: seeing freezes and keeping them short

The bot runs on one thread: the Discord gateway, `Bun.serve` and most database
queries. `bun:sqlite` is synchronous, so a 2 second query on that thread
freezes message handling and every other web request for 2 seconds. The heavy
activity statistics reads are the exception: they run in a worker thread with
their own connection (see [activity/workers.md](activity/workers.md)). Nothing
used to log a freeze. This page covers how freezes are made visible (`src/core/lag.ts`),
the connection settings that make queries cheaper (`src/db/index.ts`), the planner
maintenance (`src/plugins/activity/maintenance.ts`) and how to measure a change
(`scripts/profile-routes.ts`).

## What is logged

Both kinds of line go to the console, so they land in the service journal
(`journalctl -u asuka`).

**Event-loop lag.** `startLagMonitor` (started with the web server) asks for a tick
every 100 ms. If a tick arrives more than 250 ms late, the loop was blocked for about
that long:

```
[lag] event loop blocked for 812 ms; finished meanwhile: GET /api/activity/user/awards 790 ms
```

The part after `finished meanwhile` lists requests that finished inside the stalled
window and took at least 50 ms. That is usually the culprit. A lag line with no list
means the stall came from something that is not a web request (a gateway handler, a
scheduled job, a card render). The line is written after the stall, because nothing
can run during it.

**Slow routes.** Every `/api/*` request is timed from dispatch to response. Requests
over 500 ms are logged with their method, route pattern and wall time:

```
[slow] GET /api/activity/user/awards 2601 ms
```

The pattern is logged, not the URL (`/api/panel/:token`, never the token) and the
query string is dropped. The time is wall time, so a handler that awaits Discord is
slow here without blocking the loop; compare with the `[lag]` lines to tell the two apart.

**Boot and maintenance.** `[db] planner stats: analyze in 425 ms` on boot and
`[db] optimize finished in 0 ms` after the daily job.

### How to read them

- `[slow]` without a `[lag]` line next to it: the route waited on I/O, not on the CPU.
  Annoying for that user, harmless to everyone else.
- `[lag]` lines with `finished meanwhile` naming one route: that route freezes the bot.
  Fix that query (see `scripts/profile-routes.ts`).
- Several short lags in a row with no culprit: look at gateway bursts or card renders.
- Tune the thresholds in `src/core/lag.ts` (`LAG_WARN_MS`, `SLOW_ROUTE_MS`) if the
  journal is too noisy.

## Connection settings

Set on every connection by `applyConnectionPragmas` in `src/db/index.ts` (values in
`CONNECTION_TUNING`). Tests run on `:memory:`, where the pragmas are accepted and
mostly irrelevant.

| Pragma | Value | Why |
|---|---|---|
| `journal_mode` | `WAL` | unchanged: readers do not block the writer |
| `synchronous` | `NORMAL` | the documented pairing for WAL. A power cut can lose the last few commits, never corrupt the file; capture rows are re-creatable from Discord, and `FULL` fsyncs on every commit |
| `busy_timeout` | 5000 ms | wait on a lock instead of failing at once with `SQLITE_BUSY`; needed before a second connection (a read worker) exists |
| `cache_size` | -65536 (64 MB) | the default is 2 MB, so every scan of the 1.5 M row table re-read pages through the OS. 64 MB holds the hot indexes |
| `mmap_size` | 1 GiB | maps the file so reads skip a copy into SQLite's cache. It is address space, not memory; the OS page cache stays the real limit |

Memory: the 64 MB cache is per connection. Production has 4 GB and a roughly 460 MB
database, so a second connection costs another 64 MB at most.

## Planner statistics

SQLite chooses indexes from statistics in `sqlite_stat1`. The production database had
none, because nobody ever ran `ANALYZE`.

- **On boot** (`initDb`): if `sqlite_stat1` is empty, a sampled `ANALYZE`
  (`analysis_limit = 1000`) runs. On the 464 MB copy it took 0.4 s (once 2 s on a cold
  file cache), so it delays boot, not requests. Otherwise `PRAGMA optimize` runs, which
  returns at once when nothing changed much.
- **Daily** at 04:15 server time (schedule `db-optimize`, static cron): `PRAGMA optimize`,
  which re-analyses tables that grew a lot. Logged with its duration.

## Measuring a change

`scripts/profile-routes.ts` calls every parameter-free GET activity route for `30d`,
`year` and `all` with an admin session and prints the wall time, slowest first.

```sh
cp /path/to/asuka.sqlite /tmp/copy.sqlite      # always a copy: ANALYZE writes, and it is member data
DISCORD_TOKEN=x CLIENT_ID=x CLIENT_SECRET=x GUILD_ID=1 NODE_ENV=production \
  bun scripts/profile-routes.ts /tmp/copy.sqlite --out before.json
# change something, then
... bun scripts/profile-routes.ts /tmp/copy.sqlite --compare before.json
```

Notes: one fresh process per run, because the memo (fresh for 10 minutes) would otherwise serve the
second call; run it three times and compare medians, because other work on the machine
moves single runs by 30 percent; a warm local copy understates production, where the page
cache is smaller than the database. The script calls the route handlers in the same
process, and the activity reads run in the worker, so it measures worker round trips one
at a time (see [activity/workers.md](activity/workers.md)); set `ACTIVITY_READ_WORKER=off`
to time the queries inline. Delete the copy afterwards.

## After deploying

Restart the service, then watch `journalctl -u asuka -f` for `[lag]` and `[slow]` lines.
Wrapped snapshots are stored, so after a deploy the admin should discard any Wrapped preview
and run the processing again: old snapshots still render but lack the new fields.
