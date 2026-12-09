// The walk over the most reacted candidates (safeguards and fall-through order) and the Discord
// adapter, on stubbed lookups and a fake client. Nothing reaches Discord or the network.
import { describe, expect, test } from "bun:test";
import { PermissionFlagsBits } from "discord.js";
import type { Client } from "discord.js";
import type { MediaResult } from "../../../core/media-cache.ts";
import type { ReactedCandidate } from "../queries/wrapped/reacted.ts";
import {
  MAX_CANDIDATES,
  channelIsPublic,
  discordLookup,
  everyoneCanRead,
  fetchMostReactedMessage,
  pickMostReactedMessage,
  userAvatarUrl,
  type CandidateChannel,
  type MessageLookup,
} from "./message-of-the-year.ts";
import type { MediaFetcher, RawMessage } from "./stored-message.ts";

const VIEW = PermissionFlagsBits.ViewChannel;
const HISTORY = PermissionFlagsBits.ReadMessageHistory;
const SEND = PermissionFlagsBits.SendMessages;
const G = "100000000000000000";

/** A downloader that caches everything except URLs containing `broken`. */
const media: MediaFetcher = async (url) => {
  if (url.includes("broken")) return { ok: false, reason: "failed", contentType: null, detail: "stub" } satisfies MediaResult;
  const id = new Bun.CryptoHasher("sha256").update(url).digest("hex");
  return { ok: true, id, url: `/api/wrapped-media/${id}`, contentType: "image/png", kind: "image", size: 10 };
};

const pub = (id: string, name = id, parentId: string | null = null): CandidateChannel => ({ id, name, parentId, everyoneCanRead: true });
const msg = (id: string, extra: Partial<RawMessage> = {}): RawMessage => ({
  id,
  type: 0,
  content: `message ${id}`,
  timestamp: "2026-05-01T10:00:00.000Z",
  author: { id: "u-member", username: "member" },
  ...extra,
});
const cand = (messageId: string, channelId: string, reactions = 10): ReactedCandidate => ({ messageId, channelId, authorId: "u-member", reactions });

/** A stubbed lookup over fixed tables, recording what it was asked. */
function fakeLookup(tables: {
  channels: Record<string, CandidateChannel>;
  messages: Record<string, RawMessage>;
  members: Record<string, { name: string; avatarUrl: string | null }>;
}) {
  const calls: string[] = [];
  const lookup: MessageLookup = {
    async channel(id) {
      calls.push(`channel ${id}`);
      return tables.channels[id] ?? null;
    },
    async message(_channelId, messageId) {
      calls.push(`message ${messageId}`);
      if (messageId === "m-throws") throw new Error("boom");
      return tables.messages[messageId] ?? null;
    },
    async member(userId) {
      calls.push(`member ${userId}`);
      return tables.members[userId] ?? null;
    },
    async names() {
      return { user: () => null, role: () => null, channel: () => null };
    },
  };
  return { calls, lookup };
}

const excluded = (channelId: string, parentId?: string | null) => channelId === "c-excluded" || parentId === "c-excluded";

