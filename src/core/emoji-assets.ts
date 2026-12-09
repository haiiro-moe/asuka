/**
 * Custom emoji images, fetched once and served from our own origin.
 *
 * The dashboard may not call any other host, and the card renderer needs the bytes, so each custom
 * emoji is downloaded once from Discord's CDN (`cdn.discordapp.com/emojis/<id>.png?size=64`), stored
 * as `<dir>/<id>.png` and served from there by `GET /api/emoji/:id.png`. Cards embed the same bytes as
 * a `data:` URI ({@link emojiPngDataUri}).
 *
 * Guards: only all-digit ids are accepted (no path traversal), one in-flight download per id, a
 * timeout, a size cap per file and a bounded total (the oldest files are deleted first), PNG magic
 * bytes are checked, and a failure is remembered for an hour so a missing emoji is not retried on every
 * request. The request carries a generic user agent. See `docs/emoji-images.md`.
 *
 * @packageDocumentation
 */
import { mkdirSync, mkdtempSync } from "node:fs";
import { readdir, rename, stat, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** Edge length, in pixels, requested from the CDN. Matches the largest size the web app uses (86) after retina rounding. */
const CDN_SIZE = 64;

/** Hosts a (redirected) response may come from. Anything else is refused. */
const ALLOWED_HOSTS = new Set(["cdn.discordapp.com", "media.discordapp.net"]);

/** The 8 bytes every PNG file starts with. */
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Tunables of the emoji cache. */
export interface EmojiAssetConfig {
  /** Directory holding `<id>.png` files. Created on first write. */
  dir: string;
  /** Total bytes kept on disk; the oldest files are deleted when a write pushes the total over it. */
  maxTotalBytes: number;
  /** Largest accepted download, in bytes. */
  maxFileBytes: number;
  /** How long a failed id is not retried, in milliseconds. */
  negativeTtlMs: number;
  /** Download timeout in milliseconds. */
  timeoutMs: number;
  /** Clock, replaceable in tests. */
  now: () => number;
}

/** Most failed ids remembered at once; the oldest entry is dropped beyond it. */
const NEGATIVE_MAX_ENTRIES = 5000;

/** The id of a custom emoji: a Discord snowflake, digits only and bounded. */
const EMOJI_ID = /^\d{1,25}$/;

/** The file name a route receives: `<id>.png`. */
const EMOJI_FILE = /^(\d{1,25})\.png$/;

let testDir: string | null = null;

/**
 * Where the cache lives by default: `emoji/` next to the database file (`DATABASE_PATH`), or a fresh
 * temp directory under `NODE_ENV=test`.
 */
function defaultDir(): string {
  if (process.env.NODE_ENV === "test") {
    testDir ??= mkdtempSync(join(tmpdir(), "asuka-emoji-"));
    return testDir;
  }
  return join(dirname(process.env.DATABASE_PATH ?? "./asuka.sqlite"), "emoji");
}

/** The default configuration. */
function defaults(): EmojiAssetConfig {
  return {
    dir: defaultDir(),
    maxTotalBytes: 32 * 1024 * 1024,
    maxFileBytes: 256 * 1024,
    negativeTtlMs: 60 * 60 * 1000,
    timeoutMs: 5000,
    now: () => Date.now(),
  };
}

let config: EmojiAssetConfig | null = null;
/** Ids that failed, with the time they may be tried again. */
const negative = new Map<string, number>();
/** One download per id at a time. */
const inflight = new Map<string, Promise<Uint8Array | null>>();
/** Bytes on disk, or null until the directory has been measured. */
let totalBytes: number | null = null;

/** The active configuration, created lazily so `DATABASE_PATH` is read at first use. */
function cfg(): EmojiAssetConfig {
  config ??= defaults();
  return config;
}

/**
 * Override the cache configuration and forget every in-memory state (negative cache, in-flight
 * downloads, measured size). Meant for tests; call {@link resetEmojiAssets} to go back to the defaults.
 *
 * @param overrides - Fields to replace on top of the defaults.
 */
export function configureEmojiAssets(overrides: Partial<EmojiAssetConfig>): void {
  config = { ...defaults(), ...overrides };
  negative.clear();
  inflight.clear();
  totalBytes = null;
}

/** Drop any override and in-memory state; the next call re-reads the defaults. Meant for tests. */
export function resetEmojiAssets(): void {
  config = null;
  negative.clear();
  inflight.clear();
  totalBytes = null;
}

/**
 * Is this string a custom emoji id we accept (digits only)?
 *
 * @param id - A candidate id from a URL or an emoji key.
 */
export function isEmojiId(id: string): boolean {
  return EMOJI_ID.test(id);
}

/**
 * Extract the id from a route file name such as `123456.png`.
 *
 * @param file - The last path segment of `/api/emoji/<file>`.
 * @returns The id, or null when the name is not `<digits>.png`.
 */
export function emojiIdFromFile(file: string): string | null {
  return EMOJI_FILE.exec(file)?.[1] ?? null;
}

/** Does `bytes` start with the PNG signature? */
function isPng(bytes: Uint8Array): boolean {
  return bytes.length > PNG_MAGIC.length && PNG_MAGIC.every((b, i) => bytes[i] === b);
}

/** Path of an id's cached file. The id is digits only, so no traversal is possible. */
function filePath(id: string): string {
  return join(cfg().dir, `${id}.png`);
}

/** Remember a failure for the negative-cache period. */
function remember(id: string): void {
  const c = cfg();
  negative.delete(id);
  negative.set(id, c.now() + c.negativeTtlMs);
  if (negative.size > NEGATIVE_MAX_ENTRIES) {
    const oldest = negative.keys().next().value;
    if (oldest !== undefined) negative.delete(oldest);
  }
}

/** Read an id's cached bytes, or null when it is not on disk. */
async function readCached(id: string): Promise<Uint8Array | null> {
  const file = Bun.file(filePath(id));
  if (!(await file.exists())) return null;
  try {
    return new Uint8Array(await file.arrayBuffer());
  } catch {
    return null;
  }
}

/** Sum the sizes of the cached files. */
async function measure(): Promise<number> {
  let sum = 0;
  for (const name of await readdir(cfg().dir).catch(() => [] as string[])) {
    if (!name.endsWith(".png")) continue;
    sum += (await stat(join(cfg().dir, name)).catch(() => null))?.size ?? 0;
  }
  return sum;
}

/** Delete the oldest files until the cache is back under its bound (to 90% of it, so it is not trimmed on every write). */
async function trim(): Promise<void> {
  const c = cfg();
  const files: { name: string; size: number; mtime: number }[] = [];
  for (const name of await readdir(c.dir).catch(() => [] as string[])) {
    if (!name.endsWith(".png")) continue;
    const s = await stat(join(c.dir, name)).catch(() => null);
    if (s) files.push({ name, size: s.size, mtime: s.mtimeMs });
  }
  let sum = files.reduce((n, f) => n + f.size, 0);
  const target = Math.floor(c.maxTotalBytes * 0.9);
  files.sort((a, b) => a.mtime - b.mtime);
  for (const f of files) {
    if (sum <= target) break;
    await unlink(join(c.dir, f.name)).catch(() => {});
    sum -= f.size;
  }
  totalBytes = sum;
}

/** Store downloaded bytes atomically, then keep the directory within its bound. */
async function store(id: string, bytes: Uint8Array): Promise<void> {
  const c = cfg();
  mkdirSync(c.dir, { recursive: true });
  totalBytes ??= await measure();
  const tmp = `${filePath(id)}.${crypto.randomUUID()}.tmp`;
  await Bun.write(tmp, bytes);
  await rename(tmp, filePath(id));
  totalBytes += bytes.length;
  if (totalBytes > c.maxTotalBytes) await trim();
}

/** Download one emoji from the CDN. Returns the bytes, or null on any failure. */
async function download(id: string): Promise<Uint8Array | null> {
  const c = cfg();
  try {
    const res = await fetch(`https://cdn.discordapp.com/emojis/${id}.png?size=${CDN_SIZE}`, {
      headers: { "user-agent": "emoji-cache/1.0", accept: "image/png" },
      signal: AbortSignal.timeout(c.timeoutMs),
    });
    if (!res.ok) return null;
    // `res.url` is empty for synthetic responses; a real one must not have been redirected off Discord's CDN.
    if (res.url && !ALLOWED_HOSTS.has(new URL(res.url).hostname)) return null;
    const declared = Number(res.headers.get("content-length") ?? 0);
    if (declared > c.maxFileBytes) return null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > c.maxFileBytes || !isPng(bytes)) return null;
    return bytes;
  } catch {
    return null;
  }
}

