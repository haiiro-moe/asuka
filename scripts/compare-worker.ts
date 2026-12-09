/**
 * Check the activity read worker against the inline path on a copy of a
 * database, and measure how the main thread fares while heavy routes run.
 *
 * Usage:
 *
 * ```sh
 * DISCORD_TOKEN=x CLIENT_ID=x CLIENT_SECRET=x GUILD_ID=1 NODE_ENV=production \
 *   bun scripts/compare-worker.ts <db-copy.sqlite> [--lag] [--rounds 3]
 * ```
 *
 * **Equality** (default): every read job (`src/plugins/activity/worker/jobs.ts`)
 * for every period (`7d`, `week`, `30d`, `term`, `year`, `all`; the president
 * jobs for `week` and `term`) runs inline on this thread and in the worker, with
 * the same arguments. The JSON of the two results and the exclusion signatures
 * must match. Prints one line per call and exits with 1 on any difference.
 *
 * **Lag** (`--lag`): starts the real web server (`startWebServer`, with a
 * stand-in Discord client that makes every caller an admin) on a free port.
 * For each mode, inline then worker, it clears the memo and fires the heavy
 * `period=all` routes at once, as a dashboard does, while a second process
 * calls `/api/me` every 20 ms. It prints the slowest probe answer and the
 * longest event-loop stall seen during the burst. Repeated `--rounds` times.
 *
 * Like `scripts/profile-routes.ts`, the script runs `initDb()` first (migrations,
 * planner statistics), which writes to the file, so always pass a throwaway copy
 * and delete it afterwards: a production copy holds member data. See
 * docs/activity/workers.md.
 */
import type { ReadJobName } from "../src/plugins/activity/worker/jobs.ts";
import type { ReadPool } from "../src/plugins/activity/worker/pool.ts";

/** One job call to compare. */
export interface JobCall {
  /** `job period`, for the report. */
  label: string;
  /** The job. */
  name: ReadJobName;
  /** Its arguments. */
  args: unknown;
}

/** What a call to {@link jobCalls} needs beyond the clock. */
export interface JobCallInput {
  /** The time the periods end at, in unix seconds. */
  now: number;
  /** Custom emoji ids for the graveyard job. */
  emojiIds: string[];
  /** Member ids for the inspect job. */
  userIds: string[];
}

/** The `?period=` values of the user and admin routes. */
export const COMPARE_PERIODS = ["7d", "week", "30d", "term", "year", "all"] as const;

/** The `?period=` values of the president routes. */
export const COMPARE_PRESIDENT_PERIODS = ["week", "term"] as const;

/**
 * Every job with arguments for every period, the way the routes build them.
 * The result covers every job in `READ_JOBS` (a test checks it).
 *
 * @param input - The clock, emoji ids and member ids.
 * @returns The calls, in job order.
 */
export async function jobCalls(input: JobCallInput): Promise<JobCall[]> {
  const { parsePeriodParam } = await import("../src/plugins/activity/time.ts");
  const { voiceReady } = await import("../src/plugins/activity/voice-ready.ts");
  const { presidentScope } = await import("../src/plugins/activity/queries/president.ts");
  const { RELATION_KINDS } = await import("../src/plugins/activity/queries/admin.ts");
  const voice = voiceReady(input.now);
  const calls: JobCall[] = [];
  const add = (name: ReadJobName, label: string, args: unknown) => calls.push({ label: `${name} ${label}`, name, args });
  add("user/emoji-graveyard", "(any period)", { emojiIds: input.emojiIds });
  for (const raw of COMPARE_PERIODS) {
    const period = parsePeriodParam(raw, input.now);
    for (const name of ["user/emoji", "user/emoji-trend", "user/reacted", "user/channels", "user/sharing"] as const) {
      add(name, raw, { period });
    }
    for (const name of ["user/rhythm", "user/voice", "user/awards", "admin/drift"] as const) {
      add(name, raw, { period, voiceReady: voice });
    }
    for (const name of [
      "admin/moderation",
      "admin/offenders",
      "admin/newcomers",
      "admin/channels",
      "admin/economy",
      "admin/clubs-events",
      "admin/bot",
    ] as const) {
      add(name, raw, { period });
    }
    for (const kind of RELATION_KINDS) {
      add("admin/relations", `${raw} ${kind}`, { period, kind, voiceReady: kind === "voice" ? voice : undefined });
    }
    for (const userId of input.userIds) add("admin/inspect", `${raw} ${userId}`, { period, userId });
  }
  for (const raw of COMPARE_PRESIDENT_PERIODS) {
    const scope = presidentScope(raw, input.now);
    for (const name of ["president/connection", "president/weekly", "president/groups", "president/engagement", "president/clubs"] as const) {
      add(name, raw, { scope });
    }
  }
  return calls;
}

