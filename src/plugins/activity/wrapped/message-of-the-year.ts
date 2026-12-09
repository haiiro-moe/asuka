/**
 * The year's most reacted message, shown in full on the server Wrapped.
 *
 * The activity log never stores message text, so processing the year fetches the message itself
 * from Discord and keeps a copy in the server snapshot, with every file it carries copied into our
 * media cache. Candidates come from the titles lane's ranking (`queries/wrapped/reacted.ts`: distinct
 * reactors, the author's own reaction not counted) and are tried in order, at most
 * {@link MAX_CANDIDATES}; the first that passes every safeguard wins:
 *
 * 1. its channel is not excluded from activity (nor its parent);
 * 2. `@everyone` can view the channel and read its history: no `@everyone` overwrite on the channel
 *    or any parent denies either, and the result allows both;
 * 3. the message can still be fetched (not deleted, not out of reach) and is a member's or an app's
 *    own message, not a system message (joins, boosts, pins);
 * 4. its author is still a member of the server (bots count; a webhook message has no member);
 * 5. every file of the message itself can be cached (see `stored-message.ts`);
 * 6. it has something to show.
 *
 * The copy outlives the original: deleting the message on Discord does not remove it from the
 * snapshot or the cache. See docs/activity/wrapped-message.md.
 *
 * @packageDocumentation
 */
import { PermissionFlagsBits, Routes } from "discord.js";
import type { ChannelType, Client, GuildMember } from "discord.js";
import { cacheMedia, MESSAGE_MEDIA_BUDGET } from "../../../core/media-cache.ts";
import { isExcluded, isPrivateThread } from "../exclusion.ts";
import { rankReactedMessages } from "../queries/wrapped/reacted.ts";
import type { ReactedCandidate } from "../queries/wrapped/reacted.ts";
import type { MostReactedMessage } from "../types/wrapped.ts";
import { hasSomethingToShow, mentionIdsOf, SHOWN_MESSAGE_TYPES, toStoredMessage } from "./stored-message.ts";
import type { MediaFetcher, MentionIds, MentionNames, RawMessage } from "./stored-message.ts";

/** Candidates tried at most before giving up. */
export const MAX_CANDIDATES = 15;

/** Unresolved mentioned members fetched one by one at most, per message. */
const MAX_NAME_FETCHES = 50;

/** Where to fetch from: the bot's client and the locked guild (a `BotContext` fits). */
export interface MessageSource {
  /** The logged-in client. */
  client: Client;
  /** The locked guild's id. */
  guildId: string;
}

/** A candidate's channel, as far as the safeguards need it. */
export interface CandidateChannel {
  /** The channel (or thread) id. */
  id: string;
  /** Its plain name (a thread's own name). */
  name: string | null;
  /** The parent channel of a thread, or the category of a channel; null when none. */
  parentId: string | null;
  /** Whether `@everyone` can view it and read its history. */
  everyoneCanRead: boolean;
}

/** What the walk needs from Discord; {@link discordLookup} implements it on a logged-in client. */
export interface MessageLookup {
  /** The channel in the locked guild, or null when it cannot be fetched or is not text. */
  channel(channelId: string): Promise<CandidateChannel | null>;
  /** The message as the REST API returns it, or null when it is gone or out of reach. */
  message(channelId: string, messageId: string): Promise<RawMessage | null>;
  /** The member's display name and avatar URL, or null when they are not a member (any more). */
  member(userId: string): Promise<{ name: string; avatarUrl: string | null } | null>;
  /** Names for the ids a message mentions. */
  names(ids: MentionIds): Promise<MentionNames>;
}

/** Options of {@link pickMostReactedMessage}, all replaceable in tests. */
export interface PickOptions {
  /** The downloader (default: the media cache). */
  media?: MediaFetcher;
  /** Whether a channel is excluded (default `isExcluded` from `../exclusion.ts`). */
  isExcluded?: (channelId: string, parentId?: string | null) => boolean;
}

