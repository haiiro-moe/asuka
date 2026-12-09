import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DiscordMarkdown } from "./DiscordMarkdown.tsx";

test("custom emoji tokens render as images from our own origin", () => {
  const html = renderToStaticMarkup(createElement(DiscordMarkdown, { content: "gg <:pog:123> and <a:spin:456>" }));
  expect(html).toContain('src="/api/emoji/123.png"');
  expect(html).toContain('alt=":pog:"');
  expect(html).toContain('src="/api/emoji/456.png"');
  expect(html).not.toContain("&lt;:pog");
  expect(html).not.toContain("cdn.discordapp.com");
});

test("underscores in emoji names do not open italics", () => {
  const html = renderToStaticMarkup(createElement(DiscordMarkdown, { content: "<:my_emoji:1> then <:other_one:2>" }));
  expect(html).not.toContain("<em>");
  expect(html).toContain('src="/api/emoji/1.png"');
  expect(html).toContain('src="/api/emoji/2.png"');
});

test("emoji inside bold and headings still render", () => {
  const html = renderToStaticMarkup(createElement(DiscordMarkdown, { content: "# hi <:a:9>\n**<:b:8>**" }));
  expect(html).toContain('src="/api/emoji/9.png"');
  expect(html).toContain('src="/api/emoji/8.png"');
});

test("mentions and plain text are unchanged", () => {
  const html = renderToStaticMarkup(createElement(DiscordMarkdown, { content: "hello <@1234> :smile:" }));
  expect(html).toContain("@1234");
  expect(html).toContain(":smile:");
});
