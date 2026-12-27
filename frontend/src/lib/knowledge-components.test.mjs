import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { registerHooks } from "node:module";
import test from "node:test";
import vm from "node:vm";
import React from "react";
import * as jsx from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { componentTags, compileComponent } from "./knowledge-mdx.ts";

const hooks = registerHooks({
  resolve(name, context, next) {
    return next(name === "./knowledge-wiki" ? name + ".ts" : name, context);
  },
});
const { wikiQuery, wikiFiles, wikiMatches } = await import("./knowledge-completion.ts");
hooks.deregister();

test("bracket search preserves surrounding text, aliases and auto-inserted closers", () => {
  const accept = (source, caret) => {
    const match = wikiQuery(source, caret);
    return source.slice(0, match.start) + "Plan" + match.suffix + source.slice(match.end);
  };
  assert.equal(accept("A [[ after", 4), "A [[Plan]] after");
  assert.equal(accept("[[p]]", 3), "[[Plan]]");
  assert.equal(accept("[[p|name]]", 3), "[[Plan|name]]");
  assert.equal(accept("![[p#Heading]]", 4), "![[Plan#Heading]]");
  for (const value of ["[", "[[a]]", "[[a|", "[[a\nb", "\\[[", "`[[code"]) assert.equal(wikiQuery(value, value.length), null);
});

test("the picker searches filenames, aliases, frontmatter titles and attachment paths", () => {
  const items = wikiFiles([
    { title: "Today's work", path: "A/Plan.md", aliases: ["Tasks"] },
    { title: "Plan", path: "B/Plan.md", aliases: [] },
    { title: "Welcome", path: "Docs/Start.mdx", aliases: [] },
  ], ["Assets/Photo.png"]);
  assert.equal(wikiMatches(items, "tasks")[0].target, "A/Plan.md");
  assert.equal(wikiMatches(items, "today")[0].path, "A/Plan.md");
  assert.equal(wikiMatches(items, "start")[0].target, "Start");
  assert.equal(wikiMatches(items, "assets photo")[0].target, "Assets/Photo.png");
  assert.equal(wikiMatches(items, "plan").length, 2);
  assert.equal(wikiMatches(items, "missing").length, 0);
});

const files = new Map([
  ["Card.mdx", "## {props.title}\n\n{props.children}"],
  ["Counter.tsx", "import { useState } from 'react'; export default function Counter({start}: {start:number}) { const [n, setN] = useState(start); return <button onClick={() => setN(n+1)}>{n}</button>; }"],
  ["Badge.jsx", "export default ({children}) => <strong>{children}</strong>"],
]);

// Render only the static fixtures above, independently of the app and Tauri.
function render(source, draft = source) {
  const { tags } = componentTags(source, draft);
  const { modules, names } = compileComponent(tags[0], files);
  function load(name) {
    const exports = {};
    const require = id => id === "react" ? React : id === "react/jsx-runtime" ? jsx : load(names[id]);
    vm.runInNewContext(modules[name], { exports, require, React });
    return exports;
  }
  const components = Object.fromEntries(Object.entries(names).filter(([key]) => /^[A-Z]/.test(key)).map(([key, path]) => [key, load(path).default]));
  return renderToStaticMarkup(React.createElement(load("entry").default, { components }));
}

test("the Vite plugin provides a standalone offline React runtime for the frame", async () => {
  const { loadConfigFromFile } = await import("vite");
  const config = await loadConfigFromFile({ command: "serve", mode: "development" }, fileURLToPath(new URL("../../vite.config.ts", import.meta.url)));
  const plugin = config.config.plugins.find(item => item.name === "knowledge-component-runtime");
  const id = plugin.resolveId("virtual:knowledge-runtime");
  assert.ok(id.startsWith("\0"));
  const code = await plugin.load.call({ addWatchFile() {} }, id);
  const runtime = JSON.parse(code.slice("export default ".length));
  assert.match(runtime, /knowledge-component-height/);
  assert.doesNotThrow(() => new vm.Script(runtime));
});

test("direct MDX tags accept props and Markdown children", () => {
  const html = render('<Card title="Plan">**Hello**</Card>');
  assert.match(html, /<h2>Plan<\/h2>/);
  assert.match(html, /<strong>Hello<\/strong>/);
});

test("JSX, typed React hooks and explicit aliases work across live preview fragments", () => {
  const draft = "import Count from 'components/Counter'\n\n<Count start={3} />";
  assert.match(render("<Count start={3} />", draft), /<button>3<\/button>/);
  assert.match(render("<Badge>Live</Badge>"), /<strong>Live<\/strong>/);
});

test("component parsing leaves code examples intact and keeps source lines", () => {
  const source = "import Box from 'components/Card.mdx'\n\n```mdx\n<Card />\n```\n\n<Box>\nHello\n</Box>\n\n[[Next]]";
  const { tags, markdown } = componentTags(source, source);
  assert.equal(tags.length, 1);
  assert.match(markdown, /<Card \/>/);
  assert.equal(markdown.split("\n").length, source.split("\n").length);
  assert.ok(markdown.endsWith("[[Next]]"));
  assert.throws(() => render("<Unknown />"), /Missing Unknown/);
  assert.throws(() => render("import Bad from 'components/..\/secret'\n\n<Bad />"), /Unsupported component import/);
});