/** One candidate tried, and why it was passed over (null for the winner). */
export interface Tried {
  messageId: string;
  reason: string | null;
}

/** Bits `@everyone` needs on a channel for a message there to be public. */
const READ = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.ReadMessageHistory;

/**
 * Whether `@everyone` can view a channel and read its history: the guild-wide `@everyone`
 * permissions, then each level's `@everyone` overwrite from the outermost parent in. Stricter than
 * Discord on purpose: an overwrite that denies either bit at any level refuses the channel, even if
 * a level below allows it again.
 *
 * @param base - The `@everyone` role's permissions.
 * @param overwrites - The `@everyone` overwrite of each level (outermost first); null where a level has none.
 */
export function everyoneCanRead(base: bigint, overwrites: ({ allow: bigint; deny: bigint } | null)[]): boolean {
  let perms = base;
  for (const ow of overwrites) {
    if (!ow) continue;
    if ((ow.deny & READ) !== 0n) return false;
    perms = (perms & ~ow.deny) | ow.allow;
  }
  if ((perms & PermissionFlagsBits.Administrator) !== 0n) return true;
  return (perms & READ) === READ;
}

/** A Discord user's avatar on the CDN (PNG, 128px), or their default avatar. */
export function userAvatarUrl(author: RawMessage["author"]): string | null {
  if (!author || !/^\d{1,25}$/.test(author.id)) return null;
  if (author.avatar && /^(a_)?[0-9a-f]{32}$/.test(author.avatar)) {
    return `https://cdn.discordapp.com/avatars/${author.id}/${author.avatar}.png?size=128`;
  }
  const index = author.discriminator && author.discriminator !== "0" ? Number(author.discriminator) % 5 : Number((BigInt(author.id) >> 22n) % 6n);
  return `https://cdn.discordapp.com/embed/avatars/${index}.png`;
}

/**
 * Walk the candidates in order and return the first that passes every safeguard, converted and
 * with its media cached.
 *
 * @param candidates - Most reacted first; only the first {@link MAX_CANDIDATES} are tried.
 * @param lookup - Discord access.
 * @param options - The downloader and the exclusion check.
 * @returns The winner (or null) and every candidate tried, with why it was passed over.
 */
export async function pickMostReactedMessage(
  candidates: ReactedCandidate[],
  lookup: MessageLookup,
  options: PickOptions = {},
): Promise<{ found: MostReactedMessage | null; tried: Tried[] }> {
  const excluded = options.isExcluded ?? isExcluded;
  const tried: Tried[] = [];
  for (const c of candidates.slice(0, MAX_CANDIDATES)) {
    const outcome = await tryCandidate(c, lookup, excluded, options.media).catch((err: unknown) => `error: ${String((err as Error)?.message ?? err)}`);
    if (typeof outcome === "string") {
      tried.push({ messageId: c.messageId, reason: outcome });
      continue;
    }
    tried.push({ messageId: c.messageId, reason: null });
    return { found: outcome, tried };
  }
  return { found: null, tried };
}

