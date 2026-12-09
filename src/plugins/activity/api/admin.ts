import type { ApiContext, ApiRoute } from "../../../core/plugin.ts";
import { RELATION_KINDS } from "../queries/admin.ts";
import { parsePeriodParam } from "../time.ts";
import { voiceReady } from "../voice-ready.ts";
import type { Period } from "../time.ts";
import type { ChannelHealthRow, NamedChannelHealthRow, RelationKind } from "../types/admin.ts";
import { cachedRead, readView, timeoutResponse, uncachedRead, warmable } from "../worker/cached.ts";
import type { MemoView, Warmable } from "../worker/cached.ts";

/** Resolves a channel or thread id to its display name; null when unknown or gone. */
export type ChannelNameLookup = (channelId: string) => string | null;

/**
 * A {@link ChannelNameLookup} over the locked guild's channel cache
 * (`ctx.client.guilds.cache.get(ctx.guildId)?.channels.cache`). Threads the
 * bot has seen are in that cache too. Nothing is fetched from Discord.
 *
 * @param ctx - The route context.
 */
export function cachedChannelNames(ctx: ApiContext): ChannelNameLookup {
  const cache = ctx.client.guilds.cache.get(ctx.guildId)?.channels.cache;
  return (channelId) => cache?.get(channelId)?.name ?? null;
}

/**
 * Add display names to channel-health rows. Kept apart from the query so the
 * query stays free of discord.js and tests can pass a fake lookup.
 *
 * @param rows - Rows from `channelHealth`.
 * @param lookup - Resolves an id to a name.
 * @returns The rows with `name` and `parentName` (null for a normal channel or an unknown id).
 */
export function withChannelNames(rows: ChannelHealthRow[], lookup: ChannelNameLookup): NamedChannelHealthRow[] {
  return rows.map((r) => ({
    ...r,
    name: lookup(r.channelId),
    parentName: r.parentChannelId == null ? null : lookup(r.parentChannelId),
  }));
}

/** A 400 answer with a JSON `{ error }` body. */
function badRequest(error: string): Response {
  return Response.json({ error }, { status: 400 });
}

/** A Discord user id: digits only. */
const USER_ID = /^\d{1,25}$/;

/** What an admin view gets: the period, its raw `?period=` value (`""` when absent), the URL and the context. */
interface AdminRequest {
  /** The resolved period. */
  period: Period;
  /** The `?period=` value as asked, `""` when absent; the memo key's period. */
  raw: string;
  /** The request URL, for other parameters. */
  url: URL;
  /** The route context. */
  ctx: ApiContext;
}

/**
 * Build an admin GET route under `/api/activity/admin/` that reads `?period=`.
 *
 * The period goes through `parsePeriodParam` (absent means 30 days); an unknown
 * value is answered with 400. The view's result is sent as JSON, or, when it
 * returns a `Response`, as is. A read that ran out of time in the worker is a 504.
 *
 * @param path - The path after `/api/activity/admin/`, may contain `:params`.
 * @param view - Computes the answer for the request.
 */
function adminView(path: string, view: (request: AdminRequest) => unknown): ApiRoute {
  return {
    method: "GET",
    path: `/api/activity/admin/${path}`,
    access: "admin",
    async handle(req, ctx) {
      const url = new URL(req.url);
      const raw = url.searchParams.get("period");
      let period: Period;
      try {
        period = parsePeriodParam(raw);
      } catch (e) {
        if (e instanceof RangeError) return badRequest(e.message);
        throw e;
      }
      let result: unknown;
      try {
        result = await view({ period, raw: raw ?? "", url, ctx });
      } catch (e) {
        const timedOut = timeoutResponse(e);
        if (timedOut) return timedOut;
        throw e;
      }
      return result instanceof Response ? result : Response.json(result);
    },
  };
}

