import { afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import type { ApiContext, ApiRoute } from "../../../core/plugin.ts";
import { initDb } from "../../../db/index.ts";
import { adminRoutes } from "../api/admin.ts";
import { clearUserMemo } from "../api/memo.ts";
import { presidentRoutes } from "../api/president.ts";
import { userRoutes } from "../api/user.ts";
import * as presidentQueries from "../queries/president.ts";
import * as userQueries from "../queries/user.ts";
import { timeoutResponse } from "./cached.ts";
import { ReadTimeoutError, readPool } from "./pool.ts";

const CTX = {
  client: { guilds: { cache: new Map([["g1", { channels: { cache: new Map() }, emojis: { cache: new Map([["e-unused-9", { id: "e-unused-9", name: "ghost" }]]) } }]]) } },
  guildId: "g1",
  params: { userId: "123" },
  session: { userId: "u1", role: "admin" },
} as unknown as ApiContext;

/** Find a route by path. */
function find(routes: ApiRoute[], path: string): ApiRoute {
  const route = routes.find((r) => r.path === path);
  if (!route) throw new Error(`no route ${path}`);
  return route;
}

/** Call a route and read its status and body. */
async function call(route: ApiRoute, query: string) {
  const res = await route.handle(new Request(`http://x${route.path}${query}`), CTX);
  return { status: res.status, body: (await res.json()) as unknown };
}

beforeAll(() => {
  initDb();
});

beforeEach(() => clearUserMemo());
afterEach(() => clearUserMemo());

test("the president routes run their query through the read pool, by name", async () => {
  const run = spyOn(readPool, "run");
  try {
    const res = await call(find(presidentRoutes, "/api/activity/president/connection"), "?period=week");
    expect(res.status).toBe(200);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]![0]).toBe("president/connection");
    // The same query as the inline path, for the same scope.
    const scope = (run.mock.calls[0]![1] as { scope: presidentQueries.PresidentScope }).scope;
    expect(res.body).toEqual(JSON.parse(JSON.stringify(presidentQueries.connection(scope))));
  } finally {
    run.mockRestore();
  }
});

test("every president route maps to its own president job", async () => {
  const run = spyOn(readPool, "run");
  try {
    for (const route of presidentRoutes) await call(route, "?period=term");
    expect(run.mock.calls.map((c) => c[0])).toEqual([
      "president/connection",
      "president/weekly",
      "president/groups",
      "president/engagement",
      "president/clubs",
    ]);
  } finally {
    run.mockRestore();
  }
});

test("a read that runs out of time is a 504 on every tier, memoised or not", async () => {
  const run = spyOn(readPool, "run").mockImplementation(() => Promise.reject(new ReadTimeoutError("x", 60_000)));
  const error = { error: "the query took too long, try again in a minute" };
  try {
    expect(await call(find(userRoutes, "/api/activity/user/awards"), "?period=all")).toEqual({ status: 504, body: error });
    expect(await call(find(adminRoutes, "/api/activity/admin/drift"), "?period=all")).toEqual({ status: 504, body: error });
    expect(await call(find(adminRoutes, "/api/activity/admin/bot"), "?period=all")).toEqual({ status: 504, body: error });
    expect(await call(find(adminRoutes, "/api/activity/admin/inspect/:userId"), "?period=all")).toEqual({ status: 504, body: error });
    expect(await call(find(presidentRoutes, "/api/activity/president/weekly"), "?period=week")).toEqual({ status: 504, body: error });
  } finally {
    run.mockRestore();
  }
});

test("any other read error still escapes the user and admin routes (the dispatcher answers 500)", async () => {
  const run = spyOn(readPool, "run").mockImplementation(() => Promise.reject(new Error("disk on fire")));
  try {
    await expect(find(userRoutes, "/api/activity/user/awards").handle(new Request("http://x/?period=all"), CTX)).rejects.toThrow("disk on fire");
    await expect(find(adminRoutes, "/api/activity/admin/bot").handle(new Request("http://x/?period=all"), CTX)).rejects.toThrow("disk on fire");
  } finally {
    run.mockRestore();
  }
  expect(timeoutResponse(new Error("other"))).toBeNull();
});

test("the graveyard does not depend on the period, so every period shares one result", async () => {
  const spy = spyOn(userQueries, "emojiGraveyard");
  try {
    const route = find(userRoutes, "/api/activity/user/emoji-graveyard");
    const a = await call(route, "?period=all");
    const b = await call(route, "?period=30d");
    expect(b).toEqual(a);
    expect(a.body).toEqual([{ id: "e-unused-9", name: "ghost" }]);
    expect(spy).toHaveBeenCalledTimes(1);
  } finally {
    spy.mockRestore();
  }
});

test("admin inspect is memoised per member", async () => {
  const run = spyOn(readPool, "run");
  try {
    const route = find(adminRoutes, "/api/activity/admin/inspect/:userId");
    await call(route, "?period=all");
    await call(route, "?period=all");
    expect(run).toHaveBeenCalledTimes(1);
    const other = { ...CTX, params: { userId: "456" } } as ApiContext;
    await route.handle(new Request("http://x/?period=all"), other);
    expect(run).toHaveBeenCalledTimes(2);
  } finally {
    run.mockRestore();
  }
});
