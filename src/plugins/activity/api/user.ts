import type { ApiContext, ApiRoute, BotContext } from "../../../core/plugin.ts";
import { parsePeriodParam } from "../time.ts";
import { voiceReadiness, voiceReady } from "../voice-ready.ts";
import type { ChannelRow, GraveyardEmoji, NamedChannelRow, NamedReactedRow, ReactedRow } from "../types/user.ts";
import type { Period } from "../time.ts";
import { readView, timeoutResponse, warmable } from "../worker/cached.ts";
import type { MemoView, Warmable } from "../worker/cached.ts";
import type { ReadJobName, ReadJobResult } from "../worker/jobs.ts";

/** A user view: a memoised read plus the names the route adds on the main thread. */
interface UserView<N extends ReadJobName> extends MemoView<N> {
  /** The last path segment, e.g. `awards`. */
  name: string;
  /** Adds names from the guild cache to the result, on every call. */
  decorate?: (result: ReadJobResult<N>, ctx: ApiContext) => unknown;
}

/**
 * Build a `GET /api/activity/user/<name>` route that reads `?period=` and
 * answers with the view's result as JSON. An unknown period is a 400 with
 * `{ error }`; a read that ran out of time in the worker is a 504.
 *
 * The result comes through the memo (`memo.ts`, per route, period, exclusion
 * list and `extra`, stale-while-revalidate) and the read pool
 * (`../worker/pool.ts`, the worker or inline); `decorate` (names from the guild
 * cache) runs on the main thread on every call. None of these views depends on
 * who asks, so none is keyed by user id.
 *
 * @param view - The view.
 */
function route<N extends ReadJobName>(view: UserView<N>): ApiRoute {
  return {
    method: "GET",
    path: `/api/activity/user/${view.name}`,
    access: "user",
    async handle(req, ctx) {
      const raw = new URL(req.url).searchParams.get("period");
      let period: Period;
      try {
        period = parsePeriodParam(raw);
      } catch (err) {
        if (err instanceof RangeError) return Response.json({ error: err.message }, { status: 400 });
        throw err;
      }
      let result: ReadJobResult<N>;
      try {
        result = await readView(view, raw ?? "", period, ctx);
      } catch (err) {
        const timedOut = timeoutResponse(err);
        if (timedOut) return timedOut;
        throw err;
      }
      return Response.json(view.decorate ? view.decorate(result, ctx) : result);
    },
  };
}

/** Memo key part for the views that read voice: whether voice is ready. */
const voiceKey = () => String(voiceReady());

/** The guild's custom emoji, from the cache. */
function guildEmojis(ctx: BotContext): Map<string, { name: string | null }> {
  const cache = ctx.client.guilds.cache.get(ctx.guildId)?.emojis.cache;
  return new Map([...(cache?.values() ?? [])].map((e) => [e.id, { name: e.name ?? null }]));
}

/**
 * Add the channel and thread-parent names to most-reacted rows.
 *
 * @param rows - Rows from `mostReacted`.
 * @param nameOf - Looks a channel id up; null when it is unknown or gone.
 */
export function nameReacted(rows: ReactedRow[], nameOf: (id: string) => string | null): NamedReactedRow[] {
  return rows.map((r) => ({
    ...r,
    channelName: nameOf(r.channelId),
    parentChannelName: r.parentChannelId ? nameOf(r.parentChannelId) : null,
  }));
}

/**
 * Add display names to channel rows.
 *
 * @param rows - Rows from `channelFavourites` or `voiceFavourites`.
 * @param nameOf - Looks a channel id up; null when it is unknown or gone.
 */
export function nameChannels(rows: ChannelRow[], nameOf: (id: string) => string | null): NamedChannelRow[] {
  return rows.map((r) => ({
    ...r,
    name: nameOf(r.channelId),
    parentName: r.parentChannelId ? nameOf(r.parentChannelId) : null,
  }));
}

/** A name lookup over the guild's channel cache. */
function channelNamer(ctx: ApiContext): (id: string) => string | null {
  const channels = ctx.client.guilds.cache.get(ctx.guildId)?.channels.cache;
  return (id) => channels?.get(id)?.name ?? null;
}

/**
 * One view as its route and its warm-schedule entry. Building both here keeps
 * the job's types while views of different jobs share one list.
 *
 * @param view - The view.
 */
function entry<N extends ReadJobName>(view: UserView<N>): { route: ApiRoute; warm: Warmable } {
  return { route: route(view), warm: warmable(view) };
}

/** Every memoised user view. Each is heavy on a long period, so the warm schedule refreshes them all. */
const entries = [
  entry({ name: "rhythm", job: "user/rhythm", args: (period) => ({ period, voiceReady: voiceReady() }), extra: voiceKey }),
  entry({ name: "emoji", job: "user/emoji", args: (period) => ({ period }) }),
  entry({ name: "emoji-trend", job: "user/emoji-trend", args: (period) => ({ period }) }),
  entry({
    name: "emoji-graveyard",
    job: "user/emoji-graveyard",
    args: (_period, ctx) => ({ emojiIds: [...guildEmojis(ctx).keys()] }),
    // The result depends on the guild's emoji, not on the period.
    periodFree: true,
    extra: (ctx) => String(Bun.hash([...guildEmojis(ctx).keys()].sort().join(","))),
    decorate: (rows, ctx): GraveyardEmoji[] => {
      const emojis = guildEmojis(ctx);
      return rows.map((r) => ({ id: r.id, name: emojis.get(r.id)?.name ?? null }));
    },
  }),
  entry({
    name: "reacted",
    job: "user/reacted",
    args: (period) => ({ period }),
    decorate: (rows, ctx) => nameReacted(rows, channelNamer(ctx)),
  }),
  entry({
    name: "channels",
    job: "user/channels",
    args: (period) => ({ period }),
    decorate: (rows, ctx) => nameChannels(rows, channelNamer(ctx)),
  }),
  entry({
    name: "voice",
    job: "user/voice",
    args: (period) => ({ period, voiceReady: voiceReady() }),
    extra: voiceKey,
    decorate: (rows, ctx) => nameChannels(rows, channelNamer(ctx)),
  }),
  entry({ name: "sharing", job: "user/sharing", args: (period) => ({ period }) }),
  entry({ name: "awards", job: "user/awards", args: (period) => ({ period, voiceReady: voiceReady() }), extra: voiceKey }),
];

/**
 * Everyone-tier activity routes (`access: "user"`), all `GET` with `?period=`
 * (`7d|week|30d|term|year|all`): rhythm, emoji, emoji-trend, emoji-graveyard,
 * reacted, channels, voice, sharing and awards, plus `voice-status` (no period).
 * Voice views are withheld until the voice log holds two whole months (see
 * `../voice-ready.ts`). Members are named only in `awards`. The views run in
 * the read worker and are memoised (ten minutes fresh, then served stale while
 * they refresh; `memo.ts`); channel and emoji names are added on every call.
 * See docs/activity/queries-user.md and docs/activity/workers.md.
 */
export const userRoutes: ApiRoute[] = [
  ...entries.map((e) => e.route),
  {
    method: "GET",
    path: "/api/activity/user/voice-status",
    access: "user",
    handle() {
      const { ready, readyAt } = voiceReadiness();
      return Response.json({ ready, readyAt });
    },
  },
];

/** The user views the warm schedule keeps fresh (`../worker/warm.ts`). */
export const userWarmables: Warmable[] = entries.map((e) => e.warm);