/** Drift: who went quiet. Heavy on every period (a pass over each member's last message). */
const driftView: MemoView<"admin/drift"> = {
  job: "admin/drift",
  args: (period) => ({ period, voiceReady: voiceReady() }),
  extra: () => String(voiceReady()),
};

/** Channel health, without names (the route adds them). */
const channelsView: MemoView<"admin/channels"> = { job: "admin/channels", args: (period) => ({ period }) };

/** Clubs and events. */
const clubsEventsView: MemoView<"admin/clubs-events"> = { job: "admin/clubs-events", args: (period) => ({ period }) };

/**
 * The relations view for one kind. The kind is part of the key; voice also
 * depends on voice readiness.
 *
 * @param kind - `replies`, `mentions` or `voice`.
 */
function relationsView(kind: RelationKind): MemoView<"admin/relations"> {
  return {
    job: "admin/relations",
    args: (period) => ({ period, kind, voiceReady: kind === "voice" ? voiceReady() : undefined }),
    extra: () => (kind === "voice" ? `voice:${voiceReady()}` : kind),
  };
}

/**
 * Admin-tier activity routes: every view, with names (user ids).
 *
 * All are `GET`, `access: "admin"`, and take `?period=7d|week|30d|term|year|all`
 * (default `30d`). `relations` also takes `?kind=replies|mentions|voice`
 * (default `replies`), `channels` adds `name` and `parentName` from the guild's
 * channel cache ({@link withChannelNames}), and `inspect/:userId` answers 400
 * for an id that is not all digits. Shapes are in `../types/admin.ts`; see
 * docs/activity/queries-admin.md.
 *
 * Every query runs in the read worker (docs/activity/workers.md). The heavy
 * views (drift, channels, clubs-events, relations, and inspect per member) go
 * through the memo, so they can be up to ten minutes old, and older while a
 * refresh runs; the cheap ones (moderation, offenders, newcomers, economy, bot)
 * are read live on every call.
 */
export const adminRoutes: ApiRoute[] = [
  adminView("moderation", ({ period }) => uncachedRead("admin/moderation", { period })),
  adminView("offenders", ({ period }) => uncachedRead("admin/offenders", { period })),
  adminView("newcomers", ({ period }) => uncachedRead("admin/newcomers", { period })),
  adminView("drift", ({ period, raw, ctx }) => readView(driftView, raw, period, ctx)),
  adminView("channels", async ({ period, raw, ctx }) =>
    withChannelNames(await readView(channelsView, raw, period, ctx), cachedChannelNames(ctx)),
  ),
  adminView("economy", ({ period }) => uncachedRead("admin/economy", { period })),
  adminView("clubs-events", ({ period, raw, ctx }) => readView(clubsEventsView, raw, period, ctx)),
  adminView("bot", ({ period }) => uncachedRead("admin/bot", { period })),
  adminView("relations", ({ period, raw, url, ctx }) => {
    const kind = url.searchParams.get("kind") ?? "replies";
    if (!(RELATION_KINDS as readonly string[]).includes(kind)) return badRequest(`unknown kind: ${kind}`);
    return readView(relationsView(kind as RelationKind), raw, period, ctx);
  }),
  adminView("inspect/:userId", ({ period, raw, ctx }) => {
    const userId = ctx.params.userId ?? "";
    if (!USER_ID.test(userId)) return badRequest("userId must be a numeric id");
    // Keyed by the member it is about; not warmed, so the first look at a member is computed on demand.
    return cachedRead({ route: "admin/inspect", period: raw, userId }, "admin/inspect", () => ({ userId, period }));
  }),
];

/** The admin views the warm schedule keeps fresh (`../worker/warm.ts`): drift, channels, clubs-events and every relations kind. */
export const adminWarmables: Warmable[] = [
  warmable(driftView),
  warmable(channelsView),
  warmable(clubsEventsView),
  ...RELATION_KINDS.map((kind) => warmable(relationsView(kind), kind)),
];
