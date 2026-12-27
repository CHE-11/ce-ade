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
  const modules = { react: React, "react/jsx-runtime": runtime, "./code-graph-utils": utils,
    "@/components/Combobox": { Combobox: ({children}) => React.createElement("select", null, children) },
    ...imports };
  vm.runInNewContext(outputText, { exports, require: id => modules[id] });
  return exports;
}

test("agent feedback separates status checks, fresh matches and follow-up reads", async () => {
  const { GraphUsage } = await load("GraphUsage.tsx");
  const render = activity => renderToStaticMarkup(React.createElement(GraphUsage, {activity}));
  const hit = {time:1, agent:"Codex", op:"context", fresh:true, count:2, outcome:"success", baseline:100, bytes:60};
  const status = {...hit, op:"status", count:0, baseline:null};
  assert.match(render([]), /No agent calls/);
  assert.match(render([status]), /No agent lookups/);
  const html = render([hit, {...hit, reads:20}, status, {...hit, fresh:false}, {...hit, count:0},
    {...hit, outcome:"unavailable"}, {...hit, outcome:"failed"}, {...hit, outcome:"cancelled"}]);
  assert.match(html, /2 of 7 lookups returned fresh matches/);
  assert.match(html, /1 followed by a matching source read/);
  assert.match(html, /30.0% smaller/);
  for (const reason of ["empty", "stale", "unavailable", "failed", "cancelled"]) {
    assert.ok(html.includes("1 " + reason), reason);
  }
  assert.match(html, /Codex/);
  assert.match(render([{...hit, reads:60}]), /20.0% larger/);
  assert.doesNotMatch(render([{...hit, baseline:null}]), /smaller|larger/);
});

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
    "./CodeGraphActivity": await load("CodeGraphActivity.tsx", {
      "./GraphUsage": await load("GraphUsage.tsx"),
      "./GraphWindow": {GraphWindow: () => null},
    }),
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
  tab = "Agent activity";
  state = "failed";
  assert.match(render(), /Loading agent activity/);
  reply = {unavailable:true};
  assert.match(render(), /Agent activity unavailable/);
  reply = {activity:[{time:1, agent:"Codex", op:"context", outcome:"unavailable", bytes:0}]};
  assert.match(render(), /1 unavailable/);
  tab = "Graph";
  state = "ready";
  reply = {unavailable:true};
  assert.match(render(), /Open Search/);
  reply = {generation:1,items:[{name:"restored",path:"src/a.ts",id:"a",line:1}]};
  const recovered = render();
  assert.match(recovered, /restored/);
  assert.doesNotMatch(recovered, /Open Search|unavailable/);
});
