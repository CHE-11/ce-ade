import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";

const hooks = registerHooks({
  resolve(name, context, next) {
    return next(name.startsWith("./") && !name.endsWith(".ts") ? name + ".ts" : name, context);
  },
});
const { parseFrontmatter } = await import("./knowledge-wiki.ts");
const { setNoteProperty } = await import("./knowledge-properties.ts");
const { markdownSections } = await import("./markdown-sections.ts");
const { remarkWikiLinks } = await import("./knowledge-markdown.ts");
const { knowledgeToc, noteToc, revealTocHeading } = await import("./knowledge-toc.ts");
hooks.deregister();

const yaml = 'toc:\n  title: "## Table of Contents"\n  style: bullet\n  min_depth: 1\n  max_depth: 5';

test("changing properties preserves the nested TOC and the note body", () => {
  const note = "---\n" + yaml + "\n---\n\n# Intro\n";
  const changed = setNoteProperty(note, "status", "draft");
  assert.ok(changed.includes(yaml));
  assert.deepEqual(parseFrontmatter(changed).data, { ...parseFrontmatter(note).data, status: "draft" });
  assert.equal(parseFrontmatter(changed).body, "\n# Intro\n");
});

test("a jump expands only folded ancestors and focuses the remounted heading", () => {
  const events = [];
  const outer = { hidden: true, dataset: { mdBody: "1" } };
  const inner = { hidden: true, dataset: { mdBody: "3" }, parentElement: outer };
  let target = { parentElement: inner };
  revealTocHeading(() => target, lines => {
    events.push(lines);
    target = {
      focus: () => events.push("focus"),
      scrollIntoView: options => events.push(options.block),
    };
  });
  assert.deepEqual(events, [[3, 1], "focus", "start"]);
});

function render(source, config = yaml, outlineOnly = false) {
  const toc = noteToc(config);
  return renderToStaticMarkup(createElement(Markdown, {
    remarkPlugins: [remarkGfm, remarkWikiLinks],
    rehypePlugins: [rehypeRaw, rehypeSanitize, ...(toc ? [[knowledgeToc, { id: "pane", toc, outlineOnly }]] : []), markdownSections],
  }, source));
}

test("read and live outlines link to individual rendered headings and skip non-sections", () => {
  const body = ["# *Intro*", "## [[Guide|Details]]", "##### Intro", "###### Beyond", "", "~~~", "# Code", "~~~", "> # Quote"].join("\r\n");
  const html = render(body);
  const nav = render(body, yaml, true);
  assert.ok(html.startsWith(nav));
  assert.match(nav, /^<nav .*<h2 .*?>Table of Contents<\/h2><ul>/);
  assert.deepEqual([...nav.matchAll(/href="#(.*?)"[^>]*>([^<]*)<\/a>/g)].map(m => m.slice(1)),
    [["pane-heading-1", "Intro"], ["pane-heading-2", "Details"], ["pane-heading-3", "Intro"]]);
  for (const line of [1, 2, 3]) assert.ok(html.includes('id="pane-heading-' + line + '"'));
  assert.doesNotMatch(nav, /data-md-start|data-md-section/);
});

test("TOC is opt-in and respects the lower depth bound, custom title and empty results", () => {
  const source = "# Skip\n\nTopic\n-----\n";
  for (const config of ["", "toc: false", "title: Hello", "toc:\n  min_depth: 3"]) {
    assert.doesNotMatch(render(source, config), /<nav/);
  }
  assert.match(render(source, "toc: true"), /<nav/);
  const nav = render(source, 'toc:\n  title: "### Outline"\n  style: numbered\n  min_depth: 2', true);
  assert.match(nav, /<h3 .*?>Outline<\/h3><ol>.*>Topic<\/a>/);
  assert.doesNotMatch(nav, /Skip/);
});
