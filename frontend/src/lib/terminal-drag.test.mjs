import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { create } from "zustand";
import ts from "../../node_modules/typescript/lib/typescript.js";

async function loadTs(file, imports = {}) {
  const source = await readFile(new URL(file, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  vm.runInNewContext(outputText, {
    exports,
    require: (key) => imports[key] ?? {},
  });
  return exports;
}

test("project terminal status follows startup, readiness and exit", async () => {
  const { useTerminals, terminalStatus } = await loadTs("./stores/terminals.ts", { zustand: { create } });
  useTerminals.setState({ terminals: [{ key: "task", id: 0 }] });
  const status = () => terminalStatus(useTerminals.getState().terminals[0]);
  const { opened, ready, exited } = useTerminals.getState();
  assert.equal(status(), "Starting");
  opened("task", 1, "shell");
  assert.equal(status(), "Running");
  ready("task");
  assert.equal(status(), "Ready");
  exited("task", 0);
  assert.equal(status(), "Exited");
  exited("task", 2);
  assert.equal(status(), "Failed (2)");
});

test("project tree terminal visibility can override legacy agents only mode", async () => {
  let saved = {};
  const { readProjectsTreeView, writeProjectsTreeView } = await loadTs(
    "../components/SidePanels/ProjectsPanel/projects-tree-view.ts",
    { "../../../lib/workspace-state": { readState: () => saved, writeState: (_, value) => { saved = value; } } },
  );
  assert.equal(readProjectsTreeView().hideTerminals, false);
  saved = { agentsOnly: true };
  assert.equal(readProjectsTreeView().hideTerminals, true);
  writeProjectsTreeView({ ...readProjectsTreeView(), hideTerminals: false });
  assert.equal(readProjectsTreeView().agentsOnly, true);
  assert.equal(readProjectsTreeView().hideTerminals, false);
});

test("sidebar drops reorder panes and move intact splits without changing the active terminal", async () => {
  const { useTerminals } = await loadTs("./stores/terminals.ts", { zustand: { create } });
  const terminals = ["a", "b", "c", "d", "e"].map((key) => ({
    key, group: key === "c" ? "b" : key, project: key === "e" ? "other" : "repo",
  }));
  useTerminals.setState({ terminals, active: { repo: "c" } });
  const { reorder } = useTerminals.getState();
  const order = () => useTerminals.getState().terminals.map((tab) => tab.key).join("");
  reorder("c", "b", false);
  assert.equal(order(), "acbde");
  reorder("b", "d", true);
  assert.equal(order(), "adcbe");
  reorder("a", "c", true);
  assert.equal(order(), "dcbae");
  reorder("a", "e", true);
  assert.equal(order(), "dcbae");
  assert.equal(useTerminals.getState().active.repo, "c");
});

test("dropTerminalToEditor moves terminal to editor tab strip, split pane, and respects tab limit", async () => {
  const terminals = [
    { key: "term-a", cwd: "C:/repo", program: "pwsh", title: "Build", shell: "pwsh.exe", exited: false },
    { key: "term-b", cwd: "C:/repo/sub", program: "", title: "sub", shell: "bash", exited: true },
  ];
  const calls = [];
  let nextLimit = false;
  const editorState = {
    activeGroup: "g1",
    groups: [{ id: "g1", tabs: ["file:a@g1"], active: "file:a@g1" }],
    tabs: {},
    openTerminal(cwd, options) {
      calls.push(["openTerminal", cwd, options]);
      if (nextLimit) return "";
      const key = "t0123456789abcdef";
      const id = `terminal:${key}@${options.group}`;
      this.tabs[id] = { kind: "terminal", id, key, cwd, title: options.title, shell: options.shellName ?? "", program: options.shell ?? "", exited: Boolean(options.exited) };
      return id;
    },
    splitWith(groupId, direction, tabId) {
      calls.push(["splitWith", groupId, direction, tabId]);
      return "g2";
    },
  };
  const terminalsState = {
    terminals,
    remove(key) {
      calls.push(["remove", key]);
    },
  };
  const handoffs = [];

  const dragMod = await loadTs("./terminal-drag.ts", {
    react: { useSyncExternalStore: () => null },
    "./stores/editor": { MAX_GROUPS: 4, useEditor: { getState: () => editorState } },
    "./stores/terminals": { useTerminals: { getState: () => terminalsState } },
    "./terminal-session": {
      handoffTerminalSession(fromKey, toKey) {
        handoffs.push([fromKey, toKey]);
        return true;
      },
    },
  });

  // Drop onto tab strip at index 1.
  const stripResult = dragMod.dropTerminalToEditor("term-a", { groupId: "g1", zone: null, tabGroupId: "g1", dropIndex: 1 });
  assert.equal(stripResult.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(handoffs)), [["term-a", "t0123456789abcdef"]]);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    ["openTerminal", "C:/repo", { group: "g1", index: 1, shell: "pwsh", title: "Build", shellName: "pwsh.exe", exited: false }],
    ["remove", "term-a"],
  ]);

  // Drop onto right split zone.
  calls.length = 0;
  handoffs.length = 0;
  const splitResult = dragMod.dropTerminalToEditor("term-b", { groupId: "g1", zone: "right", tabGroupId: null, dropIndex: null });
  assert.equal(splitResult.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(handoffs)), [["term-b", "t0123456789abcdef"]]);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    ["openTerminal", "C:/repo/sub", { group: "g1", shell: "", title: "sub", shellName: "bash", exited: true }],
    ["splitWith", "g1", "right", "terminal:t0123456789abcdef@g1"],
    ["remove", "term-b"],
  ]);

  // Refused when openTerminal hits limit: must not handoff or remove from panel.
  calls.length = 0;
  handoffs.length = 0;
  nextLimit = true;
  const limitResult = dragMod.dropTerminalToEditor("term-a", { groupId: "g1", zone: "center", tabGroupId: null, dropIndex: null });
  assert.equal(limitResult.ok, false);
  assert.ok(limitResult.error);
  assert.deepEqual(JSON.parse(JSON.stringify(handoffs)), []);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    ["openTerminal", "C:/repo", { group: "g1", shell: "pwsh", title: "Build", shellName: "pwsh.exe", exited: false }],
  ]);
});

