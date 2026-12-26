import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { createStore } from "zustand/vanilla";

async function load(file, modules) {
  const source = await readFile(new URL(file, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  vm.runInNewContext(outputText, { exports, require: name => modules[name] });
  return exports;
}

test("single and bulk tab closes leave chats available in the project tree", async () => {
  const closed = [];
  const editor = {
    project: "project",
    tabs: {},
    closeTabs(ids) {
      editor.tabs = Object.fromEntries(Object.entries(editor.tabs).filter(([id]) => !ids.includes(id)));
    },
  };
  const actions = await load("./editor-actions.ts", {
    zustand: { create: createStore },
    "./stores/editor": { useEditor: { getState: () => ({ ...editor }) } },
    "./stores/agents": { useAgents: { getState: () => ({ closeChats: (...args) => closed.push(args) }) } },
  });
  for (const id of ["one", "two", "three"]) {
    editor.tabs[id] = { id, kind: "agent", agent: "codex", session: id };
  }
  await actions.closeTabsGuarded(["one"]);
  assert.deepEqual(Object.keys(editor.tabs), ["two", "three"]);
  await actions.closeAllTabs();
  assert.deepEqual(editor.tabs, {});
  assert.deepEqual(closed, []);
});

test("old chat age preferences retire on save without losing other tree settings", async () => {
  let saved = { chatAge: "30", agents: "flat", recentFirst: true };
  const view = await load("../components/Panels/ProjectsPanel/projects-tree-view.ts", {
    "../../../lib/workspace-state": { readState: () => saved, writeState: (_, value) => { saved = value; } },
  });
  assert.equal("chatAge" in view.readProjectsTreeView(), false);
  assert.equal(view.readProjectsTreeView().chatSort, "tab");
  assert.equal(view.readProjectsTreeView({ chatSort: "recent" }).chatSort, "recent");
  assert.equal(view.readProjectsTreeView({ chatSort: "default" }).chatSort, "tab");
  assert.equal(view.readProjectsTreeView({ chatSort: "unknown" }).chatSort, "tab");
  view.writeProjectsTreeView({ chatSort: "creation" });
  assert.equal(view.readProjectsTreeView().chatSort, "creation");
  assert.equal(view.readProjectsTreeView({ chatSort: "oldest" }).chatSort, "tab");
  view.writeProjectsTreeView({ hideTerminals: true, chatSort: "nameDesc" });
  assert.equal(view.readProjectsTreeView().chatSort, "nameDesc");
  view.writeProjectsTreeView({ chatSort: "tab" });
  assert.equal(view.readProjectsTreeView().chatSort, "tab");
  assert.equal("chatAge" in saved, false);
  assert.equal(saved.agents, "flat");
  assert.equal(saved.recentFirst, true);
  const kept = view.readProjectsTreeView({
    agents: "provider", agentsOnly: false, hideTerminals: false, alternatingRows: true, chatSort: "recent",
  });
  assert.equal(kept.agents, "provider");
  assert.equal(kept.agentsOnly, false);
  assert.equal(kept.hideTerminals, false);
  assert.equal(kept.alternatingRows, true);
  assert.equal(kept.chatSort, "recent");
});

test("inside project sorting respects layout, visible labels, drafts and running chats", async () => {
  const { orderProjectChats } = await load("../components/Panels/ProjectsPanel/project-chat-order.ts", {
    "../../../lib/agent-summary": await load("./agent-summary.ts", {}),
  });
  function order(chatSort, agents = "flat", runningFirst = false) {
    const groups = [
      { name: "one", sessions: [
        { name: "a", title: "Task 10", lastUsedAt: "2026-01-01", createdAt: "2026-01-01" },
        { name: "b", requestSummary: "Task 2", lastUsedAt: "2026-03-01", createdAt: "2025-12-01" },
      ] },
      { name: "two", sessions: [
        { name: "c", title: "Alpha", lastUsedAt: "2026-02-01" },
        { name: "d", title: "Draft", lastUsedAt: null },
      ] },
    ];
    const result = orderProjectChats(groups, { chatSort, agents, runningFirst },
      (agent, session) => agent === "one" && session.name === "a" ? 0 : 1,
      [{ agent: "two", session: "a" }, { agent: "two", session: "c" }, { agent: "one", session: "a" }]);
    return result.flatChats.map(row => row.session.name).join("");
  }
  assert.equal(order("creation"), "dcab");
  assert.equal(order("creation", "provider"), "abdc");
  assert.equal(order("recent"), "dbca");
  assert.equal(order("nameDesc"), "abdc");
  assert.equal(order("name"), "cdba");
  assert.equal(order("name", "provider"), "bacd");
  assert.equal(order("tab"), "cadb");
  assert.equal(order("tab", "provider"), "abcd");
  assert.equal(order("recent", "flat", true), "adbc");
  assert.equal(order("recent", "provider", true), "abdc");
});

test("tab order reads across split columns before moving down", async () => {
  const { visualGroupIds } = await load("./editor-group-order.ts", {});
  const group = id => ({ kind: "group", id });
  const column = (ratio, first, second) => ({ kind: "split", orientation: "column", ratio, first: group(first), second: group(second) });
  const tree = { kind: "split", orientation: "row", ratio: 0.5, first: column(0.5, "d", "a"), second: column(0.5, "b", "c") };
  assert.equal(visualGroupIds(tree).join(""), "dbac");
  tree.second.ratio = 0.3;
  assert.equal(visualGroupIds(tree).join(""), "dbca");
});
