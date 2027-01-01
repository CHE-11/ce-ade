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

test("rapid reorders survive refresh and roll back independently of visibility", async () => {
  const pending = Promise.withResolvers();
  const writes = [];
  const state = await settingsStore(async patch => {
    writes.push(structuredClone(patch));
    if (patch.statusBarItemOrder?.[0] === "zoom") return pending.promise;
    if (patch.statusBarItemOrder) throw new Error("write failed");
  });
  const save = state().saveStatusBarItemOrder(["zoom", "branch"]);
  await state().toggleStatusBarItem("branch");
  await state().saveStatusBarItemOrder(["branch", "zoom"]);
  state().apply({ agents: {}, chat: {}, hiddenStatusBarItems: ["branch"], fontZoom: 130 });
  assert.deepEqual(state().settings.statusBarItemOrder, ["branch", "zoom"]);
  pending.resolve();
  await assert.rejects(save, /write failed/);
  assert.deepEqual(writes, [
    { statusBarItemOrder: ["zoom", "branch"] },
    { hiddenStatusBarItems: ["branch"] },
    { statusBarItemOrder: ["branch", "zoom"] },
  ]);
  assert.deepEqual(state().settings.statusBarItemOrder, ["zoom", "branch"]);
  assert.deepEqual(state().settings.hiddenStatusBarItems, ["branch"]);
  assert.equal(state().settings.fontZoom, 130);
});

async function statusBars() {
  const saved = { agents: {}, chat: {}, hiddenStatusBarItems: ["branch"] };
  const state = await settingsStore(patch => Object.assign(saved, structuredClone(patch)));
  state().apply(saved);
  let menu = null;
  class Element {
    closest() { return null; }
    contains() { return true; }
    getBoundingClientRect() { return { top: 500 }; }
  }
  const drag = await load("../components/StatusBar/useStatusBarDrag.ts", {
    react: { useRef: current => ({ current }), useEffect() {}, useState: () => [null, () => {}] },
    "../../lib/cn": { cn: () => "" },
  }, { Element });
  const { ChatModeStatusBar, WorkbenchStatusBar } = await load("../components/StatusBar/WorkbenchStatusBar.tsx", {
    "react/jsx-runtime": jsx,
    "./useStatusBarDrag": drag,
    react: { useRef: () => ({}), useEffect() {}, useState: () => [menu, value => { menu = value; }] },
    "../../lib/stores/settings": { useSettings: Object.assign(select => select(state()), { getState: state }) },
    "../../lib/cn": { cn: () => "" },
    "../../lib/zoom": { useFontZoom: () => ({}) },
    "../../lib/stores/project-index": { useProjectIndex() {} },
    "../../lib/stores/editor": { useEditor() {} },
    "../../lib/stores/lsp": { useLsp() {} },
    "../../lib/use-online": { useOnlineState: () => ({ online: true }) },
    "../ContextMenu": { ContextMenu: "menu", ContextMenuItem: "button" },
  }, { Element, requestAnimationFrame() {} });
  let bar = ChatModeStatusBar({ updates: { availableVersion: "2" } });
  const render = () => bar.type(bar.props).props.children;
  const controls = () => render()[0].props.children.filter(Boolean);
  const rows = () => render()[1].props.children.map(row => row.props.children);
  const target = new Element();
  const open = () => render()[0].props.onContextMenu({
    target, currentTarget: target, clientX: 100, preventDefault() {}, stopPropagation() {},
  });
  function workbench() {
    bar = WorkbenchStatusBar({ updates: { availableVersion: "2" }, workspace: { gitReady: true, activeStatus: { branch: "main" } } });
  }
  return { state, saved, render, rows, controls, target, open, workbench, close: () => { menu = null; } };
}

test("right-clicking an empty chat status bar restores a shared item and keeps workbench preferences", async () => {
  const { state, saved, rows, controls, open, workbench, close } = await statusBars();
  assert.equal(controls().length, 5);
  open();
  for (const row of rows()) {
    assert.equal(row.props.checked, true);
    row.props.onClick();
  }
  await new Promise(setImmediate);
  close();
  state().apply(saved);
  assert.equal(controls().length, 0);
  open();
  const zoom = rows().find(row => row.props.label === "Font zoom");
  assert.equal(zoom.props.checked, false);
  zoom.props.onClick();
  await new Promise(setImmediate);
  assert.equal(controls()[0].props.children.props.id, "status-group-zoom");
  assert.ok(saved.hiddenStatusBarItems.includes("branch"));
  assert.ok(!saved.hiddenStatusBarItems.includes("zoom"));

  workbench();
  open();
  assert.equal(rows().find(row => row.props.label === "Font zoom").props.checked, true);
  const branch = rows().find(row => row.props.label === "Git branch");
  assert.equal(branch.props.checked, false);
  branch.props.onClick();
  await new Promise(setImmediate);
  assert.ok(!saved.hiddenStatusBarItems.includes("branch"));
  assert.ok(saved.hiddenStatusBarItems.includes("completion"));
});