describe("pickMostReactedMessage", () => {
  test("falls through every safeguard in order and returns the first that passes", async () => {
    const { lookup, calls } = fakeLookup({
      channels: {
        "c-public": pub("c-public", "general"),
        "c-thread": pub("c-thread", "a thread", "c-excluded"),
        "c-private": { ...pub("c-private"), everyoneCanRead: false },
      },
      messages: {
        "m-system": msg("m-system", { type: 7 }),
        "m-left": msg("m-left", { author: { id: "u-left", username: "gone" } }),
        "m-media": msg("m-media", { attachments: [{ id: "1", filename: "x.png", url: "https://cdn.discordapp.com/broken/x.png", content_type: "image/png", size: 10 }] }),
        "m-empty": msg("m-empty", { content: "" }),
        "m-win": msg("m-win", { author: { id: "u-bot", username: "asuka", bot: true }, content: "the one" }),
        "m-later": msg("m-later"),
      },
      members: {
        "u-member": { name: "member", avatarUrl: "https://cdn.discordapp.com/avatars/1/a.png" },
        "u-bot": { name: "asuka", avatarUrl: "https://cdn.discordapp.com/avatars/2/b.png" },
      },
    });
    const candidates = [
      cand("m-excluded", "c-excluded", 50),
      cand("m-in-thread", "c-thread", 49),
      cand("m-unknown-channel", "c-gone", 48),
      cand("m-private", "c-private", 47),
      cand("m-deleted", "c-public", 46),
      cand("m-throws", "c-public", 45),
      cand("m-system", "c-public", 44),
      cand("m-left", "c-public", 43),
      cand("m-media", "c-public", 42),
      cand("m-empty", "c-public", 41),
      cand("m-win", "c-public", 40),
      cand("m-later", "c-public", 39),
    ];
    const { found, tried } = await pickMostReactedMessage(candidates, lookup, { media, isExcluded: excluded });
    expect(tried).toEqual([
      { messageId: "m-excluded", reason: "excluded channel" },
      { messageId: "m-in-thread", reason: "excluded channel" },
      { messageId: "m-unknown-channel", reason: "channel unavailable" },
      { messageId: "m-private", reason: "not a public channel" },
      { messageId: "m-deleted", reason: "message unavailable" },
      { messageId: "m-throws", reason: "error: boom" },
      { messageId: "m-system", reason: expect.stringMatching(/^system message \(type \d+\)$/) },
      { messageId: "m-left", reason: "author is not a member" },
      { messageId: "m-media", reason: expect.stringContaining("media: x.png could not be cached") },
      { messageId: "m-empty", reason: "nothing to show" },
      { messageId: "m-win", reason: null },
    ]);
    expect(found).toMatchObject({
      authorName: "asuka",
      channelName: "general",
      reactions: 40,
      at: Date.parse("2026-05-01T10:00:00.000Z") / 1000,
      message: { id: "m-win", content: "the one" },
    });
    expect(found!.authorAvatar).toMatch(/^\/api\/wrapped-media\/[0-9a-f]{64}$/);
    // An excluded channel is refused before Discord is asked anything; the later candidate never is.
    expect(calls).not.toContain("channel c-excluded");
    expect(calls).not.toContain("message m-later");
    // The private channel's message is never fetched.
    expect(calls).not.toContain("message m-private");
  });

  test("a webhook message needs no member; its name and avatar come from the message", async () => {
    const { lookup, calls } = fakeLookup({
      channels: { c: pub("c") },
      messages: { m: msg("m", { webhook_id: "123456789012345678", author: { id: "123456789012345678", username: "news feed", avatar: null } }) },
      members: {},
    });
    const { found } = await pickMostReactedMessage([cand("m", "c")], lookup, { media, isExcluded: excluded });
    expect(found?.authorName).toBe("news feed");
    expect(found?.authorAvatar).toMatch(/^\/api\/wrapped-media\//);
    expect(calls.some((c) => c.startsWith("member"))).toBe(false);
  });

  test("an avatar that cannot be cached leaves the message shown without it", async () => {
    const { lookup } = fakeLookup({
      channels: { c: pub("c") },
      messages: { m: msg("m") },
      members: { "u-member": { name: "member", avatarUrl: "https://cdn.discordapp.com/broken/a.png" } },
    });
    const { found } = await pickMostReactedMessage([cand("m", "c")], lookup, { media, isExcluded: excluded });
    expect(found).toMatchObject({ authorName: "member", authorAvatar: null });
  });

  test(`tries at most ${MAX_CANDIDATES} candidates`, async () => {
    const { lookup, calls } = fakeLookup({ channels: { c: pub("c") }, messages: {}, members: {} });
    const many = Array.from({ length: 20 }, (_, i) => cand(`m${i}`, "c"));
    const { found, tried } = await pickMostReactedMessage(many, lookup, { media, isExcluded: excluded });
    expect(found).toBeNull();
    expect(tried.length).toBe(MAX_CANDIDATES);
    expect(calls.filter((c) => c.startsWith("message")).length).toBe(MAX_CANDIDATES);
  });
});

describe("fetchMostReactedMessage", () => {
  test("without a client there is nothing to fetch with", async () => {
    expect(await fetchMostReactedMessage(2026)).toBeNull();
    expect(await fetchMostReactedMessage(2026, null)).toBeNull();
  });

  test("a client without the guild cached gives null", async () => {
    const client = { guilds: { cache: new Map() } } as unknown as Client;
    expect(await fetchMostReactedMessage(2026, { client, guildId: G }, { rank: () => [cand("m", "c")], isExcluded: excluded })).toBeNull();
  });

  test("asks the ranking for the year and at most the candidate limit", async () => {
    const asked: [number, number][] = [];
    const { lookup } = fakeLookup({ channels: { c: pub("c") }, messages: { m: msg("m") }, members: { "u-member": { name: "member", avatarUrl: null } } });
    const found = await fetchMostReactedMessage(2026, null, {
      lookup,
      media,
      isExcluded: excluded,
      rank: (year, limit) => {
        asked.push([year, limit]);
        return [cand("m", "c", 7)];
      },
    });
    expect(asked).toEqual([[2026, MAX_CANDIDATES]]);
    expect(found).toMatchObject({ reactions: 7, authorName: "member", authorAvatar: null });
  });
});

describe("everyoneCanRead", () => {
  test("cases", () => {
    expect(everyoneCanRead(VIEW | HISTORY, [])).toBe(true);
    expect(everyoneCanRead(VIEW, [])).toBe(false);
    expect(everyoneCanRead(SEND, [null, { allow: VIEW | HISTORY, deny: 0n }])).toBe(true);
    expect(everyoneCanRead(VIEW | HISTORY, [null, { allow: 0n, deny: VIEW }])).toBe(false);
    expect(everyoneCanRead(VIEW | HISTORY, [{ allow: 0n, deny: HISTORY }, null])).toBe(false);
    // Stricter than Discord: a parent's deny wins over the channel's allow.
    expect(everyoneCanRead(VIEW | HISTORY, [{ allow: 0n, deny: VIEW }, { allow: VIEW, deny: 0n }])).toBe(false);
    expect(everyoneCanRead(PermissionFlagsBits.Administrator, [])).toBe(true);
    expect(everyoneCanRead(VIEW | HISTORY, [{ allow: 0n, deny: SEND }])).toBe(true);
  });
});

/* ---------------------------------------------------------------------------------------------- */
/* A fake discord.js client                                                                       */

type Ow = { allow: bigint; deny: bigint };
/** The parts of a discord.js channel the module reads. */
interface FakeChannel {
  id: string;
  name: string;
  type: number;
  guildId: string;
  parent: FakeChannel | null;
  parentId: string | null;
  isTextBased: () => boolean;
  isThread: () => boolean;
  permissionOverwrites: { cache: Map<string, { allow: { bitfield: bigint }; deny: { bitfield: bigint } }> } | undefined;
}
/** A channel-like object in the shape discord.js gives. */
function channel(id: string, opts: { name?: string; type?: number; guildId?: string; parent?: FakeChannel | null; everyone?: Ow; text?: boolean } = {}): FakeChannel {
  const ows = new Map<string, { allow: { bitfield: bigint }; deny: { bitfield: bigint } }>();
  if (opts.everyone) ows.set(G, { allow: { bitfield: opts.everyone.allow }, deny: { bitfield: opts.everyone.deny } });
  const type = opts.type ?? 0;
  return {
    id,
    name: opts.name ?? id,
    type,
    guildId: opts.guildId ?? G,
    parent: opts.parent ?? null,
    parentId: opts.parent?.id ?? null,
    isTextBased: () => opts.text ?? true,
    isThread: () => type === 11 || type === 12,
    permissionOverwrites: type === 11 || type === 12 ? undefined : { cache: ows },
  };
}

function fakeClient() {
  const category = channel("cat", { type: 4, text: false });
  const general = channel("c-general", { name: "general", parent: category });
  const staff = channel("c-staff", { name: "staff", everyone: { allow: 0n, deny: VIEW } });
  const hiddenCat = channel("cat-hidden", { type: 4, text: false, everyone: { allow: 0n, deny: VIEW } });
  const reopened = channel("c-reopened", { name: "reopened", parent: hiddenCat, everyone: { allow: VIEW | HISTORY, deny: 0n } });
  const thread = channel("t-public", { name: "a thread", type: 11, parent: general });
  const staffThread = channel("t-staff", { name: "staff thread", type: 11, parent: staff });
  const privateThread = channel("t-private", { name: "secret", type: 12, parent: general });
  const voice = channel("c-voice", { name: "voice", type: 2, text: false });
  const foreign = channel("c-foreign", { name: "elsewhere", guildId: "999" });
  const all = [category, general, staff, hiddenCat, reopened, thread, staffThread, privateThread, voice, foreign];
  const restCalls: string[] = [];
  const guild = {
    id: G,
    roles: { everyone: { permissions: { bitfield: VIEW | HISTORY | SEND } }, cache: new Map([["400000000000000000", { name: "mods" }]]) },
    channels: { cache: new Map(all.filter((c) => c.id !== "t-public").map((c) => [c.id, c])) },
    members: {
      cache: new Map([
        ["u1", { displayName: "cakes", displayAvatarURL: () => "https://cdn.discordapp.com/avatars/u1/x.png" }],
      ]),
      fetch: async (id: string) => {
        if (id === "u2") return { displayName: "fetched", displayAvatarURL: () => "https://cdn.discordapp.com/avatars/u2/y.png" };
        throw new Error("Unknown Member");
      },
    },
  };
  const client = {
    guilds: { cache: new Map([[G, guild]]) },
    channels: {
      fetch: async (id: string) => {
        const c = all.find((x) => x.id === id);
        if (!c) throw new Error("Unknown Channel");
        return c;
      },
    },
    users: {
      cache: new Map([["u3", { displayName: "left but known" }]]),
      fetch: async () => {
        throw new Error("Unknown User");
      },
    },
    rest: {
      get: async (route: string) => {
        restCalls.push(route);
        if (route.endsWith("/m-gone")) throw new Error("Unknown Message");
        return { id: route.split("/").pop(), content: "raw" };
      },
    },
  } as unknown as Client;
  return { client, restCalls, channels: { general, staff, reopened, thread, staffThread, privateThread } };
}

describe("channelIsPublic", () => {
  const { channels } = fakeClient();
  const base = VIEW | HISTORY;
  test("a channel without overwrites under a neutral category is public", () => {
    expect(channelIsPublic(channels.general, G, base)).toBe(true);
  });
  test("an @everyone deny on the channel hides it", () => {
    expect(channelIsPublic(channels.staff, G, base)).toBe(false);
  });
  test("a deny on the category hides a channel that allows again", () => {
    expect(channelIsPublic(channels.reopened, G, base)).toBe(false);
  });
  test("a thread follows its parent; a private thread never is public", () => {
    expect(channelIsPublic(channels.thread, G, base)).toBe(true);
    expect(channelIsPublic(channels.staffThread, G, base)).toBe(false);
    expect(channelIsPublic(channels.privateThread, G, base)).toBe(false);
  });
  test("without the guild-wide permission nothing is public", () => {
    expect(channelIsPublic(channels.general, G, SEND)).toBe(false);
  });
});

describe("discordLookup", () => {
  test("null when the guild is not cached", () => {
    const { client } = fakeClient();
    expect(discordLookup({ client, guildId: "nope" })).toBeNull();
  });

  test("channels: public, hidden, threads fetched when not cached, other guilds and non-text refused", async () => {
    const { client } = fakeClient();
    const lookup = discordLookup({ client, guildId: G }, () => false)!;
    expect(await lookup.channel("c-general")).toEqual({ id: "c-general", name: "general", parentId: "cat", everyoneCanRead: true });
    expect(await lookup.channel("c-staff")).toMatchObject({ everyoneCanRead: false });
    expect(await lookup.channel("t-public")).toEqual({ id: "t-public", name: "a thread", parentId: "c-general", everyoneCanRead: true });
    expect(await lookup.channel("c-foreign")).toBeNull();
    expect(await lookup.channel("c-voice")).toBeNull();
    expect(await lookup.channel("c-missing")).toBeNull();
  });

  test("messages come from the REST API as raw JSON; a gone one is null", async () => {
    const { client, restCalls } = fakeClient();
    const lookup = discordLookup({ client, guildId: G }, () => false)!;
    expect(await lookup.message("c-general", "m-1")).toEqual({ id: "m-1", content: "raw" } as RawMessage);
    expect(await lookup.message("c-general", "m-gone")).toBeNull();
    expect(restCalls).toEqual(["/channels/c-general/messages/m-1", "/channels/c-general/messages/m-gone"]);
  });

  test("members from the cache, then fetched; a departed member is null", async () => {
    const { client } = fakeClient();
    const lookup = discordLookup({ client, guildId: G }, () => false)!;
    expect(await lookup.member("u1")).toEqual({ name: "cakes", avatarUrl: "https://cdn.discordapp.com/avatars/u1/x.png" });
    expect(await lookup.member("u2")).toEqual({ name: "fetched", avatarUrl: "https://cdn.discordapp.com/avatars/u2/y.png" });
    expect(await lookup.member("u-left")).toBeNull();
  });

  test("names: members and users; roles; channels only when public and not excluded", async () => {
    const { client } = fakeClient();
    const lookup = discordLookup({ client, guildId: G }, (id) => id === "c-reopened" || id === "t-public")!;
    const names = await lookup.names({ users: ["u1", "u2", "u3", "u4"], roles: ["400000000000000000", "1"], channels: ["c-general", "c-staff", "t-public", "c-missing"] });
    expect(["u1", "u2", "u3", "u4"].map(names.user)).toEqual(["cakes", "fetched", "left but known", null]);
    expect(names.role("400000000000000000")).toBe("mods");
    expect(names.role("1")).toBeNull();
    expect(["c-general", "c-staff", "t-public", "c-missing"].map(names.channel)).toEqual(["general", null, null, null]);
  });
});

describe("userAvatarUrl", () => {
  test("a custom avatar, a default one, and nothing for a bad id", () => {
    expect(userAvatarUrl({ id: "123456789012345678", avatar: "0123456789abcdef0123456789abcdef" })).toBe(
      "https://cdn.discordapp.com/avatars/123456789012345678/0123456789abcdef0123456789abcdef.png?size=128",
    );
    expect(userAvatarUrl({ id: "123456789012345678", avatar: null })).toMatch(/^https:\/\/cdn\.discordapp\.com\/embed\/avatars\/[0-5]\.png$/);
    expect(userAvatarUrl({ id: "123456789012345678", avatar: "../../x" })).toMatch(/embed\/avatars/);
    expect(userAvatarUrl({ id: "x/../y", avatar: null })).toBeNull();
    expect(userAvatarUrl(undefined)).toBeNull();
  });
});
