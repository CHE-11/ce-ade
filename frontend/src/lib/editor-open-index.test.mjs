import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { createStore } from "zustand/vanilla";

async function load(name, imports = {}) {
  const source = await readFile(new URL(`./${name}.ts`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  vm.runInNewContext(outputText, {
    exports,
    require: (key) => imports[key],
    URL,
    crypto: webcrypto,
    window: { setTimeout: () => 1, clearTimeout() {} },
  });
  return exports;
}

const paths = await load("paths", { "./tree": await load("tree") });

async function editorStore(workspace, project = "fixture", members = [], terminalImports = {}) {
  const saved = new Map(workspace ? [["editor:" + project, workspace]] : []);
  const imports = {
    zustand: { create: createStore },
    "./projects": {
      editorPathForFile(root, path) {
        return paths.relativeTo(root, path) ?? (members.some(member => paths.relativeTo(member, path) !== null) ? path : null);
      },
    },
    "../paths": paths,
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
    ...terminalImports,
    "../agent-plan": { planFileName: (agent, session) => `${agent}-${session}.md` },
    "../editor-group-order": { visualGroupIds: (tree) => tree },
    "../sidekick-navigation": { migrateViewTab: (tab) => tab },
    "../skills-library": { migrateSkillTab: (tab) => tab },
  };
  const exports = await load("stores/editor", imports);
  const state = exports.useEditor.getState;
  state().setProject(project);
  return Object.assign(() => state(), {
    listed: exports.listedTabs, saved: () => saved.get("editor:" + project),
    closeTerminals: exports.closeProjectTerminals,
  });
}

test("API chats reuse their tab across splits and stay outside project and agent history", async () => {
  const state = await editorStore(null, null);
  const key = "chat-one";
  state().openApiChat(key, "First");
  state().setProject("/repo");
  const chat = () => Object.values(state().tabs).find(tab => tab.kind === "apiChat");
  assert.equal(chat().title, "First");
  state().openFile("main.ts");
  const other = state().splitRight();
  const id = chat().id;
  assert.equal(state().openApiChat(key, "First"), id);
  assert.notEqual(state().activeGroup, other);
  assert.equal(Object.values(state().tabs).filter(t => t.kind === "apiChat").length, 1);
  assert.ok(state.listed("/repo").every(tab => tab.kind !== "apiChat"));
  state().setProject("/other");
  assert.equal(chat().key, key);
  state().closeTabs([chat().id]);
  state().setProject("/repo");
  assert.equal(chat(), undefined);
});

test("New Chat replaces a pinned API chat in place while a new tab leaves it open", async () => {
  const state = await editorStore();
  const first = state().openApiChat("one", "First");
  state().pinTab(first, true);
  const second = state().openApiChat("two", "Second");
  const group = state().activeGroup;
  const file = state().openFile("main.ts");
  state().splitRight();
  state().activate(first, group);
  const canClose = () => false;
  const fresh = state().openApiChat("fresh", "New chat", canClose, "one");
  assert.equal(state().activeGroup, group);
  const current = state().groups.find(item => item.id === group);
  assert.equal(current.active, fresh);
  assert.deepEqual([...current.tabs], [fresh, second, file]);
  assert.equal(state().tabs[first], undefined);
  assert.equal(state().tabs[fresh].pinned, true);
  assert.equal(state().tabs[fresh].canClose, canClose);
  const extra = state().openApiChat("extra", "New chat");
  assert.equal(state().tabs[fresh].key, "fresh");
  assert.equal(state().tabs[extra].key, "extra");
  assert.equal(state().tabs[second].key, "two");
});

async function terminalWorkspace() {
  const sessions = await load("terminal-session");
  const paths = await load("paths", { "./tree": await load("tree") });
  const panel = await load("stores/terminals", {
    zustand: { create: createStore },
    "../paths": paths,
  });
  const state = await editorStore(null, "/repo", [], {
    "../terminal-session": sessions,
    "./terminals": panel,
    "../paths": paths,
  });
  return { state, sessions, terminals: panel.useTerminals.getState, owners: paths.projectOwners };
}

test("closing a project disposes its shells and transfers, preserving nested projects and files", async () => {
  const { state, sessions, terminals, owners } = await terminalWorkspace();
  owners.set("/old", "repo-id");
  const shell = terminals().add("/old");
  const split = terminals().split(shell);
  owners.delete("/old");
  owners.set("/repo", "repo-id");
  const task = terminals().add("/repo", "/elsewhere", { task: "Build", taskRunId: 1 });
  const other = terminals().add("/repo/nested", "/repo");
  const file = state().openFile("keep.ts");
  const editor = state().openTerminal("/repo");
  state().pinTab(editor, true);
  const key = state().tabs[editor].key;
  const disposed = [];
  for (const id of [shell, split, task, other, key]) {
    sessions.registerTerminalSession(id, { dispose: () => disposed.push(id) }, false);
  }
  sessions.handoffTerminalSession(key, key);
  state.closeTerminals("/repo");
  assert.deepEqual(Object.keys(state().tabs), [file]);
  assert.deepEqual(Array.from(terminals().terminals, tab => tab.key), [other]);
  assert.deepEqual({ ...terminals().active }, { "/repo/nested": other });
  assert.equal(sessions.claimTerminalSession(key), null);
  assert.deepEqual(disposed.sort(), [shell, split, task, key].sort());
});

test("closing an inactive project removes saved shells without changing the active editor", async () => {
  const { state, terminals } = await terminalWorkspace();
  const task = terminals().add("/repo", "/repo", { task: "Check", taskRunId: 1 });
  terminals().exited(task, 0);
  const file = state().openFile("keep.ts");
  state().openTerminal("/repo");
  state().setProject("/other");
  const other = state().openTerminal("/other");
  state.closeTerminals("/repo");
  assert.equal(terminals().terminals.length, 0);
  assert.deepEqual(Object.keys(state().tabs), [other]);
  state().setProject("/repo");
  assert.deepEqual(Object.keys(state().tabs), [file]);
});

test("external tabs stay live across splits but never enter the project layout or recent files", async () => {
  const state = await editorStore(null, "/repo");
  const local = state().openFile("same.ts");
  const outside = state().openFile("/repo-other/same.ts");
  assert.notEqual(local, outside);
  state().pinTab(outside, true);
  state().splitRight();
  assert.equal(state().groups.length, 2);
  state().setProject("/repo-other");
  assert.equal(JSON.stringify(state.saved()).includes("/repo-other"), false);
  assert.equal(state.saved().groups.length, 1);
  state().setProject("/repo");
  assert.deepEqual(Object.keys(state().tabs), [local]);
  assert.equal(state().groups[0].active, local);
  assert.deepEqual([...state().recent], ["same.ts"]);
  assert.equal(state().openFile("/repo/same.ts"), local);
});

test("old external tabs are skipped while workspace member paths still restore", async () => {
  const member = "/member/main.ts";
  const outside = "/other/main.ts";
  const state = await editorStore({
    groups: [{ id: "g1", tabs: [outside, member].map(path => ({ kind: "file", path })), active: 0 }],
    recent: [outside, member],
  }, "/workspace", ["/member"]);
  assert.deepEqual(Object.values(state().tabs).map(tab => tab.path), [member]);
  assert.deepEqual([...state().recent], [member]);
  state().setProject("/other");
  assert.equal(state.saved().groups[0].tabs[0].path, member);
});

test("the picker opens in the active project and only the open file uses its original directory for I/O", async () => {
  const project = "C:/repo";
  const path = "D:\\other\\main.ts";
  const state = await editorStore(null, project);
  const editor = { useEditor: { getState: state } };
  const { chooseFile } = await load("standalone", {
    zustand: { create: createStore },
    "./stores/editor": editor,
    "@tauri-apps/plugin-dialog": { open: async () => path, message: assert.fail },
  });
  const client = await load("workbench-client", {
    "./stores/editor": editor,
    "./stores/projects": { workspaceProjects: () => null },
    "./paths": paths,
    "./performance/ipc": { invoke: (_, args) => ({ ...args }) },
  });
  const original = { project, path };
  assert.deepEqual(client.readTextFile(project, path), original);
  await chooseFile();
  assert.equal(state().tabs[state().groups[0].active].path, path);
  assert.equal(state().openFile("D:/other/main.ts"), state().groups[0].active);
  assert.equal(Object.keys(state().tabs).length, 1);
  const location = { project: "D:\\other\\", path: "main.ts" };
  assert.deepEqual(client.readTextFile(project, path), location);
  assert.deepEqual(client.statPath(project, path), location);
  assert.deepEqual(client.readBinaryFile(project, path), location);
  assert.deepEqual(client.writeTextFile({ project, path, expectedMtimeMs: 42 }), { ...location, expectedMtimeMs: 42 });
  state().setProject("C:/next");
  assert.deepEqual(client.readTextFile(project, path), original);
});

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
