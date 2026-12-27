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

test("openDashboard opens one Dashboard tab, then focuses it from another tab or group", async () => {
  const state = await editorStore();
  const id = state().openDashboard();
  assert.equal(state().tabs[id].kind, "dashboard");
  state().openFile("a.ts");
  assert.equal(state().openDashboard(), id);
  assert.equal(state().groups[0].active, id);

  // A Projects tab is the tree, so it does not count as the Dashboard.
  state().closeTabs([state().openView("projects")]);
  state().openView("projects");
  assert.equal(state().openDashboard(), id);

  state().splitWith(state().groups[0].id, "right", state().openFile("b.ts"));
  assert.notEqual(state().activeGroup, state().groups.find((group) => group.tabs.includes(id)).id);
  assert.equal(state().openDashboard(), id);
  assert.equal(state().activeGroup, state().groups.find((group) => group.tabs.includes(id)).id);

  // Splitting moves the tab instead of copying it.
  state().openDashboard();
  state().splitRight();
  const open = () => Object.values(state().tabs).filter((tab) => tab.kind === "dashboard");
  assert.equal(open().length, 1);

  state().closeTabs([open()[0].id]);
  assert.equal(open().length, 0);
  state().openDashboard();
  assert.equal(open().length, 1);
});

test("a saved workspace restores one Dashboard tab and leaves it out of the project tree", async () => {
  const dashboard = { kind: "dashboard" };
  const state = await editorStore({ groups: [
    { id: "g1", tabs: [{ kind: "file", path: "a.ts" }, dashboard], active: 1 },
    { id: "g2", tabs: [dashboard, { kind: "file", path: "b.ts" }], active: 1 },
  ] });
  const tabs = Object.values(state().tabs);
  assert.equal(tabs.filter((tab) => tab.kind === "dashboard").length, 1);
  assert.equal(state().tabs[state().groups[0].active].kind, "dashboard");
  assert.deepEqual(Array.from(state.listed("fixture"), (tab) => tab.kind), ["file", "file"]);
});
