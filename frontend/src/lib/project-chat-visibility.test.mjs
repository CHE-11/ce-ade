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
  const view = await load("../components/SidePanels/ProjectsPanel/projects-tree-view.ts", {
    "../../../lib/workspace-state": { readState: () => saved, writeState: (_, value) => { saved = value; } },
  });
  assert.equal("chatAge" in view.readProjectsTreeView(), false);
  view.writeProjectsTreeView({ hideTerminals: true });
  assert.equal("chatAge" in saved, false);
  assert.equal(saved.agents, "flat");
  assert.equal(saved.recentFirst, true);
});