/** Check one candidate; a string is the reason it was passed over. */
async function tryCandidate(
  c: ReactedCandidate,
  lookup: MessageLookup,
  excluded: (channelId: string, parentId?: string | null) => boolean,
  media: MediaFetcher | undefined,
): Promise<MostReactedMessage | string> {
  if (excluded(c.channelId)) return "excluded channel";
  const channel = await lookup.channel(c.channelId);
  if (!channel) return "channel unavailable";
  if (excluded(channel.id, channel.parentId)) return "excluded channel";
  if (!channel.everyoneCanRead) return "not a public channel";

  const raw = await lookup.message(c.channelId, c.messageId);
  if (!raw || raw.id !== c.messageId) return "message unavailable";
  if (!SHOWN_MESSAGE_TYPES.has(raw.type ?? 0)) return `system message (type ${raw.type ?? 0})`;

  let authorName: string | null;
  let avatarUrl: string | null;
  if (raw.webhook_id) {
    authorName = raw.author?.global_name ?? raw.author?.username ?? null;
    avatarUrl = userAvatarUrl(raw.author);
  } else {
    const member = raw.author ? await lookup.member(raw.author.id) : null;
    if (!member) return "author is not a member";
    authorName = member.name;
    avatarUrl = member.avatarUrl;
  }

  const budget = { remaining: MESSAGE_MEDIA_BUDGET };
  const names = await lookup.names(mentionIdsOf(raw));
  const converted = await toStoredMessage(raw, { names, media, budget });
  if (!converted.ok) return `media: ${converted.reason}`;
  if (!hasSomethingToShow(converted.message)) return "nothing to show";

  let authorAvatar: string | null = null;
  if (avatarUrl) {
    const got = await (media ?? cacheMedia)(avatarUrl, { maxBytes: budget.remaining });
    if (got.ok) authorAvatar = got.url;
  }

  const sent = Date.parse(raw.timestamp ?? "");
  return {
    message: converted.message,
    authorName,
    authorAvatar,
    channelName: channel.name,
    reactions: c.reactions,
    at: Number.isNaN(sent) ? 0 : Math.floor(sent / 1000),
  };
}

/* ---------------------------------------------------------------------------------------------- */
/* Discord                                                                                        */
/* ---------------------------------------------------------------------------------------------- */

/** The structural bits of a discord.js channel this module reads. */
interface ChannelLike {
  id: string;
  name?: string | null;
  type?: number;
  guildId?: string | null;
  parentId?: string | null;
  parent?: ChannelLike | null;
  isTextBased?: () => boolean;
  isThread?: () => boolean;
  permissionOverwrites?: { cache: { get(id: string): { allow: { bitfield: bigint }; deny: { bitfield: bigint } } | undefined } };
}

/**
 * Whether `@everyone` can read a discord.js channel: its own overwrites and each parent's (a
 * thread's channel, a channel's category), up to three levels. A private thread never is.
 *
 * @param channel - The channel or thread.
 * @param guildId - The guild id, which is also the `@everyone` role's id.
 * @param everyone - The `@everyone` role's permission bits.
 */
export function channelIsPublic(channel: ChannelLike, guildId: string, everyone: bigint): boolean {
  if (isPrivateThread(channel as { type?: ChannelType })) return false;
  const chain: ChannelLike[] = [];
  for (let level: ChannelLike | null | undefined = channel, i = 0; level && i < 3; level = level.parent, i++) chain.unshift(level);
  const overwrites = chain.map((level) => {
    const ow = level.permissionOverwrites?.cache.get(guildId);
    return ow ? { allow: ow.allow.bitfield, deny: ow.deny.bitfield } : null;
  });
  return everyoneCanRead(everyone, overwrites);
}

/**
 * A {@link MessageLookup} on the bot's client: channels and members from the guild cache (fetched
 * when missing), the message from the REST API as raw JSON, names from the caches.
 *
 * @param source - The client and the locked guild.
 * @param excluded - The exclusion check, for channel links to excluded channels.
 * @returns The lookup, or null when the guild is not in the client's cache.
 */
