/**
 * A content-addressed cache of remote media, so a public page never calls another host.
 *
 * The year's most reacted message is copied into the server Wrapped snapshot with every image,
 * video, audio file and PDF it carries. Each file is downloaded once, at processing time, into
 * `<db dir>/media/<sha256>` (the SHA-256 of the bytes), with its content type in a sidecar
 * `<sha256>.json`, and served from our own origin by `GET /api/wrapped-media/<sha256>`.
 *
 * Guards on every download (see `docs/activity/wrapped-message.md`):
 * - **SSRF:** `https` only, no credentials in the URL, the default port only; the host is resolved
 *   and refused when any of its addresses is private, loopback, link-local, unique-local, multicast,
 *   reserved or documentation space (IPv4-mapped and NAT64 forms are unwrapped first). Redirects are
 *   followed by hand, at most {@link MediaCacheConfig.maxRedirects}, and every hop is checked again.
 * - **Size:** a cap per kind ({@link MEDIA_CAPS}) or a smaller one from the caller; a declared
 *   `content-length` over it is refused before reading, and the read is aborted the moment the
 *   bytes pass it.
 * - **Type:** only `image/*` (not SVG), `video/*`, `audio/*` and `application/pdf` are kept.
 * - **Time:** one timeout covers every hop and the body.
 * - **Once:** one download per URL at a time; a file already in the store is never overwritten.
 *
 * @packageDocumentation
 */
