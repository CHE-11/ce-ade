import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { createContext, createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { componentTags } from "./knowledge-mdx.ts";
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

test("Knowledge component markers survive sanitizing without allowing scripts or handlers", () => {
  const html = renderToStaticMarkup(createElement(PullRequestMarkdown, {
    id: "mdx", wikiLinks: true, editorSection: MarkdownSection,
    source: '<span data-vault-component="0" onclick="bad()"></span>\n\n<script>bad()</script>',
    components: { span: ({ node }) => createElement("span", { id: "component-" + node.properties.dataVaultComponent }) },
  }));
  assert.match(html, /id="component-0"/);
  assert.doesNotMatch(html, /script|onclick|bad\(\)/);
});

test("MDX previews hide viewport overflow while resizing and let tall components scroll", () => {
  const library = { root: "/vault", compiler: { componentTags, compileComponent: () => ({}) }, runtime: "" };
  const { useVaultComponents } = component("../components/KnowledgeMode/VaultComponent.tsx", {
    react: {
      useContext: () => ({ root: library.root }), useEffect() {}, useMemo: fn => fn(),
      useState: value => [value === null ? library : value],
    },
    mocks: { "@/lib/git-client": {}, "@/lib/knowledge-vault": {}, "@/lib/knowledge-vault-io": {}, "./VaultFiles": {} },
  });
  const source = "<Admonition collapsible />";
  const [tag] = useVaultComponents("test.mdx", source, source).tags;
  const css = tag.document.match(/<style>([^<]+)<\/style>/)[1];
  assert.match(css, /:root\s*\{[^}]*overflow:\s*hidden/);
  assert.match(css, /#content\s*\{[^}]*max-height:\s*1600px/);
  assert.match(css, /#content\s*\{[^}]*overflow:\s*auto/);
});

test("unrelated note updates keep MDX frames mounted and only changed tags reload", async () => {
  // Let React reconcile the real Markdown tree. Record only iframe navigations.
  const loads = [];
  const document = {
    nodeType: 9, addEventListener() {},
    createTextNode: text => ({ nodeType: 3, nodeValue: text }),
    createElement: tag => ({
      nodeType: 1, tagName: tag.toUpperCase(), ownerDocument: document,
      addEventListener() {}, appendChild() {}, removeChild() {}, insertBefore() {}, removeAttribute() {},
      setAttribute(name, value) {
        if (tag === "iframe" && name.toLowerCase() === "srcdoc") loads.push(value);
      },
    }),
  };
  document.defaultView = { document, HTMLIFrameElement: class {} };
  const { KnowledgeMarkdown } = component("../components/KnowledgeMode/KnowledgeMarkdown.tsx", { mocks: {
    "./VaultFiles": { VaultFiles: createContext({ root: "/vault", paths: [] }) },
    "./KnowledgeImage": { ImageDocument: createContext(null) },
    "./VaultComponent": {
      useVaultComponents: (_, source, draft) => componentTags(source, draft),
      VaultComponent: ({ tag }) => createElement("iframe", { srcDoc: tag.source }),
    },
    "../Editor/MarkdownSection": { MarkdownFolds, MarkdownSection },
    "../Panels/PullRequestsPanel/PullRequestMarkdown": { PullRequestMarkdown },
    "@/lib/knowledge-wiki": { aliasIndex: () => new Map(), extractTasks: () => [], splitFrontmatter: () => null },
    "@/lib/knowledge-markdown": { remarkWikiLinks() {}, remarkCallouts() {} },
    "@/lib/knowledge-toc": {}, "@/lib/knowledge-dataview": {},
    "@/lib/paths": { relativeTo: () => "test.mdx" }, "@/lib/cn": { cn: () => "" },
  } });
  const previousWindow = globalThis.window;
  globalThis.window = document.defaultView;
  const root = createRoot(document.createElement("div"));
  const render = (draft, count) => flushSync(() => root.render(createElement(KnowledgeMarkdown, {
    id: "preview", path: "/vault/test.mdx", notes: [], onOpenUrl() {}, draft,
    text: "# Heading\n\n<Counter start={" + count + "} />\n\n- <Badge />\n\n> <Card />",
  })));
  try {
    render("first", 1);
    assert.deepEqual(loads, ["<Counter start={1} />", "<Badge />", "<Card />"]);
    loads.length = 0;
    render("typing elsewhere", 1);
    assert.deepEqual(loads, []);
    render("updated", 2);
    assert.deepEqual(loads, ["<Counter start={2} />"]);
  } finally {
    root.unmount();
    // React reads window.event in the microtasks queued by flushSync.
    await new Promise(resolve => setImmediate(resolve));
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});

test("multiline MDX components render in place and retain their full live edit range", () => {
  const source = `# Business and Career

<Admonition
  type="quote"
  title="Food for thought"
  collapsible
>
  A multiline
  quote.
</Admonition>

After <Badge />`;
  const { markdown, tags } = componentTags(source, source);
  const html = renderToStaticMarkup(createElement(PullRequestMarkdown, {
    id: "mdx", wikiLinks: true, editorSection: MarkdownSection, source: markdown,
    components: { span: ({ node, children }) => {
      const tag = tags[node.properties.dataVaultComponent];
      return tag ? createElement("iframe", { title: tag.name }) : children;
    } },
  }));
  assert.match(html, /data-md-start="3" data-md-end="10"[^>]*><iframe title="Admonition"/);
  assert.match(html, /data-md-start="12"[^>]*>After <iframe title="Badge"/);
  assert.doesNotMatch(html, /data-vault-component/);
});

function render(source, lines = [], offset = 0, continues = false) {
  const value = { id: "test", folded: new Set(lines), offset, continues, toggle() {} };
  return renderToStaticMarkup(createElement(MarkdownFolds.Provider, { value },
    createElement(PullRequestMarkdown, { id: "doc", source, editorSection: MarkdownSection })));
}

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
