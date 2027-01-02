import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { moveFolds } from "./markdown-sections.ts";

function component(path, { react, document, mocks = {} } = {}) {
  const url = new URL(path, import.meta.url);
  const require = createRequire(url);
  const { outputText } = ts.transpileModule(readFileSync(url, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports = {};
  new Function("exports", "require", "document", "window", outputText)(exports, name => {
    if (name in mocks) return mocks[name];
    if (name === "react" && react) return react;
    if (!name.startsWith(".")) return require(name);
    const tsx = new URL(name + ".tsx", url);
    return existsSync(tsx) ? component(tsx, { react, document }) : require(name + ".ts");
  }, document, globalThis);
  return exports;
}

const { MarkdownFolds, MarkdownSection } = component("../components/Editor/MarkdownSection.tsx");
const { PullRequestMarkdown } = component("../components/Panels/PullRequestsPanel/PullRequestMarkdown.tsx");
const { MarkdownToolbar, MarkdownToc } = component("../components/Editor/MarkdownToolbar.tsx");

test("Markdown toolbar selects one mode and links the TOC toggle to the group", () => {
  for (const mode of ["edit", "read", "live"]) {
    const html = renderToStaticMarkup(createElement(MarkdownToolbar, { groupId: "g1", mode, tocOpen: true }));
    assert.equal(html.match(/type="radio"/g).length, 3);
    assert.equal(html.match(/ checked=""/g).length, 1);
    assert.match(html, new RegExp('id="markdown-g1-' + mode + '"[^>]+checked=""'));
    assert.match(html, /aria-expanded="true" aria-controls="markdown-g1-toc"/);
  }
});

test("TOC dismisses once via X, toggle, outside pointer or Escape and cleans up listeners", () => {
  const handlers = new Map();
  const cleanup = [];
  const panel = {};
  let focused = 0;
  let closed = 0;
  const toggle = { focus() { focused++; } };
  const document = {
    getElementById: id => id === "markdown-g1-toc-toggle" ? toggle : null,
    addEventListener: (type, listener, capture) => {
      assert.equal(capture, true);
      handlers.set(type, listener);
    },
    removeEventListener: (type, listener) => {
      assert.equal(handlers.get(type), listener);
      handlers.delete(type);
    },
  };
  const react = {
    memo: fn => fn, useCallback: fn => fn, useRef: () => ({ current: panel }),
    useState: initial => [initial()], useEffect: effect => cleanup.push(effect()),
  };
  const { MarkdownToc, MarkdownToolbar } = component("../components/Editor/MarkdownToolbar.tsx", { react, document });
  const model = { getValue: () => "", onDidChangeContent: () => ({ dispose() {} }) };
  const onClose = () => { closed++; };
  const nav = MarkdownToc({ groupId: "g1", model, onClose });
  const bar = MarkdownToolbar({ groupId: "g1", tocOpen: true, onToggleToc: onClose });
  const press = target => handlers.get("pointerdown")({ composedPath: () => [{}, target] });
  press(panel);
  assert.equal(closed, 0);
  nav.props.children[0].props.children[1].props.onClick();
  assert.deepEqual([closed, focused], [1, 1]);
  press(toggle);
  bar.props.children[1].props.onClick();
  assert.deepEqual([closed, focused], [2, 1]);
  press({});
  assert.deepEqual([closed, focused], [3, 1]);
  handlers.get("keydown")({ key: "Escape", preventDefault() {}, stopPropagation() {} });
  assert.deepEqual([closed, focused], [4, 2]);
  cleanup.forEach(dispose => dispose());
  assert.equal(handlers.size, 0);
});

test("TOC entries use source lines for repeated headings, including formatted and Setext titles", () => {
  const model = { getValue: () => "Intro\n=====\n\n## **Same**\n\n~~~\n# Example\n~~~\n\n## [Same](doc.md)\n\n> # Quote" };
  const html = renderToStaticMarkup(createElement(MarkdownToc, { groupId: "g1", model }));
  const entries = [...html.matchAll(/id="markdown-g1-toc-(\d+)-jump"[^>]*>(.*?)<\/button>/g)];
  assert.deepEqual(entries.map(m => [m[1], m[2]]), [["1", "Intro"], ["4", "Same"], ["10", "Same"]]);
  assert.doesNotMatch(html, /Example|Quote|<a /);
});

function render(source, lines = [], offset = 0, continues = false) {
  const value = { id: "test", folded: new Set(lines), offset, continues, toggle() {} };
  return renderToStaticMarkup(createElement(MarkdownFolds.Provider, { value },
    createElement(PullRequestMarkdown, { id: "doc", source, editorSection: MarkdownSection })));
}

test("YAML front matter stays literal and out of the outline without shifting source lines", () => {
  const yaml = "schema: ce-ade-plan/v1\n# Metadata\nagent: pi\nnote: |\n  **literal** <img src=x>\n\nstatus: pi";
  const source = `---\n${yaml}\n---\n# Plan\nBody`;
  const html = render(source);
  const header = html.match(/<pre [^>]*>([\s\S]*?)<\/pre>/)?.[1];
  assert.ok(header, "Expected one preformatted YAML block");
  assert.equal(header.replace(/<[^>]*>/g, ""), yaml.replace("<img src=x>", "&lt;img src=x&gt;"));
  assert.doesNotMatch(html, /<hr|<h2|<img|<strong/);
  assert.match(html, /data-md-start="1" data-md-end="9"/);
  assert.match(html, /id="test-section-10"/);
  const model = { getValue: () => "\uFEFF" + source.replaceAll("\n", "\r\n") };
  const toc = renderToStaticMarkup(createElement(MarkdownToc, { groupId: "g1", model }));
  assert.match(toc, /id="markdown-g1-toc-10-jump"[^>]*>Plan</);
  assert.doesNotMatch(toc, /Metadata|schema|status/);
});

test("the editor leaves ordinary rules, incomplete headers and fenced examples alone", () => {
  for (const source of ["---\nIntroduction\n---", "---\nagent: pi", "Intro\n\n---\nagent: pi\n---"]) {
    assert.match(render(source), /<hr/);
  }
  const source = "---\nagent: pi\n---";
  assert.match(render("~~~yaml\n" + source + "\n~~~"), /<code[^>]*>---\nagent: pi\n---/);
  const pr = renderToStaticMarkup(createElement(PullRequestMarkdown, { id: "pr", source }));
  assert.match(pr, /<hr/);
  assert.doesNotMatch(pr, /data-md-/);
});

test("wiki links and embeds keep literal paths without disabling surrounding Markdown", () => {
  const links = "[[_inbox_/connor.md]] ![[_inbox_/image.png]]";
  const html = render(`${links} _outside_ [note](_inbox_/connor.md)`);
  assert.equal(html.replace(/<[^>]*>/g, ""), `${links} outside note`);
  assert.equal(html.match(/<em>/g)?.length, 1);
  assert.match(html, /href="_inbox_\/connor.md"/);
  assert.match(render("[[unfinished _still italic_"), /<em>/);
  const model = { getValue: () => `# ${links}` };
  assert.ok(renderToStaticMarkup(createElement(MarkdownToc, { groupId: "g1", model })).includes(links));
});

test("a section ends at its next peer or ancestor, including skipped heading levels", () => {
  const source = "# **Parent**\nIntro\n### Child\nText\n## Peer\nMore\n# Next\nEnd";
  const html = render(source, [1, 3]);
  assert.match(html, /aria-label="Expand Parent" aria-expanded="false"/);
  assert.match(html, /data-md-body="1" hidden=""/);
  assert.match(html, /data-md-body="3" hidden=""/);
  const structure = [...html.matchAll(/<section id="test-section-(\d+)"|<\/section>/g)].map(m => m[1] ?? "end");
  assert.deepEqual(structure, ["1", "3", "end", "5", "end", "end", "7", "end"]);
  const reopened = render(source, [3]);
  assert.match(reopened, /aria-label="Collapse Parent" aria-expanded="true"/);
  assert.match(reopened, /aria-label="Expand Child" aria-expanded="false"/);
});

test("Setext and ATX headings fold, empty sections and heading-like text do not", () => {
  const html = render("Title\n=====\n\n> # Quote\n\n~~~\n# Code\n~~~\n\n## Empty\n## Final\ntext\n## End");
  assert.deepEqual([...html.matchAll(/aria-label="Collapse ([^"]+)"/g)].map(m => m[1]), ["Title", "Final"]);
  assert.match(html, /data-md-start="1" data-md-end="2"/);
  assert.match(html, /# Code/);
});

test("live editor fragments keep heading coordinates and allow folding over the editor", () => {
  assert.match(render("# First\n", [], 0, true), /aria-label="Collapse First"/);
  assert.match(render("\n## Later\nBody", [8], 6), /data-md-body="8" hidden=""/);
  assert.deepEqual([...moveFolds(new Set([1, 3, 7]), 3, 4, 1)], [1, 8]);
  assert.deepEqual([...moveFolds(new Set([1, 8]), 3, 5, -2)], [1, 6]);
});

test("pull request rendering has no editor folding controls", () => {
  const html = renderToStaticMarkup(createElement(PullRequestMarkdown, { id: "pr", source: "# Title\nBody" }));
  assert.doesNotMatch(html, /<button|data-md-|<section/);
});