import { mkdtempSync } from "node:fs";
import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { mkdir, open, readFile, rename, stat, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** The broad kind of a cached file: decides its size cap and how a page shows it. */
export type MediaKind = "image" | "video" | "audio" | "file";

/** One megabyte, in bytes. */
const MB = 1024 * 1024;

/** The largest file of each kind that is kept. `file` is a PDF. */
export const MEDIA_CAPS: Readonly<Record<MediaKind, number>> = {
  image: 25 * MB,
  video: 100 * MB,
  audio: 25 * MB,
  file: 25 * MB,
};

/** The most bytes one message may add to the cache, all its files together. */
export const MESSAGE_MEDIA_BUDGET = 150 * MB;

/** The public path prefix files are served under. */
export const MEDIA_ROUTE_PREFIX = "/api/wrapped-media/";

/** A cached file's id: the lowercase hex SHA-256 of its bytes. */
const MEDIA_ID = /^[0-9a-f]{64}$/;

/** A bare `type/subtype` media type, lowercase. */
const MIME = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/;

/** Why a file was not cached. */
export type MediaFailure =
  /** Over its cap (declared or read). */
  | "too-large"
  /** Its content type is not on the allow-list. */
  | "type"
  /** The URL or an address it resolved to was refused by the SSRF guard. */
  | "blocked"
  /** Anything else: a network error, a timeout, a non-2xx answer, too many redirects. */
  | "failed";

/** What {@link cacheMedia} did with a URL. */
export type MediaResult =
  | {
      ok: true;
      /** The file's id in the store (its SHA-256). */
      id: string;
      /** Our public path for it: `/api/wrapped-media/<id>`. */
      url: string;
      /** The content type it was served with (normalised). */
      contentType: string;
      /** Its broad kind. */
      kind: MediaKind;
      /** Its size in bytes. */
      size: number;
    }
  | {
      ok: false;
      reason: MediaFailure;
      /** The content type, when the server named one. */
      contentType: string | null;
      /** A plain description, for logs. */
      detail: string;
    };

/** Options of one {@link cacheMedia} call. */
export interface CacheMediaOptions {
  /** A cap below the kind's own, such as what is left of a message's budget. */
  maxBytes?: number;
}

/** A file in the store, ready to serve. */
export interface StoredMedia {
  /** Absolute path of the bytes. */
  path: string;
  /** The content type from the sidecar. */
  contentType: string;
  /** Its broad kind. */
  kind: MediaKind;
  /** Size in bytes. */
  size: number;
}

/** Tunables of the media cache; every field can be replaced in tests. */
export interface MediaCacheConfig {
  /** Directory of the store. Created on first write. */
  dir: string;
  /** Size cap per kind. */
  caps: Record<MediaKind, number>;
  /** Timeout of one download, all hops and the body, in milliseconds. */
  timeoutMs: number;
  /** Redirects followed at most. */
  maxRedirects: number;
  /** The `fetch` used for downloads. */
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  /** Resolves a host name to its addresses. */
  lookup: (host: string) => Promise<string[]>;
  /** The user agent sent. Generic on purpose. */
  userAgent: string;
}

let testDir: string | null = null;

/**
 * Where the store lives by default: `media/` next to the database file (`DATABASE_PATH`, the same
 * rule as the emoji cache), or a fresh temp directory under `NODE_ENV=test`.
 */
function defaultDir(): string {
  if (process.env.NODE_ENV === "test") {
    testDir ??= mkdtempSync(join(tmpdir(), "asuka-media-"));
    return testDir;
  }
  const db = process.env.DATABASE_PATH?.trim() || "./asuka.sqlite";
  return join(dirname(db), "media");
}

/** Resolve a host to every address it has, in the order the resolver gives them. */
async function systemLookup(host: string): Promise<string[]> {
  const rows = await dnsLookup(host, { all: true, verbatim: true });
  return rows.map((r) => r.address);
}

/** The default configuration. */
function defaults(): MediaCacheConfig {
  return {
    dir: defaultDir(),
    caps: { ...MEDIA_CAPS },
    timeoutMs: 20_000,
    maxRedirects: 3,
    fetch: (url, init) => fetch(url, init),
    lookup: systemLookup,
    userAgent: "Mozilla/5.0 (compatible; media-cache/1.0)",
  };
}

let config: MediaCacheConfig | null = null;
/** One download per URL at a time. */
const inflight = new Map<string, Promise<MediaResult>>();

/** The active configuration, made at first use so `DATABASE_PATH` is read then. */
function cfg(): MediaCacheConfig {
  config ??= defaults();
  return config;
}

/**
 * Replace parts of the configuration and forget downloads in flight. Meant for tests; call
 * {@link resetMediaCache} to go back to the defaults.
 *
 * @param overrides - Fields to set on top of the defaults.
 */
export function configureMediaCache(overrides: Partial<MediaCacheConfig>): void {
  config = { ...defaults(), ...overrides };
  inflight.clear();
}

/** Drop any override and downloads in flight; the next call reads the defaults again. */
export function resetMediaCache(): void {
  config = null;
  inflight.clear();
}

/** The store's directory (for docs, scripts and tests). */
export function mediaDir(): string {
  return cfg().dir;
}

/**
 * Whether a string is a media id: 64 lowercase hex characters.
 *
 * @param id - A candidate from a URL.
 */
export function isMediaId(id: string): boolean {
  return MEDIA_ID.test(id);
}

/**
 * Our public path of a cached file.
 *
 * @param id - The file's id.
 * @returns `/api/wrapped-media/<id>`.
 */
export function mediaUrl(id: string): string {
  return `${MEDIA_ROUTE_PREFIX}${id}`;
}

/**
 * The bare, lowercase media type of a `content-type` value.
 *
 * @param value - A header value such as `image/PNG; charset=binary`.
 * @returns `image/png`, or null when it is missing or malformed.
 */
export function normaliseMediaType(value: string | null | undefined): string | null {
  if (!value) return null;
  const bare = value.split(";")[0]!.trim().toLowerCase();
  return MIME.test(bare) ? bare : null;
}

/**
 * The kind a media type is kept as, or null when it is not on the allow-list. SVG is refused: it
 * can carry script and would be served from our own origin.
 *
 * @param mediaType - A normalised media type.
 */
export function mediaKindOf(mediaType: string | null): MediaKind | null {
  if (!mediaType) return null;
  if (mediaType === "image/svg+xml") return null;
  if (mediaType.startsWith("image/")) return "image";
  if (mediaType.startsWith("video/")) return "video";
  if (mediaType.startsWith("audio/")) return "audio";
  if (mediaType === "application/pdf") return "file";
  return null;
}

/* ---------------------------------------------------------------------------------------------- */
/* SSRF guard                                                                                     */
/* ---------------------------------------------------------------------------------------------- */

/** IPv4 ranges never fetched from: [first octets, prefix length]. */
const BLOCKED_V4: readonly [number[], number][] = [
  [[0], 8], // this network
  [[10], 8], // private
  [[100, 64], 10], // carrier-grade NAT
  [[127], 8], // loopback
  [[169, 254], 16], // link-local
  [[172, 16], 12], // private
  [[192, 0, 0], 24], // IETF protocol assignments
  [[192, 0, 2], 24], // documentation
  [[192, 88, 99], 24], // 6to4 relay anycast
  [[192, 168], 16], // private
  [[198, 18], 15], // benchmarking
  [[198, 51, 100], 24], // documentation
  [[203, 0, 113], 24], // documentation
  [[224], 4], // multicast
  [[240], 4], // reserved, broadcast
];

/** Parse a dotted IPv4 address into four octets, or null. */
function parseIPv4(s: string): number[] | null {
  const parts = s.split(".");
  if (parts.length !== 4) return null;
  const out: number[] = [];
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (n > 255) return null;
    out.push(n);
  }
  return out;
}