/** One compared call. */
export interface CompareRow {
  /** The call's label. */
  label: string;
  /** Inline wall time in milliseconds. */
  inlineMs: number;
  /** Worker wall time in milliseconds (round trip). */
  workerMs: number;
  /** True when the results' JSON and the exclusion signatures match. */
  equal: boolean;
  /** Why not, when they differ or one side threw. */
  note: string;
}

/**
 * Run each call inline on this thread and in the pool's worker and compare.
 *
 * @param pool - A pool in worker mode, on the same database file as this thread.
 * @param calls - The calls.
 * @returns One row per call.
 */
export async function compareJobs(pool: ReadPool, calls: JobCall[]): Promise<CompareRow[]> {
  const { runReadJob } = await import("../src/plugins/activity/worker/jobs.ts");
  const rows: CompareRow[] = [];
  for (const call of calls) {
    let inline: { value: unknown; exclusions: string } | Error;
    let worker: { value: unknown; exclusions: string } | Error;
    let t = performance.now();
    try {
      inline = runReadJob(call.name, call.args as never);
    } catch (error) {
      inline = error instanceof Error ? error : new Error(String(error));
    }
    const inlineMs = performance.now() - t;
    t = performance.now();
    try {
      worker = await pool.run(call.name, call.args as never);
    } catch (error) {
      worker = error instanceof Error ? error : new Error(String(error));
    }
    const workerMs = performance.now() - t;
    let equal = false;
    let note = "";
    if (inline instanceof Error || worker instanceof Error) {
      // Both failing the same way also counts as equal.
      equal = inline instanceof Error && worker instanceof Error && inline.message === worker.message;
      note = `inline: ${inline instanceof Error ? inline.message : "ok"}; worker: ${worker instanceof Error ? worker.message : "ok"}`;
    } else if (JSON.stringify(inline.value) !== JSON.stringify(worker.value)) {
      note = "results differ";
    } else if (inline.exclusions !== worker.exclusions) {
      note = "exclusion signatures differ";
    } else {
      equal = true;
    }
    rows.push({ label: call.label, inlineMs: Math.round(inlineMs), workerMs: Math.round(workerMs), equal, note });
  }
  return rows;
}

/** Summary of probe answer times from the probe process. */
interface ProbeStats {
  count: number;
  max: number;
  p50: number;
  p95: number;
  over50: number;
}

/** The probe process: GET the URL every 20 ms until stdin says stop, then print stats as JSON. */
const PROBE_SOURCE = `
const url = process.env.PROBE_URL, cookie = process.env.PROBE_COOKIE;
let stop = false;
(async () => { for await (const _ of Bun.stdin.stream()) { stop = true; break; } stop = true; })();
const times = [];
while (!stop) {
  const t = performance.now();
  const res = await fetch(url, { headers: { cookie } });
  await res.arrayBuffer();
  times.push(performance.now() - t);
  await Bun.sleep(20);
}
times.sort((a, b) => a - b);
const at = (q) => times[Math.min(times.length - 1, Math.floor(q * times.length))] ?? 0;
console.log(JSON.stringify({ count: times.length, max: times.at(-1) ?? 0, p50: at(0.5), p95: at(0.95), over50: times.filter((x) => x > 50).length }));
`;

