import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

const hooks = registerHooks({
  resolve(name, context, next) {
    return next(name.startsWith("./") && !name.endsWith(".ts") ? name + ".ts" : name, context);
  },
});
const {
  aliasIndex,
  extractBlocks,
  extractTags,
  extractWikiLinks,
  linkUnlinkedMention,
  parseFrontmatter,
  previewSegments,
  resolveNoteLink,
  resolveWikiLink,
  rewriteWikiLinks,
  splitFrontmatter,
  toggleTaskLine,
  wikiHref,
  wikiLinkAt,
} = await import("./knowledge-wiki.ts");
const { knowledgeUrlTransform, remarkWikiLinks } = await import("./knowledge-markdown.ts");
hooks.deregister();

test("preview keeps wiki links on their source lines without doubling hard breaks", () => {
  for (const newline of ["\n", "\r\n"]) {
    const source = ["## ALL Templates", "[[~Article]]", "[[~Basic]] [[Book|~Book]]  ", "[[Incoming Links]]"].join(newline);
    const html = renderToStaticMarkup(createElement(Markdown, {
      remarkPlugins: [remarkGfm, remarkWikiLinks],
      urlTransform: knowledgeUrlTransform,
    }, source));
    assert.match(html, />~Article<\/a><br\/>\s*<a [^>]+>~Basic<\/a> <a [^>]+>~Book<\/a><br\/>\s*<a [^>]+>Incoming Links<\/a>/);
  }
});

test("wiki links, tags and frontmatter skip fenced code", () => {
  const text = "---\ntitle: Home\ntags: [alpha, beta]\n---\nSee [[Guide|the guide]] and #gamma.\n```\n[[Hidden]] #nope\n```\n";
  const parsed = parseFrontmatter(text);
  assert.equal(parsed.data.title, "Home");
  assert.deepEqual(parsed.data.tags, ["alpha", "beta"]);
  assert.deepEqual(extractWikiLinks(text).map(link => link.target), ["Guide"]);
  assert.deepEqual(extractTags(text, parsed.data).sort(), ["alpha", "beta", "gamma"]);
  assert.equal(wikiLinkAt(text, text.indexOf("Guide"))?.alias, "the guide");
});

test("frontmatter preview keeps YAML separate from the fenced edit range and Markdown body", () => {
  for (const newline of ["\n", "\r\n"]) {
    const yaml = ["created: 2021.12.12 07:41 PM", "title: A --- B"].join(newline);
    const fenced = ["---", yaml, "---"].join(newline);
    const body = ["First paragraph", "", "---", "", "Last paragraph"].join(newline);
    const text = fenced + newline + body;
    const preview = splitFrontmatter(text);
    assert.equal(preview.yaml, yaml);
    assert.equal(preview.body, body);
    assert.equal(text.slice(0, preview.end), fenced + newline);
    assert.equal(splitFrontmatter(fenced).yaml, yaml);
    assert.equal(splitFrontmatter("---" + newline + yaml), null);
  }
});

test("wiki links resolve by path, extension and title", () => {
  const notes = ["Guide.md", "notes/Guide.md", "Inbox.md"];
  assert.equal(resolveWikiLink("Inbox.md", "Guide", notes), "Guide.md");
  assert.equal(resolveWikiLink("notes/Inbox.md", "Guide", notes), "notes/Guide.md");
  assert.equal(resolveWikiLink("Inbox.md", "notes/Guide.md", notes), "notes/Guide.md");
  assert.equal(resolveWikiLink("Inbox.md", "Missing", notes), null);
});

test("note links resolve wiki targets, relative files and headings", () => {
  const notes = ["files/Markdown/willow.md", "files/Markdown/cedar.md"];
  assert.deepEqual(resolveNoteLink("files/Markdown/willow.md", wikiHref("cedar"), notes), {
    kind: "note", path: "files/Markdown/cedar.md", heading: "", target: "cedar",
  });
  assert.deepEqual(resolveNoteLink("files/Markdown/willow.md", "cedar.md#Cedar inventory", notes), {
    kind: "note", path: "files/Markdown/cedar.md", heading: "Cedar inventory", target: "files/Markdown/cedar.md",
  });
  assert.deepEqual(resolveNoteLink("files/Markdown/willow.md", "#Willow inventory", notes), {
    kind: "heading", heading: "Willow inventory",
  });
  assert.equal(resolveNoteLink("files/Markdown/willow.md", "https://example.com", notes)?.kind, "external");
});

test("preview rewrite and dataview segments stay outside code", () => {
  const text = "Link [[Guide]]\n\n```dataview\nLIST\nFROM #work\n```\n\n![[Guide]]\n";
  const rewritten = rewriteWikiLinks(text, target => target === "Guide" ? "Guide.md" : null);
  assert.match(rewritten, /knowledge-wiki:/);
  const segments = previewSegments(text);
  assert.equal(segments.some(segment => segment.type === "dataview" && segment.query.includes("FROM #work")), true);
  assert.equal(segments.some(segment => segment.type === "embed" && segment.target === "Guide"), true);
});

test("aliases, blocks, nested frontmatter and task toggles resolve", () => {
  const parsed = parseFrontmatter("---\naliases: [Home]\nmeta:\n  status: open\n---\nSee Home and a block ^intro\n- [ ] Todo\n");
  assert.deepEqual(parsed.data.aliases, ["Home"]);
  assert.equal(parsed.data["meta.status"], "open");
  assert.equal(resolveWikiLink("Inbox.md", "Home", ["Guide.md"], aliasIndex([{ path: "Guide.md", aliases: ["Home"] }])), "Guide.md");
  assert.deepEqual(extractBlocks("Hello ^intro\n```\n^nope\n```\n").map(block => block.id), ["intro"]);
  assert.equal(toggleTaskLine("- [ ] Todo\n", 1), "- [x] Todo\n");
  assert.equal(linkUnlinkedMention("See Home later", "Home"), "See [[Home]] later");
});