/** The cache-or-fetch step behind {@link getEmojiPng}, run once per id at a time. */
async function load(id: string): Promise<Uint8Array | null> {
  const cached = await readCached(id);
  if (cached) return cached;
  const c = cfg();
  const retryAt = negative.get(id);
  if (retryAt !== undefined) {
    if (c.now() < retryAt) return null;
    negative.delete(id);
  }
  const bytes = await download(id);
  if (!bytes) {
    remember(id);
    return null;
  }
  try {
    await store(id, bytes);
  } catch (err) {
    // The bytes are good even when the disk is not: serve them, try to store again next time.
    console.warn("[emoji] could not cache", id, err);
  }
  return bytes;
}

/**
 * The PNG of a custom emoji: from the disk cache, else downloaded once and cached.
 *
 * Concurrent calls for the same id share one download. A failure is remembered for an hour (the
 * negative cache), during which the call returns null without a request.
 *
 * @param id - The emoji id, digits only.
 * @returns The PNG bytes, or null for an invalid id, an unknown emoji or a failed download.
 */
export function getEmojiPng(id: string): Promise<Uint8Array | null> {
  if (!isEmojiId(id)) return Promise.resolve(null);
  const running = inflight.get(id);
  if (running) return running;
  const p = load(id).finally(() => inflight.delete(id));
  inflight.set(id, p);
  return p;
}

/**
 * A custom emoji as a `data:` URI the card renderer can embed.
 *
 * @param key - The emoji key: `custom:<id>` for a custom emoji (anything else has no image here).
 * @returns The PNG as a data URI, or null when there is no image to show.
 */
export async function emojiPngDataUri(key: string): Promise<string | null> {
  if (!key.startsWith("custom:")) return null;
  const bytes = await getEmojiPng(key.slice("custom:".length));
  return bytes ? `data:image/png;base64,${Buffer.from(bytes).toString("base64")}` : null;
}

/** Cache directory in use. Exposed for the docs' "where is it" answer and for tests. */
export function emojiCacheDir(): string {
  return cfg().dir;
}
