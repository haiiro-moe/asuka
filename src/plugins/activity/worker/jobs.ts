/**
 * The read jobs: the pure SQL part of every user, admin and president activity
 * route, by name.
 *
 * A job takes plain, cloneable arguments (a period, a flag, a list of ids) and
 * returns plain rows. It never touches the Discord client: whatever needs the
 * guild cache (channel names, the guild's custom emoji) is read or added by the
 * route on the main thread. That is what lets the same job run in the read
 * worker (`read-worker.ts`) or inline (`pool.ts` falls back to it), with the same
 * result either way.
 *
 * Adding a job: add an entry to {@link READ_JOBS} that calls one query function;
 * the types of its arguments and result follow from the entry. See
 * docs/activity/workers.md.
 *
 * @packageDocumentation
 */
import { exclusionSignature } from "../exclusion.ts";
import {
  botUsage,
  channelHealth,
  clubsAndEvents,
  drift,
  economy,
  memberInspect,
  moderationSeries,
  newcomers,
  relations,
  repeatOffenders,
} from "../queries/admin.ts";
import { clubEventHealth, connection, engagement, groupSizes, weeklySeries } from "../queries/president.ts";
import type { PresidentScope } from "../queries/president.ts";
import {
  awards,
  channelFavourites,
  emojiGraveyard,
  emojiLeaderboard,
  emojiTrend,
  mostReacted,
  rhythm,
  sharing,
  voiceFavourites,
} from "../queries/user.ts";
import type { Period } from "../time.ts";
import type { RelationKind } from "../types/admin.ts";

/** Arguments of a job that only needs the period. */
export interface PeriodArgs {
  /** The period to report on, already resolved from `?period=` on the main thread. */
  period: Period;
}

/** Arguments of a job whose result depends on voice readiness. */
export interface VoiceArgs extends PeriodArgs {
  /** `voiceReady()`, read on the main thread, so the result matches the memo key it is filed under. */
  voiceReady: boolean;
}

/**
 * Every read job, by name. The name is the route's tier and last path segment
 * (`user/awards` answers `GET /api/activity/user/awards`); it is also the memo
 * route name.
 */
export const READ_JOBS = {
  "user/rhythm": (a: VoiceArgs) => rhythm(a.period, a.voiceReady),
  "user/emoji": (a: PeriodArgs) => emojiLeaderboard(a.period),
  "user/emoji-trend": (a: PeriodArgs) => emojiTrend(a.period),
  "user/emoji-graveyard": (a: { emojiIds: string[] }) => emojiGraveyard(a.emojiIds),
  "user/reacted": (a: PeriodArgs) => mostReacted(a.period),
  "user/channels": (a: PeriodArgs) => channelFavourites(a.period),
  "user/voice": (a: VoiceArgs) => voiceFavourites(a.period, a.voiceReady),
  "user/sharing": (a: PeriodArgs) => sharing(a.period),
  "user/awards": (a: VoiceArgs) => awards(a.period, a.voiceReady),

  "admin/moderation": (a: PeriodArgs) => moderationSeries(a.period),
  "admin/offenders": (a: PeriodArgs) => repeatOffenders(a.period),
  "admin/newcomers": (a: PeriodArgs) => newcomers(a.period),
  "admin/drift": (a: VoiceArgs) => drift(a.period, a.voiceReady),
  "admin/channels": (a: PeriodArgs) => channelHealth(a.period),
  "admin/economy": (a: PeriodArgs) => economy(a.period),
  "admin/clubs-events": (a: PeriodArgs) => clubsAndEvents(a.period),
  "admin/bot": (a: PeriodArgs) => botUsage(a.period),
  "admin/relations": (a: PeriodArgs & { kind: RelationKind; voiceReady?: boolean }) =>
    relations(a.period, a.kind, a.voiceReady),
  "admin/inspect": (a: PeriodArgs & { userId: string }) => memberInspect(a.userId, a.period),

  "president/connection": (a: { scope: PresidentScope }) => connection(a.scope),
  "president/weekly": (a: { scope: PresidentScope }) => weeklySeries(a.scope),
  "president/groups": (a: { scope: PresidentScope }) => groupSizes(a.scope),
  "president/engagement": (a: { scope: PresidentScope }) => engagement(a.scope),
  "president/clubs": (a: { scope: PresidentScope }) => clubEventHealth(a.scope),
};

/** The job table's type. */
export type ReadJobs = typeof READ_JOBS;

/** The name of a read job. */
export type ReadJobName = keyof ReadJobs;

/** The arguments job `N` takes. */
export type ReadJobArgs<N extends ReadJobName> = Parameters<ReadJobs[N]>[0];

/** What job `N` returns. */
export type ReadJobResult<N extends ReadJobName> = ReturnType<ReadJobs[N]>;

/** A job's result and the channel exclusion list it was computed under. */
export interface ReadOutcome<T> {
  /** The job's result. */
  value: T;
  /**
   * `exclusionSignature()` as the job saw it. The memo files the result under
   * this list, so a result is never served under a list it was not built with.
   */
  exclusions: string;
}

/**
 * Whether `name` is a known job. The worker checks every message with it.
 *
 * @param name - A job name from a message.
 */
export function isReadJobName(name: string): name is ReadJobName {
  return Object.hasOwn(READ_JOBS, name);
}

/**
 * Run one job on this thread's connection.
 *
 * The exclusion list is read first, in the same thread and (in the worker) in
 * the same read transaction as the job's own queries, so the signature returned
 * is the list the job filtered by.
 *
 * @param name - The job.
 * @param args - Its arguments.
 * @returns The result and the exclusion signature it was computed under.
 * @throws Whatever the query throws.
 */
export function runReadJob<N extends ReadJobName>(name: N, args: ReadJobArgs<N>): ReadOutcome<ReadJobResult<N>> {
  const exclusions = exclusionSignature();
  const job = READ_JOBS[name] as (a: ReadJobArgs<N>) => ReadJobResult<N>;
  return { value: job(args), exclusions };
}