/** The heavy routes a dashboard fires at once, all with `period=all`. */
const BURST = [
  "/api/activity/user/awards",
  "/api/activity/user/sharing",
  "/api/activity/user/channels",
  "/api/activity/user/rhythm",
  "/api/activity/user/emoji-trend",
  "/api/activity/admin/channels",
  "/api/activity/admin/drift",
  "/api/activity/admin/relations",
];

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const dbPath = argv.find((a) => !a.startsWith("--"));
  if (!dbPath) throw new Error("usage: bun scripts/compare-worker.ts <db-copy.sqlite> [--lag] [--rounds 3]");
  const lagMode = argv.includes("--lag");
  const roundsAt = argv.indexOf("--rounds");
  const rounds = roundsAt >= 0 ? Number(argv[roundsAt + 1] ?? 3) : 3;
  // The db module reads these when first imported, so set them first.
  process.env.DATABASE_PATH = dbPath;
  process.env.WEB_PORT ??= String(20000 + Math.floor(Math.random() * 20000));

  const { initDb, sqlite } = await import("../src/db/index.ts");
  initDb();
  const { readPool } = await import("../src/plugins/activity/worker/pool.ts");
  const { nowSec } = await import("../src/core/util.ts");

  if (!lagMode) {
    const emojiIds = (sqlite.query("SELECT DISTINCT substr(emoji, 8) AS id FROM activity_emoji WHERE emoji LIKE 'custom:%' LIMIT 200").all() as { id: string }[]).map((r) => r.id);
    const userIds = (sqlite.query("SELECT user_id AS id FROM activity_messages GROUP BY user_id ORDER BY count(*) DESC LIMIT 3").all() as { id: string }[]).map((r) => r.id);
    const calls = await jobCalls({ now: nowSec(), emojiIds, userIds });
    console.log(`${calls.length} calls (${emojiIds.length} emoji ids, ${userIds.length} members for inspect)\n`);
    const rows = await compareJobs(readPool, calls);
    const w = Math.max(...rows.map((r) => r.label.length));
    console.log(`${"call".padEnd(w)}  ${"inline".padStart(7)}  ${"worker".padStart(7)}  result`);
    for (const r of rows) {
      console.log(`${r.label.padEnd(w)}  ${String(r.inlineMs).padStart(7)}  ${String(r.workerMs).padStart(7)}  ${r.equal ? "equal" : `DIFF ${r.note}`}${r.equal && r.note ? ` (${r.note})` : ""}`);
    }
    const diffs = rows.filter((r) => !r.equal);
    console.log(`\n${rows.length - diffs.length} of ${rows.length} equal${diffs.length ? `; ${diffs.length} differ` : ""}`);
    readPool.close();
    process.exit(diffs.length ? 1 : 0);
  }

  // --- lag mode -------------------------------------------------------------
  const { getConfig } = await import("../src/db/index.ts");
  const { env } = await import("../src/config/env.ts");
  const { createSessionCookie } = await import("../src/web/auth.ts");
  const { activityRoutes } = await import("../src/plugins/activity/api.ts");
  const { clearUserMemo } = await import("../src/plugins/activity/api/memo.ts");
  const { startWebServer } = await import("../src/web/server.ts");

  // A stand-in Discord client: every caller is a member with Administrator, and the caches are empty.
  const member = { permissions: { has: () => true }, roles: { cache: new Map() } };
  const guild = { members: { fetch: async () => member }, channels: { cache: new Map() }, emojis: { cache: new Map() } };
  const client = { guilds: { fetch: async () => guild, cache: new Map([[env.GUILD_ID, guild]]) } };
  const server = startWebServer(activityRoutes, { client, guildId: env.GUILD_ID, config: getConfig } as never);
  const base = `http://127.0.0.1:${server.port}`;
  const cookie = createSessionCookie({ userId: "1", role: "admin" }).split(";")[0]!;

  /** Fire the burst while the probe runs; report probe times, loop stall and burst time. */
  async function measure(mode: "inline" | "worker"): Promise<void> {
    if (mode === "inline") process.env.ACTIVITY_READ_WORKER = "off";
    else delete process.env.ACTIVITY_READ_WORKER;
    clearUserMemo();
    if (mode === "worker") await readPool.run("admin/bot", { period: { from: 0, to: 1 } }); // start the worker first
    const probe = Bun.spawn(["bun", "-e", PROBE_SOURCE], {
      env: { ...process.env, PROBE_URL: `${base}/api/me`, PROBE_COOKIE: cookie },
      stdin: "pipe",
      stdout: "pipe",
    });
    await Bun.sleep(500);
    let worstStall = 0;
    let due = performance.now() + 10;
    const ticker = setInterval(() => {
      const now = performance.now();
      worstStall = Math.max(worstStall, now - due);
      due = now + 10;
    }, 10);
    const started = performance.now();
    // A request that waits longer than Bun.serve's idle timeout (10 s unless the server raises it) is reset.
    const statuses = await Promise.all(
      BURST.map(async (path) => {
        try {
          return String((await fetch(`${base}${path}?period=all`, { headers: { cookie } })).status);
        } catch {
          return "reset";
        }
      }),
    );
    const burstMs = performance.now() - started;
    await Bun.sleep(300);
    clearInterval(ticker);
    probe.stdin.write("stop\n");
    probe.stdin.end();
    const stats = JSON.parse(await new Response(probe.stdout).text()) as ProbeStats;
    console.log(
      `${mode.padEnd(6)}  burst ${Math.round(burstMs)} ms (${statuses.join(",")})  /api/me: ${stats.count} probes, max ${Math.round(stats.max)} ms, p50 ${Math.round(stats.p50)}, p95 ${Math.round(stats.p95)}, ${stats.over50} over 50 ms  worst loop stall ${Math.round(worstStall)} ms`,
    );
  }

  console.log(`burst: ${BURST.length} routes with period=all, at once\n`);
  for (let i = 0; i < rounds; i++) {
    await measure("inline");
    await measure("worker");
  }
  server.stop(true);
  readPool.close();
  process.exit(0);
}