function dragItem(element, source, target, vertical, end) {
  const bounds = { left: 0, top: 0, right: 100, bottom: 100 };
  const container = {
    getBoundingClientRect: () => bounds,
    querySelectorAll: () => [{
      dataset: { statusItem: target },
      getBoundingClientRect: () => ({ left: 20, top: 20, width: 60, height: 60 }),
    }],
  };
  const event = {
    target: element,
    currentTarget: { contains: () => true, closest: () => container, setPointerCapture() {} },
    button: 0, isPrimary: true, pointerId: 1, clientX: 10, clientY: 10,
  };
  source.props.onPointerDown(event);
  if (vertical) event.clientY = end;
  else event.clientX = end;
  source.props.onPointerMove(event);
  source.props.onPointerUp(event);
  let prevented = false;
  source.props.onClickCapture({ detail: 1, preventDefault() { prevented = true; }, stopPropagation() {} });
  return prevented;
}

test("horizontal drags and menu moves share the saved order without toggling items", async () => {
  const { state, saved, controls, target, open, render, workbench } = await statusBars();
  const keys = rows => Array.from(rows, row => row.props["data-status-item"]);
  const drag = (row, ...args) => dragItem(target, row, ...args);
  const first = controls()[0];
  assert.equal(drag(first, "zoom", false, 12), false);
  assert.equal(drag(first, "zoom", false, 120), true);
  assert.equal(saved.statusBarItemOrder, undefined);
  assert.equal(drag(first, "zoom", false, 70), true);
  await new Promise(setImmediate);
  assert.deepEqual(keys(controls()), ["keepAwake", "completion", "zoom", "aiUsage", "version"]);
  workbench();
  const spacer = render()[0].props.children.props.children[1];
  assert.equal(drag(spacer, "zoom", false, 70), false);
  open();
  const rows = () => render()[1].props.children;
  assert.deepEqual(keys(rows()), saved.statusBarItemOrder);
  assert.equal(drag(rows()[1], "version", true, 70), true);
  await new Promise(setImmediate);
  assert.equal(saved.statusBarItemOrder.at(-1), "branch");
  assert.deepEqual(saved.hiddenStatusBarItems, ["branch"]);
  rows().at(-1).props.onKeyDown({ altKey: true, key: "ArrowUp", preventDefault() {}, stopPropagation() {} });
  await new Promise(setImmediate);
  state().apply(saved);
  assert.deepEqual(keys(rows()).slice(-2), ["branch", "version"]);
  await state().toggleStatusBarItem("branch");
  const right = render()[0].props.children.props.children[2];
  assert.deepEqual(keys(right.props.children.filter(Boolean)).slice(-2), ["branch", "version"]);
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
  let query = "";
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
      useState: value => typeof value === "string" ? [query, next => { query = next; }] : [value, () => {}],
    },
    "lucide-react": { ChevronLeft: icon, ChevronRight: icon, ChevronUp: icon, Play: icon, Search: icon },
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

  const walkIds = (node, out = new Map()) => {
    if (!node || typeof node !== "object") return out;
    if (Array.isArray(node)) {
      for (const item of node) walkIds(item, out);
      return out;
    }
    if (node.props?.id) out.set(node.props.id, node.props);
    if (node.props?.children) walkIds(node.props.children, out);
    return out;
  };

  const allIds = walkIds(TaskStatusItems());
  assert.ok(allIds.has("status-task-row"));
  assert.ok(allIds.has("status-task-run-dev"));
  assert.ok(!allIds.has("status-tasks-popover-trigger"));
  assert.ok(!allIds.has("status-task-hidden-task"));

  tasksView = "popover";
  const popoverIds = walkIds(TaskStatusItems());
  assert.ok(popoverIds.has("status-tasks-popover-trigger"));
  assert.ok(popoverIds.has("status-tasks-popover"));
  assert.ok(popoverIds.has("status-popup-task-run-dev"));
  assert.ok(popoverIds.has("status-tasks-popover-group-tests"));
  assert.ok(popoverIds.has("status-popup-task-ts-check"));
  assert.ok(!popoverIds.has("status-popup-task-hidden-task"));
  assert.ok(!popoverIds.has("status-task-row"));

  const search = value => {
    popoverIds.get("status-tasks-popover-search").onChange({ currentTarget: { value } });
    return walkIds(TaskStatusItems());
  };
  const checks = search("  cHeCk ");
  assert.ok(checks.has("status-popup-task-ts-check"));
  assert.ok(!checks.has("status-tasks-popover-ungrouped"));
  assert.equal(checks.get("status-tasks-popover-trigger")["aria-label"], "Tasks (1 running)");
  const dev = search("dev");
  assert.ok(dev.has("status-popup-task-run-dev"));
  assert.ok(!dev.has("status-tasks-popover-group-tests"));
  assert.ok(search("hidden").has("status-tasks-popover-empty"));
  assert.deepEqual([...search("").keys()], [...popoverIds.keys()]);
});
