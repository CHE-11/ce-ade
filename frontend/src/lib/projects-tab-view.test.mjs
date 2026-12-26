import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

async function load(file, modules) {
  const source = await readFile(new URL(file, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  vm.runInNewContext(outputText, { exports, require: (name) => modules[name] });
  return exports;
}

test("projects tab view keeps dashboard as the default and restores a saved tree or board", async () => {
  let saved = {};
  const view = await load("../components/Panels/ProjectsPanel/projects-tab-view.ts", {
    "../../../lib/workspace-state": { readState: () => saved, writeState: (_, value) => { saved = value; } },
  });
  assert.equal(view.readProjectsTabView().view, "dashboard");
  assert.equal(view.readProjectsTabView().boardGroup, "status");
  assert.equal(view.readProjectsTabView({ view: "unknown", boardGroup: "unknown" }).view, "dashboard");
  assert.equal(view.readProjectsTabView({ view: "tree" }).view, "dashboard");
  assert.equal(view.readProjectsTabView({ view: "tree", layoutVersion: 2 }).view, "tree");
  view.writeProjectsTabView({ view: "board", boardGroup: "provider" });
  assert.equal(view.readProjectsTabView().view, "board");
  assert.equal(view.readProjectsTabView().boardGroup, "provider");
  view.writeProjectsTabView({ view: "tree" });
  assert.equal(view.readProjectsTabView().view, "tree");
});

test("board grouping places waiting chats first and can switch to project or provider columns", async () => {
  const board = await load("../components/Panels/ProjectsPanel/projects-board.ts", {});
  const cards = [
    { key: "a", projectId: "one", projectName: "Alpha", agent: "codex", agentLabel: "Codex", kind: "running", approval: false, question: false, plan: false, model: "gpt", permissionRequestId: null },
    { key: "b", projectId: "two", projectName: "Beta", agent: "claude", agentLabel: "Claude", kind: "idle", approval: true, question: false, plan: false, model: "opus", permissionRequestId: "req-1" },
    { key: "c", projectId: "one", projectName: "Alpha", agent: "codex", agentLabel: "Codex", kind: "failure", approval: false, question: false, plan: false, model: "", permissionRequestId: null },
  ];
  const status = board.groupBoardCards(cards, "status", [
    { id: "one", name: "Alpha" },
    { id: "two", name: "Beta" },
  ]);
  assert.equal(JSON.stringify(status.map((column) => [column.id, column.cards.map((card) => card.key)])), JSON.stringify([
    ["waiting", ["b"]],
    ["running", ["a"]],
    ["failure", ["c"]],
    ["idle", []],
  ]));
  const byProject = board.groupBoardCards(cards, "project", [
    { id: "one", name: "Alpha" },
    { id: "two", name: "Beta" },
  ]);
  assert.equal(JSON.stringify(byProject.map((column) => column.cards.map((card) => card.key))), JSON.stringify([["a", "c"], ["b"]]));
  const byProvider = board.groupBoardCards(cards, "provider", []);
  assert.equal(JSON.stringify(byProvider.map((column) => [column.id, column.label])), JSON.stringify([["claude", "Claude"], ["codex", "Codex"]]));
  assert.equal(JSON.stringify(board.dashboardCounts(cards, 1)), JSON.stringify({ waiting: 1, running: 1, failure: 1, dirty: 1, chats: 3 }));
  assert.equal(JSON.stringify(board.statusBreakdown(cards)), JSON.stringify({ waiting: 1, running: 1, failure: 1, idle: 0, total: 3 }));
  assert.equal(JSON.stringify(board.attentionCards(cards).map((card) => card.key)), JSON.stringify(["b", "c"]));
  assert.equal(JSON.stringify(board.inboxCards(cards).map((card) => card.key)), JSON.stringify(["b", "c", "a"]));
  assert.equal(JSON.stringify(board.inboxGroups(cards).map((group) => [group.id, group.cards.map((card) => card.key)])), JSON.stringify([
    ["waiting", ["b"]],
    ["running", ["a"]],
    ["failure", ["c"]],
  ]));
  assert.equal(JSON.stringify(board.dashboardGroups(cards).map((group) => [group.id, group.cards.map((card) => card.key)])), JSON.stringify([
    ["waiting", ["b"]],
    ["running", ["a"]],
    ["failure", ["c"]],
    ["idle", []],
  ]));
  assert.equal(JSON.stringify(board.providerSummary(cards)), JSON.stringify([
    { agent: "claude", label: "Claude", chats: 1, models: ["opus"] },
    { agent: "codex", label: "Codex", chats: 2, models: ["gpt"] },
  ]));
  assert.equal(board.gitChangeTotal({ staged: 1, unstaged: 2, untracked: 3, error: null }), 6);
  assert.equal(board.gitChangeTotal({ staged: 1, unstaged: 2, untracked: 3, error: "missing" }), 0);
});
