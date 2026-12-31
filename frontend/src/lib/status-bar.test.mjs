import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import * as jsx from "react/jsx-runtime";
import ts from "typescript";
import { create } from "zustand";

async function load(fileName, modules, globals = {}) {
  const source = await readFile(new URL(fileName, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    fileName,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports = {};
  runInNewContext(outputText, { exports, require: id => modules[id] ?? {}, ...globals });
  return exports;
}

async function settingsStore(patchAppSettings) {
  const identity = value => value;
  const { useSettings } = await load("./stores/settings.ts", {
    zustand: { create },
    "../../../../types/sql-servers.json": { __esModule: true, default: [] },
    "../git-client": { patchAppSettings },
    "../agent-modes": { setModeCatalogReader() {} },
    "../agent-alerts": { normalizeAgentAlerts: identity },
    "../agent-security": { DEFAULT_ALWAYS_ASK: [], normalizeAlwaysAsk: identity, normalizePermissionMode: identity },
    "../code-runner": { defaultCodeRunner: () => ({}), normalizeCodeRunner: identity },
    "../link-target": { normalizeLinkTarget: identity },
    "../shortcuts": { cleanKeybindings: identity },
  });
  useSettings.getState().apply({ agents: {}, chat: {} });
  return useSettings.getState;
}

test("rapid status bar changes survive a settings refresh and roll back only the failed write", async () => {
  const pending = Promise.withResolvers();
  const writes = [];
  const state = await settingsStore(async patch => {
    writes.push(structuredClone(patch));
    if (writes.length === 1) return pending.promise;
    throw new Error("write failed");
  });
  const save = state().toggleStatusBarItem("zoom");
  await state().toggleStatusBarItem("branch");
  state().apply({ agents: {}, chat: {}, fontZoom: 130 });
  assert.deepEqual([...state().settings.hiddenStatusBarItems], ["zoom", "branch"]);
  assert.equal(writes.length, 1);
  pending.resolve();
  await assert.rejects(save, /write failed/);
  assert.deepEqual(writes, [{ hiddenStatusBarItems: ["zoom"] }, { hiddenStatusBarItems: ["zoom", "branch"] }]);
  assert.deepEqual([...state().settings.hiddenStatusBarItems], ["zoom"]);
  assert.equal(state().settings.fontZoom, 130);
});

test("right-clicking an empty chat status bar restores a shared item and keeps workbench preferences", async () => {
  const saved = { agents: {}, chat: {}, hiddenStatusBarItems: ["branch"] };
  const state = await settingsStore(patch => Object.assign(saved, structuredClone(patch)));
  state().apply(saved);
  let menu = null;
  class Element {
    closest() { return null; }
    contains() { return true; }
    getBoundingClientRect() { return { top: 500 }; }
  }
  const { ChatModeStatusBar, WorkbenchStatusBar } = await load("../components/StatusBar/WorkbenchStatusBar.tsx", {
    "react/jsx-runtime": jsx,
    react: { useRef: () => ({}), useEffect() {}, useState: () => [menu, value => { menu = value; }] },
    "../../lib/stores/settings": { useSettings: Object.assign(select => select(state()), { getState: state }) },
    "../../lib/cn": { cn: () => "" },
    "../../lib/zoom": { useFontZoom: () => ({}) },
    "../../lib/stores/project-index": { useProjectIndex() {} },
    "../../lib/stores/editor": { useEditor() {} },
    "../../lib/stores/lsp": { useLsp() {} },
    "../../lib/use-online": { useOnlineState: () => ({ online: true }) },
    "../ContextMenu": { ContextMenu: "menu", ContextMenuItem: "button" },
  }, { Element });
  let bar = ChatModeStatusBar({ updates: { availableVersion: "2" } });
  const render = () => bar.type(bar.props).props.children;
  const controls = () => bar.props.children.type(bar.props.children.props).props.children.filter(Boolean);
  const target = new Element();
  const open = () => render()[0].props.onContextMenu({
    target, currentTarget: target, clientX: 100, preventDefault() {}, stopPropagation() {},
  });
  assert.equal(controls().length, 5);
  open();
  for (const row of render()[1].props.children) {
    assert.equal(row.props.checked, true);
    row.props.onClick();
  }
  await new Promise(setImmediate);
  menu = null;
  state().apply(saved);
  assert.equal(controls().length, 0);
  open();
  const zoom = render()[1].props.children.find(row => row.props.label === "Font zoom");
  assert.equal(zoom.props.checked, false);
  zoom.props.onClick();
  await new Promise(setImmediate);
  assert.equal(controls()[0].props.id, "status-group-zoom");
  assert.ok(saved.hiddenStatusBarItems.includes("branch"));
  assert.ok(!saved.hiddenStatusBarItems.includes("zoom"));

  const workbench = () => WorkbenchStatusBar({ workspace: { gitReady: true, activeStatus: { branch: "main" } } });
  bar = workbench();
  open();
  const rows = render()[1].props.children;
  assert.equal(rows.find(row => row.props.label === "Font zoom").props.checked, true);
  const branch = rows.find(row => row.props.label === "Git branch");
  assert.equal(branch.props.checked, false);
  branch.props.onClick();
  await new Promise(setImmediate);
  assert.ok(!saved.hiddenStatusBarItems.includes("branch"));
  assert.ok(saved.hiddenStatusBarItems.includes("completion"));
});

test("statusBarAiUsage saves coalesced updates and rolls back on failure", async () => {
  const pending = Promise.withResolvers();
  const writes = [];
  const state = await settingsStore(async patch => {
    writes.push(structuredClone(patch));
    if (writes.length === 1) return pending.promise;
    throw new Error("write failed");
  });
  assert.deepEqual({ ...state().statusBarAiUsage }, { display: "popover", metric: "used" });
  const first = state().saveStatusBarAiUsage({ display: "all" });
  await state().saveStatusBarAiUsage({ metric: "remaining" });
  assert.deepEqual({ ...state().statusBarAiUsage }, { display: "all", metric: "remaining" });
  assert.equal(writes.length, 1);
  pending.resolve();
  await assert.rejects(first, /write failed/);
  assert.deepEqual(writes, [
    { statusBarAiUsage: { display: "all", metric: "used" } },
    { statusBarAiUsage: { display: "all", metric: "remaining" } },
  ]);
  assert.deepEqual({ ...state().statusBarAiUsage }, { display: "all", metric: "used" });
});

test("statusBarTasksView defaults to all, coalesces updates, and rolls back on failure", async () => {
  const pending = Promise.withResolvers();
  const writes = [];
  const state = await settingsStore(async patch => {
    writes.push(structuredClone(patch));
    if (writes.length === 1) return pending.promise;
    throw new Error("write failed");
  });
  assert.equal(state().statusBarTasksView, "all");
  const first = state().saveStatusBarTasksView("popover");
  await state().saveStatusBarTasksView("all");
  assert.equal(state().statusBarTasksView, "all");
  assert.equal(writes.length, 1);
  pending.resolve();
  await assert.rejects(first, /write failed/);
  assert.deepEqual(writes, [
    { statusBarTasksView: "popover" },
    { statusBarTasksView: "all" },
  ]);
  assert.equal(state().statusBarTasksView, "popover");
});

test("TaskStatusItems switches between Show All and Popover layouts", async () => {
  let tasksView = "all";
  const runs = {
    "c:/repo\nRun Dev": { running: true, state: "running", error: null },
  };
  const loaded = {
    "c:/repo": {
      tasks: [
        { name: "Run Dev", command: "pnpm dev", color: "#fff", statusBar: true, group: "", dependsOn: [] },
        { name: "Hidden Task", command: "echo hi", color: "", statusBar: false, group: "", dependsOn: [] },
        { name: "TS Check", command: "pnpm ts:check", color: "#0f0", statusBar: true, group: "Tests", groupOptions: { name: "Tests", color: "#0f0", groupInTaskbar: true }, dependsOn: [] },
      ],
    },
  };
  const icon = () => null;
  const { TaskStatusItems } = await load("../components/StatusBar/TaskStatusItems.tsx", {
    "react/jsx-runtime": jsx,
    react: {
      useId: () => "id",
      useRef: () => ({ current: null }),
      useEffect() {},
      useLayoutEffect() {},
      useMemo: fn => fn(),
      useState: value => [value, () => {}],
    },
    "lucide-react": { ChevronLeft: icon, ChevronRight: icon, ChevronUp: icon, Play: icon },
    "../../lib/cn": { cn: (...parts) => parts.filter(Boolean).join(" ") },
    "../../lib/paths": { projectKey: p => p.toLowerCase() },
    "../../lib/stores/projects": { useActiveProject: () => ({ path: "c:/repo" }) },
    "../../lib/stores/settings": { useSettings: select => select({ statusBarTasksView: tasksView }) },
    "../../lib/stores/tasks": {
      taskRunKey: (p, n) => `${p.toLowerCase()}\n${n}`,
      useTasks: Object.assign(select => select({ loaded, runs }), { getState: () => ({ run: async () => {} }) }),
    },
    "../../lib/stores/toasts": { toastError() {} },
    "../../lib/tree": { messageOf: String },
  });

  const walkIds = (node, out = []) => {
    if (!node || typeof node !== "object") return out;
    if (Array.isArray(node)) {
      for (const item of node) walkIds(item, out);
      return out;
    }
    if (node.props?.id) out.push(node.props.id);
    if (node.props?.children) walkIds(node.props.children, out);
    return out;
  };

  const allIds = walkIds(TaskStatusItems());
  assert.ok(allIds.includes("status-task-row"));
  assert.ok(allIds.includes("status-task-run-dev"));
  assert.ok(!allIds.includes("status-tasks-popover-trigger"));
  assert.ok(!allIds.includes("status-task-hidden-task"));

  tasksView = "popover";
  const popoverIds = walkIds(TaskStatusItems());
  assert.ok(popoverIds.includes("status-tasks-popover-trigger"));
  assert.ok(popoverIds.includes("status-tasks-popover"));
  assert.ok(popoverIds.includes("status-popup-task-run-dev"));
  assert.ok(popoverIds.includes("status-tasks-popover-group-tests"));
  assert.ok(popoverIds.includes("status-popup-task-ts-check"));
  assert.ok(!popoverIds.includes("status-popup-task-hidden-task"));
  assert.ok(!popoverIds.includes("status-task-row"));
});
