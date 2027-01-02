import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import ts from "../../node_modules/typescript/lib/typescript.js";

async function load(fileName, imports, globals = {}, extra = "") {
  const source = await readFile(new URL(fileName, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source + extra, {
    fileName,
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  vm.runInNewContext(outputText, { exports, require: key => imports[key], ...globals });
  return exports;
}

test("pointer drops preserve Explorer selections and single search attachments", async () => {
  const window = Object.assign(new EventTarget(), { setTimeout });
  class Element extends EventTarget {
    closest(selector) {
      if (selector === "[data-search-panel]") return { dataset: { searchPanel: "search" } };
      if (selector === "[data-agent-composer]") return this;
      if (selector.includes("button")) return this.button;
      return null;
    }
    setPointerCapture() {}
  }
  const composer = Object.assign(new Element(), { id: "composer" });
  const drops = [];
  composer.addEventListener("ce-ade-attach-path", event => drops.push(event.detail));
  const document = {
    body: { classList: { add() {}, remove() {} } },
    elementFromPoint: () => composer,
    getElementById: id => id === composer.id ? composer : null,
  };
  const opened = [];
  const drag = await load("./path-drag.ts", {
    "./paths": { filePath: (root, path) => root + "/" + path },
    "./stores/editor": { useEditor: { getState: () => ({ project: "B", openFile: (path, { group }) => opened.push([path, group]) }) } },
  }, { window, document, Element, HTMLElement: Element, CustomEvent });
  const { SearchFile } = await load("../components/Panels/SearchPanel/SearchPanel.tsx", {
    react: await import("react"),
    "react/jsx-runtime": await import("react/jsx-runtime"),
    "lucide-react": await import("lucide-react"),
    "../../../lib/path-drag": drag,
    "../../../lib/tree": { domId: (prefix, key) => prefix + key },
    "../../../lib/paths": { dirName: () => "src", fileName: () => "example.ts" },
    "../../../lib/cn": { cn: () => "" },
  }, {}, "\nexport { SearchFile };");
  const path = "src/example.ts";
  const file = { key: path, path, project: "A", hits: [{ line: 1, column: 1, preview: "test", ranges: [[0, 4]] }] };
  const [header, [match]] = SearchFile({ file, header: true, first: 0, last: 1, depth: 0, indent: "" }).props.children;
  function gesture(row, button, distance = 40) {
    const currentTarget = new Element();
    const target = Object.assign(new Element(), { button: button ? currentTarget : new Element() });
    const point = { pointerId: 1, clientX: 0, clientY: 0 };
    row.props.onPointerDown({ ...point, button: 0, currentTarget, target });
    window.dispatchEvent(Object.assign(new Event("pointermove"), point, { clientX: distance }));
    window.dispatchEvent(Object.assign(new Event("pointerup"), point, { clientX: distance }));
  }
  gesture(header, false);
  gesture(match, true, 2);
  assert.equal(drops.length, 0);
  gesture(header, true);
  gesture(match, true);
  const expected = { project: "A", path, relativePath: path, folder: false };
  assert.deepEqual(drops.map(item => ({ ...item })), [expected, expected]);

  const agentItems = [expected, { project: "B", path: "docs", folder: true }];
  gesture({ props: { onPointerDown: event => drag.startPathDrag(event, {
    ...expected, agentItems, panelId: "explorer", label: "2 items",
  }) } }, true);
  assert.equal(drops.length, 3);
  assert.deepEqual(drops[2], agentItems);

  composer.closest = selector => selector === "[data-ai-chat-composer]" ? composer : null;
  gesture({ props: { onPointerDown: event => drag.startPathDrag(event, {
    ...expected, agentItems, panelId: "explorer", label: "2 items",
  }) } }, true);
  assert.equal(drops.length, 4);
  assert.deepEqual(drops[3], agentItems);

  const strip = new Element();
  strip.dataset = { tabStrip: "g2" };
  strip.closest = selector => selector === "#editor-area" || selector.includes("data-tab-strip") ? strip : null;
  document.elementFromPoint = () => strip;
  gesture({ props: { onPointerDown: event => drag.startPathDrag(event, {
    ...expected, agentItems, panelId: "explorer", label: "2 items",
  }) } }, true);
  assert.deepEqual(opened, [["A/src/example.ts", "g2"]]);
  assert.equal(drops.length, 4);

  const markdown = new Element();
  markdown.dataset = {};
  markdown.closest = selector => selector === "[data-markdown-drop]" ? markdown : strip.closest(selector);
  document.elementFromPoint = () => markdown;
  const references = [];
  const detach = drag.registerMarkdownDrop(markdown, ({ paths, x, y }) => references.push([[...paths], x, y]));
  const files = [...agentItems, { project: "B", path: "cat.png", folder: false }];
  gesture({ props: { onPointerDown: event => drag.startPathDrag(event, {
    ...expected, agentItems: files, panelId: "explorer", label: "3 items",
  }) } }, true);
  assert.deepEqual(references, [[["A/src/example.ts", "B/cat.png"], 40, 0]]);
  assert.equal(opened.length, 1);
  detach();
  gesture(header, true);
  assert.equal(references.length, 1);
  assert.equal(opened.length, 2);
});

test("queue paste diverts large text and preserves small edits, native files and screenshots", async () => {
  let paths = ["C:/docs/readme.md"];
  const { pastedFiles } = await load("../components/Agent/AgentQueue.tsx", {
    react: await import("react"),
    "../../lib/agent-context": await import("./agent-context.ts"),
    "../../lib/agent-media": await load("./agent-media.ts", {}),
    "../../lib/composer-transfer": { pastedDraft: () => null },
    "../../lib/git-client": { clipboardFilePaths: async () => paths },
  }, {}, "\nexport { pastedFiles };");
  const plain = text => ({ files: [], items: [], types: ["text/plain"], getData: () => text });
  assert.equal(pastedFiles(plain("hello"), "p"), null);
  const log = "line\n".repeat(2000);
  assert.equal((await pastedFiles(plain(log), "p"))[0].pastedText, log);
  const data = { files: [new File(["doc"], "readme.md")], items: [], types: ["Files"] };
  assert.deepEqual(await pastedFiles(data, "p"), paths);
  paths = [];
  const image = new File(["pixels"], "image.png", { type: "image/png" });
  const result = await pastedFiles({ ...data, files: [image], items: [{ kind: "file", getAsFile: () => image }] }, "p");
  assert.equal(result.length, 1);
  assert.equal(result[0], image);
});

test("desktop, webview and Explorer file drops target the hit queue row only once", async () => {
  let nativeDrop, fallback, highlighted;
  const listeners = {}, drops = [];
  class Element {
    closest(selector) { return selector.split(/,\s*/).includes("[data-queue-turn]") ? this : null; }
    hasAttribute(name) { return name === "data-queue-turn"; }
  }
  const row = Object.assign(new Element(), { id: "row", dataset: { queueTurn: "b" } });
  const root = {
    contains: hit => hit === row,
    addEventListener: (name, fn, capture) => { if (capture) listeners[name] = fn; },
  };
  const { useAgentComposerAttachments } = await load("../components/Agent/useAgentComposerAttachments.ts", {
    react: { useEffect: fn => fn(), useRef: current => ({ current }), useState: () => [null, id => { highlighted = id; }] },
    "@tauri-apps/api/webview": { getCurrentWebview: () => ({ onDragDropEvent: async fn => { nativeDrop = fn; } }) },
    "../../lib/agent-context": await import("./agent-context.ts"),
    "../../lib/agent-media": await load("./agent-media.ts", {}),
    "../../lib/stores/agents": { useAgents: { getState: () => ({ attachQueued: (...args) => drops.push(args) }) } },
    "../../lib/workbench-client": { foldersPresent: async () => [false] },
    "../../lib/workbench-drag": { isPathDrag: () => false },
  }, {
    Element, window: { devicePixelRatio: 2, setTimeout: fn => { fallback = fn; } },
    document: { getElementById: () => root, elementFromPoint: (x,y) => x === 15 && y === 20 ? row : null },
  });
  const target = {agent: "codex", session: "chat"};
  const hook = useAgentComposerAttachments({rootId: "composer", project: "p", target, visible: true,
    multiProject: false, inputRef: {current: {}}, insertPaths: () => assert.fail("changed main draft")});
  const position = { x: 30, y: 40 };
  nativeDrop({payload: {type: "over", position}});
  assert.equal(highlighted, row.id);
  hook.onDrop({target: row, preventDefault() {}, dataTransfer: {types: ["Files"], files: [new File(["doc"], "file.txt")]}});
  nativeDrop({payload: {type: "drop", position, paths: ["C:/file.txt"]}});
  fallback();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(highlighted, null);
  listeners["ce-ade-attach-path"]({target: row, detail: {path: "src/app.ts", folder: false}});
  assert.deepEqual(drops.map(([id, files, chat]) => [id, files[0].path, chat]), [
    ["b", "C:/file.txt", target], ["b", "src/app.ts", target],
  ]);
});