test("terminal drag store notifies subscribers and clears cleanly", async () => {
  const dragMod = await loadTs("./terminal-drag.ts", {
    react: { useSyncExternalStore: (_sub, snap) => snap() },
    "./stores/editor": { MAX_GROUPS: 4, useEditor: { getState: () => ({}) } },
    "./stores/terminals": { useTerminals: { getState: () => ({ terminals: [] }) } },
    "./terminal-session": { handoffTerminalSession: () => false },
  });

  assert.equal(dragMod.getTerminalDrag(), null);
  assert.equal(dragMod.useTerminalDragActive(true), false);
  assert.equal(dragMod.useTerminalBodyZone("g1"), null);
  assert.equal(dragMod.useTerminalStripDropIndex("g1"), null);

  dragMod.setTerminalDrag({
    key: "term-1",
    title: "Terminal",
    x: 100,
    y: 200,
    target: null,
    editor: { groupId: "g1", zone: "left", tabGroupId: null, dropIndex: null },
  });
  assert.equal(dragMod.useTerminalDragActive(true), true);
  assert.equal(dragMod.useTerminalDragActive(false), false);
  assert.equal(dragMod.useTerminalBodyZone("g1"), "left");
  assert.equal(dragMod.useTerminalBodyZone("g2"), null);
  assert.equal(dragMod.useTerminalStripDropIndex("g1"), null);

  dragMod.setTerminalDrag({
    key: "term-1",
    title: "Terminal",
    x: 100,
    y: 50,
    target: null,
    editor: { groupId: "g1", zone: null, tabGroupId: "g1", dropIndex: 2 },
  });
  assert.equal(dragMod.useTerminalBodyZone("g1"), null);
  assert.equal(dragMod.useTerminalStripDropIndex("g1"), 2);

  dragMod.setTerminalDrag(null);
  assert.equal(dragMod.getTerminalDrag(), null);
});
