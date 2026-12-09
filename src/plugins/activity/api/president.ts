/**
 * President-tier activity routes: aggregate numbers only, never names.
 *
 * | Route | Answers with |
 * |---|---|
 * | `GET /api/activity/president/connection` | `PresidentConnection` |
 * | `GET /api/activity/president/weekly` | `PresidentWeeklySeries` |
 * | `GET /api/activity/president/groups` | `PresidentGroupSizes` |
 * | `GET /api/activity/president/engagement` | `PresidentEngagement` |
 * | `GET /api/activity/president/clubs` | `PresidentClubEventHealth` |
 *
 * All take `?period=week` or `?period=term` (`week` when it is missing) and
 * answer 400 with `{ error }` for anything else. A handler asks the query
 * module for the scope of the request, which holds the period and, for the
 * longer of the two, the shorter one it must not be subtracted from.
 *
 * The only code this file may load is the president query module (and the
 * group detection). It must never import the admin or user queries, the
 * database or the tables: whatever a handler returns is built by a function
 * that cannot return a name or an id. A test reads this file and fails on any
 * other import. See docs/activity/queries-president.md.
 *
 * The query runs through a {@link PresidentRunner}. The default one calls the
 * query here, on the main thread; the read worker installs one that runs the
 * same query, by name, on its own thread (`../worker/cached.ts`), so a slow
 * query never stalls the bot. Either way the answer comes out of one of the
 * five query functions imported below.
 */
import type { ApiRoute } from "../../../core/plugin.ts";
import {
  clubEventHealth,
  connection,
  engagement,
  groupSizes,
  presidentScope,
  weeklySeries,
} from "../queries/president.ts";
import type { PresidentScope } from "../queries/president.ts";

/** The query behind each route, by the route's last path segment. */
const QUERIES = {
  connection,
  weekly: weeklySeries,
  groups: groupSizes,
  engagement,
  clubs: clubEventHealth,
} satisfies Record<string, (scope: PresidentScope) => object>;

/** The last path segment of a president route, which names its query. */
export type PresidentQueryName = keyof typeof QUERIES;

/**
 * Runs the named president query for a scope and returns its plain object of
 * numbers. It must run exactly the query {@link QUERIES} maps the name to.
 */
export type PresidentRunner = (name: PresidentQueryName, scope: PresidentScope) => Promise<object> | object;

/** The default runner: the query, here and now. */
const inlineRunner: PresidentRunner = (name, scope) => QUERIES[name](scope);

/** The runner the routes use. */
let runner: PresidentRunner = inlineRunner;

/**
 * Choose where the president queries run.
 *
 * @param next - A runner that runs the same query by name elsewhere (the read
 *   worker does), or null to go back to running it inline.
 */
export function setPresidentRunner(next: PresidentRunner | null): void {
  runner = next ?? inlineRunner;
}

/**
 * Build one president route.
 *
 * The handler never lets an error out. An error's text can quote what the
 * failing code was working on, ids included, and an uncaught one is shown to
 * the caller as it is when the server runs in development mode. So the cause
 * goes to the server log and the president gets a fixed message.
 *
 * @param name - Last segment of the path; also names the query.
 * @param now - The clock, or undefined to use the real one.
 * @returns The route. It answers 400 when `?period=` is not `week` or `term`,
 *   without repeating the value it was given, 504 with a fixed message when the
 *   query ran out of time in the read worker, and 500 with
 *   `{ error: "internal error" }` when anything else goes wrong.
 */
function presidentRoute(name: PresidentQueryName, now: (() => number) | undefined): ApiRoute {
  return {
    method: "GET",
    path: `/api/activity/president/${name}`,
    access: "president",
    async handle(req) {
      try {
        const value = new URL(req.url).searchParams.get("period");
        let scope;
        try {
          scope = presidentScope(value, now?.());
        } catch (error) {
          if (error instanceof RangeError) return Response.json({ error: error.message }, { status: 400 });
          throw error;
        }
        return Response.json(await runner(name, scope));
      } catch (error) {
        if (error instanceof Error && error.name === "ReadTimeoutError") {
          return Response.json({ error: "the query took too long, try again in a minute" }, { status: 504 });
        }
        console.error(`[activity] president ${name} query failed:`, error);
        return Response.json({ error: "internal error" }, { status: 500 });
      }
    },
  };
}

/**
 * Build the president-tier routes around a clock.
 *
 * The clock only decides which UTC day it is: both periods end at 00:00 UTC of
 * that day, so two requests on the same day are answered for the same scope.
 *
 * @param now - Returns the current time in unix seconds. Leave it out to use
 *   the real clock; tests pass a fixed one.
 * @returns The five routes, all `access: "president"`.
 */
export function createPresidentRoutes(now?: () => number): ApiRoute[] {
  return (Object.keys(QUERIES) as PresidentQueryName[]).map((name) => presidentRoute(name, now));
}

/** The president-tier activity routes, on the real clock. Collected by `../api.ts`. */
export const presidentRoutes: ApiRoute[] = createPresidentRoutes();