/** True when the four octets fall in a {@link BLOCKED_V4} range. */
function blockedV4(octets: number[]): boolean {
  const value = ((octets[0]! << 24) >>> 0) + (octets[1]! << 16) + (octets[2]! << 8) + octets[3]!;
  for (const [prefix, bits] of BLOCKED_V4) {
    const base = ((prefix[0]! << 24) >>> 0) + ((prefix[1] ?? 0) << 16) + ((prefix[2] ?? 0) << 8);
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    if (((value & mask) >>> 0) === ((base & mask) >>> 0)) return true;
  }
  return false;
}

/** Parse an IPv6 address (with `::`, an IPv4 tail or a zone id) into eight 16-bit groups, or null. */
function parseIPv6(input: string): number[] | null {
  let s = input.replace(/^\[|\]$/g, "");
  const zone = s.indexOf("%");
  if (zone !== -1) s = s.slice(0, zone);
  let tail: number[] = [];
  if (s.includes(".")) {
    // An IPv4 tail stands for the last two groups: `::ffff:1.2.3.4`, `::1.2.3.4`, `1:2:3:4:5:6:1.2.3.4`.
    const last = s.lastIndexOf(":");
    if (last === -1) return null;
    const v4 = parseIPv4(s.slice(last + 1));
    if (!v4) return null;
    tail = [(v4[0]! << 8) | v4[1]!, (v4[2]! << 8) | v4[3]!];
    s = last > 0 && s[last - 1] === ":" ? s.slice(0, last + 1) : s.slice(0, last);
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const parse = (part: string): number[] | null => {
    if (part === "") return [];
    const out: number[] = [];
    for (const g of part.split(":")) {
      if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null;
      out.push(parseInt(g, 16));
    }
    return out;
  };
  const head = parse(halves[0]!);
  const rest = halves.length === 2 ? parse(halves[1]!) : [];
  if (!head || !rest) return null;
  const known = head.length + rest.length + tail.length;
  if (halves.length === 2) {
    if (known > 7) return null;
    return [...head, ...new Array<number>(8 - known).fill(0), ...rest, ...tail];
  }
  return known === 8 ? [...head, ...tail] : null;
}

/** True for an IPv6 address in a range we never fetch from. */
function blockedV6(g: number[]): boolean {
  const v4 = (hi: number, lo: number) => [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff];
  const zeros = (n: number) => g.slice(0, n).every((x) => x === 0);
  if (zeros(5) && g[5] === 0xffff) return blockedV4(v4(g[6]!, g[7]!)); // ::ffff:a.b.c.d (mapped)
  if (zeros(6)) return true; // ::, ::1 and IPv4-compatible ::a.b.c.d
  if (g[0] === 0x64 && g[1] === 0xff9b) {
    if (g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) return blockedV4(v4(g[6]!, g[7]!)); // 64:ff9b::/96 NAT64
    return true; // 64:ff9b:1::/48, local-use NAT64
  }
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true; // 100::/64 discard
  if (g[0] === 0x2001 && g[1]! < 0x200) return true; // 2001::/23 IETF assignments, Teredo
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // documentation
  if (g[0] === 0x2002) return blockedV4(v4(g[1]!, g[2]!)); // 6to4 carries an IPv4 address
  if ((g[0]! & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
  if ((g[0]! & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g[0]! & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local
  if ((g[0]! & 0xff00) === 0xff00) return true; // multicast
  return false;
}

/**
 * Whether an address may be fetched from: a public unicast IPv4 or IPv6 address. Anything that
 * does not parse counts as not public.
 *
 * @param address - An IP address, IPv6 optionally in brackets or with a zone id.
 */
export function isPublicAddress(address: string): boolean {
  const v4 = parseIPv4(address);
  if (v4) return !blockedV4(v4);
  const v6 = parseIPv6(address);
  if (v6) return !blockedV6(v6);
  return false;
}

/** The outcome of checking one URL against the guard. */
type UrlCheck = { ok: true; url: URL } | { ok: false; reason: "blocked" | "failed"; detail: string };

/**
 * Check a URL before it is fetched: `https`, no credentials, the default port, a host whose every
 * address is public.
 *
 * @param raw - The URL, absolute.
 * @param lookup - The resolver.
 */
export async function checkMediaUrl(raw: string, lookup: (host: string) => Promise<string[]> = cfg().lookup): Promise<UrlCheck> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "blocked", detail: "not a url" };
  }
  if (url.protocol !== "https:") return { ok: false, reason: "blocked", detail: `scheme ${url.protocol}` };
  if (url.username || url.password) return { ok: false, reason: "blocked", detail: "credentials in url" };
  if (url.port !== "") return { ok: false, reason: "blocked", detail: `port ${url.port}` };
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  if (host === "" || host === "localhost" || host.endsWith(".localhost")) {
    return { ok: false, reason: "blocked", detail: `host ${host || "(none)"}` };
  }
  if (isIP(host)) {
    return isPublicAddress(host) ? { ok: true, url } : { ok: false, reason: "blocked", detail: `address ${host}` };
  }
  let addresses: string[];
  try {
    addresses = await lookup(host);
  } catch {
    return { ok: false, reason: "failed", detail: `could not resolve ${host}` };
  }
  if (addresses.length === 0) return { ok: false, reason: "failed", detail: `no address for ${host}` };
  const bad = addresses.find((a) => !isPublicAddress(a));
  if (bad) return { ok: false, reason: "blocked", detail: `${host} resolves to ${bad}` };
  return { ok: true, url };
}

/* ---------------------------------------------------------------------------------------------- */
/* Download and store                                                                             */
/* ---------------------------------------------------------------------------------------------- */

/** Release a response body we are not going to read. */
function discard(res: Response): void {
  res.body?.cancel().catch(() => {});
}

/**
 * Download a URL once into the store.
 *
 * Concurrent calls for the same URL share one download (and its result: the first caller's
 * `maxBytes` applies). A file whose bytes are already stored is not written again.
 *
 * @param url - The remote file, absolute `https`.
 * @param options - A lower size cap, if any.
 * @returns The stored file, or why it was not stored.
 */
export function cacheMedia(url: string, options: CacheMediaOptions = {}): Promise<MediaResult> {
  const running = inflight.get(url);
  if (running) return running;
  const job = download(url, options).finally(() => inflight.delete(url));
  inflight.set(url, job);
  return job;
}

/** Follow the redirects by hand, check every hop, then stream the body into the store. */
async function download(start: string, options: CacheMediaOptions): Promise<MediaResult> {
  const c = cfg();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), c.timeoutMs);
  const fail = (reason: MediaFailure, detail: string, contentType: string | null = null): MediaResult => ({
    ok: false,
    reason,
    contentType,
    detail,
  });
  try {
    let current = start;
    let res: Response | null = null;
    for (let hop = 0; ; hop++) {
      const check = await checkMediaUrl(current, c.lookup);
      if (!check.ok) return fail(check.reason, check.detail);
      res = await c.fetch(check.url.href, {
        redirect: "manual",
        signal: controller.signal,
        headers: { "user-agent": c.userAgent, accept: "image/*, video/*, audio/*, application/pdf" },
      });
      if (res.status >= 300 && res.status < 400 && res.status !== 304) {
        const location = res.headers.get("location");
        discard(res);
        if (!location) return fail("failed", `redirect ${res.status} without a location`);
        if (hop >= c.maxRedirects) return fail("failed", `more than ${c.maxRedirects} redirects`);
        current = new URL(location, check.url).href;
        continue;
      }
      break;
    }
    if (!res.ok) {
      discard(res);
      return fail("failed", `status ${res.status}`);
    }
    const contentType = normaliseMediaType(res.headers.get("content-type"));
    const kind = mediaKindOf(contentType);
    if (!kind) {
      discard(res);
      return fail("type", `type ${contentType ?? "unknown"} not allowed`, contentType);
    }
    const cap = Math.min(c.caps[kind], options.maxBytes ?? Infinity);
    const declared = Number(res.headers.get("content-length") ?? NaN);
    if (Number.isFinite(declared) && declared > cap) {
      discard(res);
      return fail("too-large", `declared ${declared} bytes, cap ${cap}`, contentType);
    }
    return await store(res, cap, contentType!, kind, controller);
  } catch (err) {
    const detail = controller.signal.aborted ? `timed out after ${c.timeoutMs} ms` : String((err as Error)?.message ?? err);
    return fail("failed", detail);
  } finally {
    clearTimeout(timer);
  }
}

