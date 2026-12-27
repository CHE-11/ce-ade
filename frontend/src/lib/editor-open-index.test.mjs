import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { createStore } from "zustand/vanilla";

async function editorStore(workspace) {
  const source = await readFile(new URL("./stores/editor.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const saved = new Map(workspace ? [["editor:fixture", workspace]] : []);
  const imports = {
    zustand: { create: createStore },
    "../paths": { projectKey: (path) => path, sameProject: (a, b) => a === b, fileName: (path) => path },
    "../runtime/resource-subscriptions": { resourceSubscriptions: () => () => {} },
    "../workspace-state": {
      beforeWorkspaceFlush() {},
      async flushWorkspaceState() {},
      readState: (key, fallback) => saved.get(key) ?? fallback,
      writeState: (key, value) => saved.set(key, value),
    },
    "../monaco/view-state": { dropViewState() {}, moveViewState() {} },
    "../interaction-metrics": { beginInteraction() {} },
    "./layout": { isEditorTool: () => false, TOOL_LABELS: {} },
    "../browser-address": {
      BROWSER_TAB_LIMIT: 8,
      browserAddress: (url) => url,
      clampBrowserZoom: (zoom) => zoom,
      newBrowserKey: () => "b1",
    },
    "../terminal-session": { handoffTerminalSession() {} },
    "../agent-plan": { planFileName: (agent, session) => `${agent}-${session}.md` },
    "../editor-group-order": { visualGroupIds: (tree) => tree },
    "../sidekick-navigation": { migrateViewTab: (tab) => tab },
    "../skills-library": { migrateSkillTab: (tab) => tab },
  };
  const exports = {};
  vm.runInNewContext(outputText, {
    exports,
    require: (key) => imports[key],
    URL,
    crypto: webcrypto,
    window: { setTimeout: () => 1, clearTimeout() {} },
  });
  const state = exports.useEditor.getState;
  state().setProject("fixture");
  return Object.assign(() => state(), { listed: exports.listedTabs });
}

function agentSessions(state) {
  const group = state().groups[0];
  return group.tabs.map((id) => state().tabs[id]).filter((tab) => tab?.kind === "agent").map((tab) => tab.session);
}

test("openAgent inserts a new chat at the requested tab index", async () => {
  const state = await editorStore();
  state().openAgent("claude", "c0");
  state().openAgent("claude", "c3");
  state().openAgent("claude", "c1", { index: 1 });
  assert.deepEqual([...agentSessions(state)], ["c0", "c1", "c3"]);
});

test("openAgent still focuses an already open chat without moving it", async () => {
  const state = await editorStore();
  state().openAgent("claude", "c0");
  state().openAgent("claude", "c3");
  state().openAgent("claude", "c0", { index: 1 });
  assert.deepEqual([...agentSessions(state)], ["c0", "c3"]);
  assert.equal(state().tabs[state().groups[0].active].session, "c0");
});

test("retired Dashboard tabs are skipped while restoring files and active groups", async () => {
  const dashboard = { kind: "dashboard" };
  const state = await editorStore({ groups: [
    { id: "g1", tabs: [{ kind: "file", path: "a.ts" }, dashboard], active: 1 },
    { id: "g2", tabs: [dashboard, { kind: "file", path: "b.ts" }], active: 1 },
  ] });
  const tabs = Object.values(state().tabs);
  assert.equal(tabs.some((tab) => tab.kind === "dashboard"), false);
  assert.deepEqual(Array.from(state().groups, (group) => state().tabs[group.active].path), ["a.ts", "b.ts"]);
  assert.deepEqual(Array.from(state.listed("fixture"), (tab) => tab.kind), ["file", "file"]);
});
