import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import * as configuration from "./configuration.ts";
import { cn } from "../cn.ts";

const require = createRequire(import.meta.url);
const info = {
  id: "example/demo", source: "https://github.com/example/demo", revision: "abc123",
  skills: ["skills/test"], detected: [], manifests: [],
};
const local = { ...info, id: "local/demo", source: "local:" };
const items = [info, local].map(info => ({
  current: { info, selected: info.skills, installed: 1 },
  config: { overrides: {}, memory: {}, endpoints: {}, enabled: false, serverName: "" },
}));
const mocks = {
  "../../../lib/cn": { cn },
  "../../../lib/plugins/configuration": configuration,
  "../../../lib/stores/agents": { useAgents: select => select({ active: { agent: "codex" } }) },
  "../../../lib/stores/settings": { useSettings: select => select({ agents: { customAgents: [], mcpServers: [] } }) },
  "../../../lib/stores/plugins": { usePlugins: (select = state => state) => select({ items }) },
  "@/components/Combobox": { Combobox: () => null },
  "@tauri-apps/plugin-dialog": {},
  "../../../lib/git-client": {},
  "./PluginServices": {},
  "./PluginRetention": {},
};

function load(name) {
  const source = readFileSync(new URL("../../components/Panels/SkillsAndPlugingsPanel/" + name + ".tsx", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports = {};
  vm.runInNewContext(outputText, { exports, require: id => mocks[id] ?? require(id) });
  mocks["./" + name] = exports;
  return exports[name];
}

const List = load("PluginListPanelView");
load("PluginManifests");
const Details = load("PluginDetailsPanelView");
const sid = id => id;

test("both plugin lists offer a folder picker and no link or remote update controls", () => {
  for (const alone of [true, false]) {
    const html = renderToStaticMarkup(createElement(List, { sid, alone, searchTerm: "" }));
    assert.match(html, /Choose local plugin folder/);
    assert.match(html, /example\/demo/);
    assert.doesNotMatch(html, /<form|Plugin URL|GitHub|skills\.sh|Check for remote plugin updates/i);
  }
});

test("legacy plugins remain configurable and only a chosen folder can be installed", () => {
  const render = preview => renderToStaticMarkup(createElement(Details, { sid, preview, project: null }));
  const legacy = render(info);
  assert.match(legacy, /Enable by default/);
  assert.match(legacy, /Uninstall/);
  assert.doesNotMatch(legacy, /Review latest revision|Apply reviewed version|id="plugins-install"/);
  assert.match(render(local), /Choose folder to review changes/);
  assert.doesNotMatch(render(local), /id="plugins-install"/);
  assert.match(render({ ...local, source: "local:/demo" }), /Apply reviewed version/);
  assert.match(render({ ...local, id: "local/new", source: "local:/new" }), /Install disabled/);
});