/** Stream a body to a temp file while hashing it, then move it to its content address. */
async function store(res: Response, cap: number, contentType: string, kind: MediaKind, controller: AbortController): Promise<MediaResult> {
  const { dir } = cfg();
  await mkdir(dir, { recursive: true });
  const tmp = join(dir, `.tmp-${crypto.randomUUID()}`);
  const fh = await open(tmp, "wx");
  const hasher = new Bun.CryptoHasher("sha256");
  let size = 0;
  let over = false;
  try {
    if (res.body) {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > cap) {
          over = true;
          controller.abort();
          await reader.cancel().catch(() => {});
          break;
        }
        hasher.update(value);
        for (let off = 0; off < value.byteLength; ) {
          const { bytesWritten } = await fh.write(value, off, value.byteLength - off);
          if (bytesWritten <= 0) throw new Error("write made no progress");
          off += bytesWritten;
        }
      }
    }
  } catch (err) {
    await fh.close().catch(() => {});
    await unlink(tmp).catch(() => {});
    throw err;
  }
  await fh.close();
  if (over) {
    await unlink(tmp).catch(() => {});
    return { ok: false, reason: "too-large", contentType, detail: `more than ${cap} bytes` };
  }
  const id = hasher.digest("hex");
  const final = join(dir, id);
  const exists = await stat(final).then(
    () => true,
    () => false,
  );
  if (exists) {
    await unlink(tmp).catch(() => {});
  } else {
    const sideTmp = `${tmp}.json`;
    await Bun.write(sideTmp, JSON.stringify({ contentType, kind, size }));
    await rename(sideTmp, join(dir, `${id}.json`));
    await rename(tmp, final);
  }
  return { ok: true, id, url: mediaUrl(id), contentType, kind, size };
}

/**
 * Look a file up in the store. Only a valid id whose bytes and sidecar both exist, and whose stored
 * type is still on the allow-list, is found.
 *
 * @param id - The file's id from the URL.
 * @returns Where it is and how to serve it, or null.
 */
export async function readMedia(id: string): Promise<StoredMedia | null> {
  if (!isMediaId(id)) return null;
  const { dir } = cfg();
  const path = join(dir, id);
  try {
    const [st, side] = await Promise.all([stat(path), readFile(join(dir, `${id}.json`), "utf8")]);
    if (!st.isFile()) return null;
    const meta = JSON.parse(side) as { contentType?: unknown };
    const contentType = normaliseMediaType(typeof meta.contentType === "string" ? meta.contentType : null);
    const kind = mediaKindOf(contentType);
    if (!contentType || !kind) return null;
    return { path, contentType, kind, size: st.size };
  } catch {
    return null;
  }
}
