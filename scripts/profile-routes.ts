/**
 * Profile every parameter-free GET activity route against a copy of a database.
 *
 * Usage:
 *
 * ```sh
 * DISCORD_TOKEN=x CLIENT_ID=x CLIENT_SECRET=x GUILD_ID=1 NODE_ENV=production \
 *   bun scripts/profile-routes.ts <db-copy.sqlite> [--out run.json] [--compare before.json] [--periods 30d,year,all]
 * ```
 *
 * The script runs `initDb()` first, exactly as boot does, so the numbers include
 * whatever boot does to the database (migrations, `ANALYZE`). The database path is an argument, not the live file: pragmas such as `ANALYZE`
 * and `PRAGMA optimize` write to it, and a production copy holds member data, so
 * always pass a throwaway copy. Each route is called once with an admin session
 * (cold memo, warm OS page cache if the file was read before), one after the
 * other, and the wall time of `route.handle` is printed, slowest first.
 *
 * With `--out` the run is also saved as JSON. With `--compare` a previous JSON is
 * loaded and the table gains `before`, `after` and `delta` columns.
 *
 * Not a test: it needs a real database and takes tens of seconds. See
 * `docs/performance.md`.
 */

/** One measured route call. */
export interface ProfileRow {
  /** Route path plus period, for example `/api/activity/user/awards all`. */
  key: string;
  /** Wall time of `route.handle` in whole milliseconds, or -1 if it threw. */
  ms: number;
  /** Error message (truncated) when the call threw, else empty. */
  error: string;
}

/**
 * Parse command-line arguments.
 *
 * @param argv - Arguments after the script name.
 * @returns The database path and the optional flags.
 */
export function parseArgs(argv: string[]): { db: string; out?: string; compare?: string; periods: string[] } {
  const flags: Record<string, string> = {};
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith("--")) flags[a.slice(2)] = argv[++i] ?? "";
    else positional.push(a);
  }
  if (!positional[0]) {
    throw new Error("usage: bun scripts/profile-routes.ts <db-copy.sqlite> [--out run.json] [--compare before.json] [--periods 30d,year,all]");
  }
  return {
    db: positional[0],
    out: flags.out,
    compare: flags.compare,
    periods: (flags.periods ?? "30d,year,all").split(",").filter(Boolean),
  };
}

/**
 * Render rows as a fixed-width table, slowest first.
 *
 * @param rows - Measured rows.
 * @param before - Optional earlier run keyed by row key; adds before and delta columns.
 * @returns The table text.
 */
export function formatTable(rows: ProfileRow[], before?: Map<string, number>): string {
  const sorted = [...rows].sort((a, b) => b.ms - a.ms);
  const w = Math.max(5, ...sorted.map((r) => r.key.length));
  const head = before
    ? `${"route".padEnd(w)}  ${"before".padStart(8)}  ${"after".padStart(8)}  ${"delta".padStart(8)}`
    : `${"route".padEnd(w)}  ${"ms".padStart(8)}`;
  const lines = [head, "-".repeat(head.length)];
  for (const r of sorted) {
    const err = r.error ? `  ERROR ${r.error}` : "";
    if (before) {
      const b = before.get(r.key);
      const delta = b === undefined || r.ms < 0 ? "" : `${r.ms - b >= 0 ? "+" : ""}${r.ms - b}`;
      lines.push(`${r.key.padEnd(w)}  ${String(b ?? "").padStart(8)}  ${String(r.ms).padStart(8)}  ${delta.padStart(8)}${err}`);
    } else {
      lines.push(`${r.key.padEnd(w)}  ${String(r.ms).padStart(8)}${err}`);
    }
  }
  return lines.join("\n");
}

if (import.meta.main) {
  const args = parseArgs(process.argv.slice(2));
  // The db module reads DATABASE_PATH when first imported, so set it first.
  process.env.DATABASE_PATH = args.db;
  const { initDb } = await import("../src/db/index.ts");
  // Same as boot: migrations (a no-op on an up-to-date copy), then the planner statistics.
  const bootStart = performance.now();
  initDb();
  console.log(`initDb (boot work): ${Math.round(performance.now() - bootStart)} ms\n`);
  const { activityRoutes } = await import("../src/plugins/activity/api.ts");
  const ctx: any = {
    client: { guilds: { cache: new Map() } },
    guildId: process.env.GUILD_ID,
    params: {},
    session: { userId: "1", role: "admin" },
  };
  const routes = activityRoutes.filter(
    (r: any) => r.method === "GET" && !r.path.includes(":") && !/wrapped|backfill/.test(r.path),
  );
  const rows: ProfileRow[] = [];
  for (const r of routes) {
    for (const period of args.periods) {
      const key = `${r.path} ${period}`;
      const req = new Request(`http://x${r.path}?period=${period}`);
      const t = performance.now();
      try {
        await r.handle(req, ctx);
        rows.push({ key, ms: Math.round(performance.now() - t), error: "" });
      } catch (e: any) {
        rows.push({ key, ms: -1, error: String(e?.message ?? e).slice(0, 60) });
      }
    }
  }
  let before: Map<string, number> | undefined;
  if (args.compare) {
    const prev = (await Bun.file(args.compare).json()) as ProfileRow[];
    before = new Map(prev.map((p) => [p.key, p.ms]));
  }
  console.log(formatTable(rows, before));
  const total = rows.reduce((s, r) => s + Math.max(0, r.ms), 0);
  console.log(`\n${rows.length} calls, ${total} ms in total`);
  if (args.out) await Bun.write(args.out, JSON.stringify(rows, null, 2));
}