export function discordLookup(
  source: MessageSource,
  excluded: (channelId: string, parentId?: string | null) => boolean = isExcluded,
): MessageLookup | null {
  const { client, guildId } = source;
  const guild = client.guilds?.cache?.get(guildId);
  if (!guild) return null;
  const everyone = (): bigint => guild.roles.everyone?.permissions.bitfield ?? 0n;
  const publicChannels = new Map<string, boolean>();

  const fetchChannel = async (id: string): Promise<ChannelLike | null> => {
    const ch = (guild.channels.cache.get(id) ?? (await client.channels.fetch(id).catch(() => null))) as unknown as ChannelLike | null;
    if (!ch || ch.guildId !== guildId) return null;
    return ch;
  };
  const isPublic = (ch: ChannelLike): boolean => {
    let known = publicChannels.get(ch.id);
    if (known === undefined) {
      known = channelIsPublic(ch, guildId, everyone());
      publicChannels.set(ch.id, known);
    }
    return known;
  };
  const memberOf = async (id: string): Promise<GuildMember | null> =>
    guild.members.cache.get(id) ?? (await guild.members.fetch(id).catch(() => null));

  return {
    async channel(id) {
      const ch = await fetchChannel(id);
      if (!ch || !ch.isTextBased?.()) return null;
      return { id: ch.id, name: ch.name ?? null, parentId: ch.parentId ?? null, everyoneCanRead: isPublic(ch) };
    },
    async message(channelId, messageId) {
      try {
        return (await client.rest.get(Routes.channelMessage(channelId, messageId))) as RawMessage;
      } catch {
        return null;
      }
    },
    async member(userId) {
      const m = await memberOf(userId);
      if (!m) return null;
      return { name: m.displayName, avatarUrl: m.displayAvatarURL({ extension: "png", size: 128, forceStatic: true }) };
    },
    async names(ids) {
      const users = new Map<string, string | null>();
      let fetches = 0;
      for (const id of ids.users) {
        let m: GuildMember | null | undefined = guild.members.cache.get(id);
        if (!m && fetches < MAX_NAME_FETCHES) {
          fetches++;
          m = await guild.members.fetch(id).catch(() => null);
        }
        let name = m?.displayName ?? client.users.cache.get(id)?.displayName ?? null;
        if (!name && fetches < MAX_NAME_FETCHES) {
          fetches++;
          name = (await client.users.fetch(id).catch(() => null))?.displayName ?? null;
        }
        users.set(id, name);
      }
      const channels = new Map<string, string | null>();
      for (const id of ids.channels) {
        const ch = await fetchChannel(id);
        // A channel that is not public, or is excluded, stays `#unknown`: its name is not ours to show.
        const shown = ch && ch.name && isPublic(ch) && !excluded(ch.id, ch.parentId ?? null) ? ch.name : null;
        channels.set(id, shown);
      }
      return {
        user: (id) => users.get(id) ?? null,
        role: (id) => guild.roles.cache.get(id)?.name ?? null,
        channel: (id) => channels.get(id) ?? null,
      };
    },
  };
}

/**
 * The first of the year's most reacted messages that can be shown, fetched from Discord with its
 * media cached.
 *
 * @param year - The UTC calendar year.
 * @param source - The bot's client and the locked guild (a `BotContext` will do). Without it, or
 *   when the guild is not cached, there is nothing to fetch with and the result is null.
 * @param options - Replacements for tests: the ranking, the lookup, the downloader, the exclusion check.
 * @returns The message for the server snapshot, or null when none of the candidates can be shown.
 */
export async function fetchMostReactedMessage(
  year: number,
  source?: MessageSource | null,
  options: PickOptions & { rank?: (year: number, limit: number) => ReactedCandidate[]; lookup?: MessageLookup } = {},
): Promise<MostReactedMessage | null> {
  if (!source?.client && !options.lookup) return null;
  const lookup = options.lookup ?? discordLookup(source!, options.isExcluded);
  if (!lookup) return null;
  const candidates = (options.rank ?? rankReactedMessages)(year, MAX_CANDIDATES);
  const { found, tried } = await pickMostReactedMessage(candidates, lookup, options);
  const passed = tried.filter((t) => t.reason !== null);
  if (passed.length > 0) {
    const byId = new Map(candidates.map((c) => [c.messageId, c]));
    const line = passed.map((t) => {
      const c = byId.get(t.messageId);
      return `${t.messageId} in ${c?.channelId ?? "?"} with ${c?.reactions ?? "?"} reactors (${t.reason})`;
    });
    console.info(`[wrapped] most reacted message ${year}: passed over ${line.join("; ")}`);
  }
  return found;
}
