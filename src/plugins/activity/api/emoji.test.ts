import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ApiContext } from "../../../core/plugin.ts";
import { configureEmojiAssets, resetEmojiAssets } from "../../../core/emoji-assets.ts";
import { emojiRoutes } from "./emoji.ts";

const route = emojiRoutes[0]!;
const realFetch = globalThis.fetch;
let dir: string;
let calls: string[];

/** Call the route with a `file` param. */
function get(file: string): Promise<Response> | Response {
  return route.handle(new Request(`http://x/api/emoji/${file}`), { params: { file }, session: null } as unknown as ApiContext);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "asuka-emoji-route-"));
  calls = [];
  configureEmojiAssets({ dir });
  globalThis.fetch = (async (input: string | URL | Request) => {
    calls.push(String(input));
    return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]));
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  resetEmojiAssets();
  rmSync(dir, { recursive: true, force: true });
});

test("the route is public and registered once", () => {
  expect(emojiRoutes).toHaveLength(1);
  expect(route.method).toBe("GET");
  expect(route.access).toBe("public");
});

test("a hit is an immutable PNG", async () => {
  const res = await get("123.png");
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("image/png");
  expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  expect(new Uint8Array(await res.arrayBuffer()).length).toBe(10);
});

test("a bad file name is a short-cached 404 with no upstream request", async () => {
  for (const file of ["abc.png", "../1.png", "123", "123.gif"]) {
    const res = await get(file);
    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBe("public, max-age=300");
  }
  expect(calls).toHaveLength(0);
});

test("an emoji Discord does not have is a short-cached 404", async () => {
  globalThis.fetch = (async () => new Response("", { status: 404 })) as unknown as typeof fetch;
  const res = await get("999.png");
  expect(res.status).toBe(404);
  expect(res.headers.get("cache-control")).toBe("public, max-age=300");
});
