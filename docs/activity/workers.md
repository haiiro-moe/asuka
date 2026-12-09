# Activity reads: the read worker and the warm memo

Everything in the bot runs on one thread: the Discord gateway, `Bun.serve` and, before this, every
statistics query. `bun:sqlite` is synchronous, so a 2 to 6 second `period=all` scan froze message
handling and every other web request for that long, and a dashboard page fires several at once.
The heavy activity reads now run in a **Bun Worker with its own SQLite connection**, and their
results are kept **warm** in a memo that is refreshed in the background.

On a copy of the production database (8 heavy `period=all` routes fired at once through the real
web server, a second process calling `/api/me` every 20 ms; `scripts/compare-worker.ts --lag`,
five rounds per mode on 2026-12-09, on a shared machine):

| | slowest `/api/me` answer | probes over 50 ms | longest event-loop stall | whole burst |
|---|---|---|---|---|
| inline (before) | 10.1 to 15.7 s | 1 per round (the one stuck behind the burst) | 8.2 to 13.6 s | 10.1 to 15.7 s |
| worker | 8 to 15 ms | 0 | 7 to 33 ms | 9.4 to 14.2 s |

The burst takes as long as before (one worker runs the queries one after another); the difference
is that nothing else waits for it. With the warm memo the heavy views are usually already computed,
so the burst itself is fast too.

## How a read flows

```
route handler (main thread)
  parse ?period=            -> 400 on a bad value
  key: route, period, extra (voice ready, guild emoji), exclusion signature
  memo (api/memo.ts)        -> fresh: answer now
                            -> stale: answer now with it, refresh in the background (once per key)
                            -> missing or too old: wait for one computation (shared by every caller)
  read pool (worker/pool.ts)
    queue: requests first, then background work
    worker thread (worker/read-worker.ts): own read-only connection, one read transaction per job
      runReadJob(name, args) -> { value, exclusions }
  names from the guild cache (channel, emoji) added on the main thread
  JSON
```

The worker only ever runs the **pure SQL part** of a route: a job takes plain arguments (a period, a
flag, a list of ids) and returns plain rows. Whatever needs the Discord client stays on the main
thread: channel and thread names, the guild's custom emoji ids and names, the period itself
(`term` reads the president row there), voice readiness. The values the result depends on are
passed in, so the result always matches the memo key it is filed under.

## Files

| File | What |
|---|---|
| `src/plugins/activity/worker/jobs.ts` | `READ_JOBS`: every user, admin and president read, by name (`user/awards`, `admin/drift`, `president/connection`, ...), with typed arguments and results; `runReadJob` |
| `src/plugins/activity/worker/read-worker.ts` | the worker entry: opens its connection, makes it read-only, answers `job` messages |
| `src/plugins/activity/worker/protocol.ts` | the messages (`job`, `ready`, `result`) |
| `src/plugins/activity/worker/read-only.ts` | `enforceReadOnly`: `PRAGMA query_only` and the check |
| `src/plugins/activity/worker/pool.ts` | `ReadPool` and the shared `readPool`: queue, priorities, fallback, timeouts |
| `src/plugins/activity/worker/cached.ts` | `cachedRead`, `readView`, `uncachedRead`, `warmable`, `timeoutResponse`; hands the pool to the president routes |
| `src/plugins/activity/worker/warm.ts` | the warm schedule (`activity-warm`) |
| `src/plugins/activity/api/memo.ts` | the memo, stale-while-revalidate |
| `src/plugins/activity/api/{user,admin,president}.ts` | the routes |
| `scripts/compare-worker.ts` | equality and lag check on a database copy |

## The worker

- **Started** by the pool on the first call, with `new Worker(new URL("./read-worker.ts", import.meta.url))`.
  The URL is relative to the module, so it resolves the same whatever the working directory; the
  deploy ships `src/` as it is (`scripts/bundle.sh`), so the worker file is there.
- **Its connection** comes from `src/db/index.ts` like every other one: same file, same pragmas
  (WAL, 64 MB cache, mmap, busy timeout; see `docs/performance.md`). `initDb()`, the migrations and
  `ANALYZE` never run in the worker; only the main thread calls them, at boot.
- **It never writes.** Before taking any job it switches its connection to `PRAGMA query_only`, so
  SQLite refuses every `INSERT`, `UPDATE`, `DELETE`, `CREATE` or `DROP` with "attempt to write a
  readonly database". It reads the pragma back and reports it in its `ready` message; the pool
  never uses a worker that reports false. No job calls a write path in the first place (the query
  modules have none).
