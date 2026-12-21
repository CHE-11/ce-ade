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
  const drag = await load("./path-drag.ts", {}, { window, document, Element, HTMLElement: Element, CustomEvent });
  const { SearchFile } = await load("../components/SidePanels/SearchPanel/SearchPanel.tsx", {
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
});
