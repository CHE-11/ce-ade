import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import * as React from "react";
import * as runtime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "../../node_modules/typescript/lib/typescript.js";
import * as utils from "../components/Panels/CodeGraphPanel/code-graph-utils.ts";

async function load(file, imports = {}) {
  const source = await readFile(new URL("../components/Panels/CodeGraphPanel/" + file, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports = {};
  const modules = { react: React, "react/jsx-runtime": runtime, "./code-graph-utils": utils, ...imports };
  vm.runInNewContext(outputText, { exports, require: id => modules[id] });
  return exports;
}

test("switching projects and panel instances restores only the matching investigation", async () => {
  const { CodeGraphPanel } = await load("CodeGraphPanel.tsx", {
    "./CodeGraphPanelView": { CodeGraphPanelView: () => null },
  });
  const { useCodeGraphView } = await load("useCodeGraphView.ts", {
    react: { useState(init) {
      let value = init();
      return [value, update => { value = update(value); }];
    } },
  });
  function mount(project, instance = "sidebar") {
    const panel = CodeGraphPanel({project, instance});
    assert.equal(panel.key, panel.props.scope);
    return useCodeGraphView(panel.props.scope);
  }
  const node = {id:"same",path:"src/index.ts"};
  mount("A").select({...node, name:"alpha"});
  mount("A").update({term:"draft",zoom:2,confidence:"exact"});
  assert.equal(mount("B").v.history.length, 0);
  mount("B").select({...node, name:"beta"});
  assert.equal(mount("A","editor").v.term, "");
  const restored = mount("A").v;
  assert.equal(restored.history[restored.cursor].name, "alpha");
  assert.equal(restored.term, "draft");
  assert.equal(restored.zoom, 2);
  assert.equal(restored.confidence, "exact");
  assert.equal(mount("B").v.history[0].name, "beta");
});

test("ordinary search stays reachable during graph failure and disappears after recovery", async () => {
  const { initial } = await load("useCodeGraphView.ts");
  let state, tab, reply;
  const actions = [];
  const { CodeGraphPanelView } = await load("CodeGraphPanelView.tsx", {
    "./useCodeGraph": {
      useStatus: () => ({status: state && {state, generation:1}, error:!state}),
      useQuery: (_, request) => request ? reply : undefined,
    },
    "./useCodeGraphView": {useCodeGraphView: () => ({v:{...initial,tab}})},
    "./useNeighborhood": {useNeighborhood: () => ({})},
    "./CodeGraphToolbar": await load("CodeGraphToolbar.tsx"),
    "./CodeGraphIndex": await load("CodeGraphIndex.tsx"),
    "@/lib/stores/editor": {useEditor: () => null},
    "@/lib/stores/layout": {useLayout: {getState: () => ({showTool: tool => actions.push(tool)})}},
    "react/jsx-runtime": {...runtime, jsx(type, props, key) {
      if (type === "button" && props.children === "Open Search") actions.push(props.onClick);
      return runtime.jsx(type, props, key);
    }},
  });
  function render() {
    actions.length = 0;
    return renderToStaticMarkup(React.createElement(CodeGraphPanelView, {project:"A",instance:"editor",scope:"A"}));
  }
  for (tab of ["Graph","Index"]) {
    for (state of [undefined,"disabled","failed","stale"]) {
      assert.match(render(), /Open Search/, tab + " " + state);
      actions.shift()();
      assert.deepEqual(actions, ["search"]);
    }
  }
  tab = "Graph";
  state = "ready";
  reply = {unavailable:true};
  assert.match(render(), /Open Search/);
  reply = {generation:1,items:[{name:"restored",path:"src/a.ts",id:"a",line:1}]};
  const recovered = render();
  assert.match(recovered, /restored/);
  assert.doesNotMatch(recovered, /Open Search|unavailable/);
});