- **One read transaction per job.** Each job runs between `BEGIN` and `COMMIT`, so all its
  statements, and the exclusion list it reports, see the same committed state of the database, as
  an inline call on the single main thread would. It sees everything the main thread committed
  before the job started (WAL readers never see a stale snapshot across transactions).
- **Memory.** Measured on the copy after a warm cycle: the worker adds about 135 MB of process
  memory (its 64 MB SQLite page cache and its own JavaScript heap with the query modules). The
  database pages it reads through `mmap` (about 490 MB of the 464 MB file plus indexes, counted as
  file-backed RSS) are the OS page cache, shared with the main connection and reclaimable.
  Production has 4 GB.

## The pool

| Constant (`worker/pool.ts`) | Value | Meaning |
|---|---|---|
| `READ_POOL_SIZE` | 1 | workers side by side; scans are I/O and cache bound, production has 2 CPUs |
| `READ_CALL_TIMEOUT_MS` | 60 000 | a call that has not finished this long after it was made rejects with `ReadTimeoutError`; the route answers **504** `{ error }` |
| `READ_WORKER_START_TIMEOUT_MS` | 20 000 | a new worker must report `ready` within this |
| `READ_WORKER_RETRY_MS` | 60 000 | after a failed start, reads run inline this long before the next try |

- **Queue and priorities.** Jobs wait on the main thread and go to the worker one at a time.
  Requests from people go before background work (the warm schedule and stale-while-revalidate
  refreshes), so a page load waits behind at most one background job.
- **Inline fallback.** A call runs on the main thread, exactly as before the worker existed:
  - under `NODE_ENV=test` (tests use `:memory:`, which a second connection cannot see);
  - when `ACTIVITY_READ_WORKER` is `off`, `0`, `false` or `no` (a kill switch: set it in the
    service environment and restart);
  - for 60 s after the worker failed to start (could not be created, an error while loading, not
    ready in time, or a connection that is not read-only); queued calls run inline at once.
  Every fallback is logged.
- **Crash.** If the worker exits or reports an uncaught error, the job it was running is run
  inline (so its caller still gets an answer) and the next call starts a new worker.
- **Timeouts.** A caller gives up after 60 s (504); if its job was still queued it is dropped. A job
  that has itself been *running* 60 s means the worker is stuck: the worker is terminated and the
  next job starts a new one. A job that only waited long in the queue does not cost the worker its
  life; its result is dropped when it arrives.
- **Errors** inside a job come back as errors (name, message, the worker's stack) and reach the
  route like an inline error: the dispatcher answers 500.
- The worker is `unref`'d while idle, so it never keeps a script alive.
- Under `bun run dev` (`--hot`) a reload builds a new pool, whose worker loads the new code; the old
  worker stays idle until the dev server restarts. Production (`bun src/index.ts`) never reloads.

### Bun.serve's idle timeout

`Bun.serve` closes a request that has sent nothing for 10 s (`idleTimeout`, default 10). Before the
worker that timer could not fire during a query, because the loop was blocked; now the loop is free
while a request waits in the worker's queue, so a cold burst longer than 10 s gets the last requests
reset (seen once on the copy). The `/api/*` handler in `src/web/server.ts` must raise it per request
to more than `READ_CALL_TIMEOUT_MS`: `srv.timeout(req, 75)`. In steady state the warm memo answers
the heavy views at once, so this matters after a restart and for views that are not warmed.

## The memo

`api/memo.ts`. A result is kept per **route, `?period=`, user id (when it depends on who asks or
whom it is about), `extra`, and the exclusion signature**.

| Age of the kept result | What a read gets |
|---|---|
| under 10 min (`USER_MEMO_WINDOW_SECONDS`) | the result, nothing runs |
| 10 min to 1 h (`USER_MEMO_MAX_STALE_SECONDS`) | the result at once, and one background refresh of the key starts unless one is running; a failed refresh is logged and the older result stays |
| over 1 h, or missing | waits for a computation; callers asking for the same key at the same time share it |

- **Exclusions apply on the next read.** The exclusion signature is read on the main thread for
  every request and is part of the key, so a list saved by any writer selects a different entry on
  the very next read: results built under an older list are never served, fresh or stale. The
  worker reads the list itself (it is never cached, `exclusion.ts` reads the config on every call),
  inside the job's read transaction, and reports which list it used; the result is filed under
  that list. So if the list changes between the request and the job, the result is not filed under
  a list it was not built with.
- At most 256 results (`USER_MEMO_MAX_ENTRIES`), least recently used dropped first. In this
  process only; a restart starts empty.
- `userMemo` (synchronous, fresh-or-compute) stays for callers that cannot await.

### What is memoised, warmed, live

| Views | Worker | Memo | Warmed |
|---|---|---|---|
| user: rhythm, emoji, emoji-trend, reacted, channels, voice, sharing, awards | yes | yes | 30d, year, all |
| user: emoji-graveyard (does not depend on the period: one entry for every period) | yes | yes | once |
| admin: drift, channels, clubs-events, relations (each kind) | yes | yes | 30d, year, all |
| admin: inspect (per member) | yes | yes, keyed by the member | no: computed on first look, then stale-while-revalidate |
| admin: moderation, offenders, newcomers, economy, bot (cheap) | yes | no: live on every call | no |
| president: all five | yes | no | no |
| user: voice-status | no (one tiny query) | no | no |

Admin views used to be read live; the heavy ones can now be up to ten minutes old, like the user
views always were.

### The president routes

`api/president.ts` may import only the president queries (a test holds it to that), so it cannot
import the pool. It runs its query through a `PresidentRunner`; the default runs the query inline,
and `worker/cached.ts` installs one that runs the same query, by name, in the worker
(`president/connection` and so on). Either way the answer comes out of one of the five president
query functions, so the rule that a president handler cannot return a name or an id still holds.

## The warm schedule

`worker/warm.ts`, schedule `activity-warm`, cron `*/9 * * * *` (a static literal: plugin modules
load before the database).

- One cycle refreshes every warmed view above for `30d`, `year` and `all`: 43 jobs.
- Jobs go to the worker one at a time in its background lane, with 1 s between them
  (`WARM_STAGGER_MS`), so a cycle never holds the worker for more than one job.
- Results are fresh for 10 min and the cycle runs every 9 (6 across the hour), so warmed entries are
  replaced before they go stale.
- A cycle is skipped while the previous one runs, and while reads run inline (warming inline would
  block the bot every nine minutes, the thing the worker is there to avoid); the inline skip is
  logged once.
- A failed refresh is logged and the cycle goes on; the memo keeps the older result.
- Cost, measured on the copy: 13 to 17 s of worker time per cycle (most of it `user/awards`,
  `admin/channels` and `user/sharing` for `all`), so a cycle lasts about a minute with the pauses;
  the main thread's worst stall during a cycle was 4 to 6 ms. Production is slower (less page
  cache), still on the worker's thread.

## Log lines

```
[activity] read worker failed to start (not ready after 20000 ms); reads run inline for 60 s
[activity] read worker crashed (exited with code 1); a new one starts on the next call
[activity] running read job user/awards inline after the crash
[activity] read job user/awards ran for 60000 ms; restarting the read worker
[activity] background refresh of user/awards all failed; serving the older result: ...
[activity] warming admin/drift year failed: ...
[activity] warm cycle skipped: reads run inline, and warming inline would block the bot
```

`[lag]` and `[slow]` lines (`docs/performance.md`) still apply: a `[slow]` line for a worker route
with no `[lag]` line beside it is a request that waited for the worker, not a freeze.

## Adding a read

1. Add a job to `READ_JOBS` in `worker/jobs.ts`: one call of a query function with plain arguments.
2. In the route, build the arguments on the main thread and read through `readView` (memoised, with
   a `MemoView`), `cachedRead` (memoised with a custom key) or `uncachedRead` (live). Add names from
   the guild cache after. Answer `timeoutResponse(err)` when it is not null.
3. Heavy and the same for everyone: export it as a `warmable` in the route file's warm list.
4. Add the job to `jobCalls` in `scripts/compare-worker.ts` (a test fails until every job is there)
   and run the equality check.

## Checking it

```sh
cp /path/to/asuka.sqlite /tmp/copy.sqlite      # a copy: initDb writes, and it is member data
DISCORD_TOKEN=x CLIENT_ID=x CLIENT_SECRET=x GUILD_ID=1 NODE_ENV=production \
  bun scripts/compare-worker.ts /tmp/copy.sqlite            # equality: exit 1 on any difference
... bun scripts/compare-worker.ts /tmp/copy.sqlite --lag    # inline vs worker under a burst
rm /tmp/copy.sqlite*
```

On the production copy (2026-12-09): **143 of 143 job calls equal** (every job, every period, the
president jobs for week and term, inspect for the three most active members, the graveyard over 200
custom emoji ids).

Tests: `worker/pool.test.ts` (real worker on a file copy: equality for every job, no write to the
file, read-only connection, exclusion change seen by the next job, errors; stand-in workers for
crash, failed start, not read-only, stuck job, queue timeout, priorities, a free main thread),
`worker/warm.test.ts`, `worker/cached.test.ts` (president runner, 504 on every tier, graveyard key,
inspect key), `api/memo.test.ts` (stale-while-revalidate), `api/user.test.ts`, `api/admin.test.ts`.
