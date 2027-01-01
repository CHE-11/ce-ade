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

test("dashboard view defaults to the overview, keeps a saved board and ignores the old tree choice", async () => {
  let saved = {};
  let savedKey = "";
  const view = await load("../components/DashboardTab/dashboard-view.ts", {
    "../../lib/workspace-state": {
      readState: (key) => { savedKey = key; return saved; },
      writeState: (_, value) => { saved = value; },
    },
  });
  assert.equal(view.readDashboardView().view, "dashboard");
  assert.equal(savedKey, "projects-tab-view");
  assert.equal(view.readDashboardView().boardGroup, "status");
  assert.equal(view.readDashboardView({ view: "unknown", boardGroup: "unknown" }).view, "dashboard");
  assert.equal(view.readDashboardView({ view: "board" }).view, "dashboard");
  assert.equal(view.readDashboardView({ view: "board", boardGroup: "project", layoutVersion: 2 }).view, "board");
  assert.equal(view.readDashboardView({ view: "tree", layoutVersion: 2 }).view, "dashboard");
  view.writeDashboardView({ view: "board", boardGroup: "provider" });
  assert.equal(view.readDashboardView().view, "board");
  assert.equal(view.readDashboardView().boardGroup, "provider");
  assert.equal(view.readDashboardView().showLimits, true);
  view.writeDashboardView({ view: "insights", period: 30, measure: "tokens", showLimits: false });
  const insights = view.readDashboardView();
  assert.deepEqual([insights.view, insights.boardGroup, insights.period, insights.measure, insights.showLimits],
    ["insights", "provider", 30, "tokens", false]);
  const cost = view.readDashboardView({ ...saved, measure: "cost" });
  assert.deepEqual([cost.view, cost.period, cost.measure, cost.showLimits], ["insights", 30, "cost", false]);
  assert.equal(view.readDashboardView({ ...saved, measure: "unknown" }).measure, "turns");
  assert.equal(view.readDashboardView({ ...saved, period: 0 }).period, 7);
  view.writeDashboardView({ view: "runs", density: "compact", boardSort: "recent", quickLaunchOpen: true, collapsedColumns: ["idle"] });
  const runs = view.readDashboardView();
  assert.deepEqual([runs.view, runs.density, runs.boardSort, runs.quickLaunchOpen, runs.collapsedColumns],
    ["runs", "compact", "recent", true, ["idle"]]);
  assert.equal(view.readDashboardView({ ...saved, density: "bogus" }).density, "comfortable");
  assert.equal(view.readDashboardView({ ...saved, boardSort: "bogus" }).boardSort, "urgency");
});

test("board grouping places waiting chats first and can switch to project or provider columns", async () => {
  const board = await load("../components/DashboardTab/dashboard-cards.ts", {});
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

test("search finds a waiting command or answer across projects and keeps its board card", async () => {
  const { filterDashboard } = await load("../components/DashboardTab/dashboard-filter.ts", {
    "../../lib/permission-preview": await load("./permission-preview.ts", {}),
    "./dashboard-cards": await load("../components/DashboardTab/dashboard-cards.ts", {}),
  });
  const projects = [{ id: "a", name: "Web", git: { dirty: true } }, { id: "b", name: "API" }];
  const cards = [
    { key: "a", projectId: "a", title: "Build", kind: "running", reviewId: "1", approval: true },
    { key: "b", projectId: "b", title: "Build", kind: "idle", agentLabel: "Codex" },
  ];
  const reviews = [
    { kind: "approval", id: "1", chat: { projectId: "a", title: "Build" }, request: { toolCall: { rawInput: { command: "pnpm test" } } } },
    { kind: "question", id: "2", chat: { projectId: "group" }, request: { questions: [{ question: "Next step?", options: [{ label: "Deploy" }] }] } },
  ];
  const select = (query, projectId = null, filter = "all") => {
    const result = filterDashboard({ cards, projects, reviews }, { query, projectId, filter });
    return JSON.parse(JSON.stringify([result.cards.map(c => c.key), result.reviews.map(r => r.id), result.projects.map(p => p.id)]));
  };
  assert.deepEqual(select("  PNPM  "), [["a"], ["1"], ["a"]]);
  assert.deepEqual(select("deploy"), [[], ["2"], []]);
  assert.deepEqual(select("", "group"), [[], ["2"], []]);
  assert.deepEqual(select("build", "b"), [["b"], [], ["b"]]);
  assert.deepEqual(select("", null, "edited"), [["a"], ["1"], ["a"]]);
  assert.deepEqual(select("", null, "attention"), [["a"], ["1", "2"], ["a"]]);
  assert.deepEqual(select("codex"), [["b"], [], ["b"]]);
  assert.deepEqual(select(""), [["a", "b"], ["1", "2"], ["a", "b"]]);
  const byProvider = filterDashboard(
    { cards: [{ ...cards[0], agent: "claude" }, { ...cards[1], agent: "codex" }], projects, reviews: [{ ...reviews[0], chat: { ...reviews[0].chat, agent: "claude" } }, reviews[1]] },
    { query: "", projectId: null, filter: "all", provider: "codex" },
  );
  assert.deepEqual(JSON.parse(JSON.stringify([byProvider.cards.map(c => c.key), byProvider.reviews.map(r => r.id)])), [["b"], []]);
});

test("the overview separates plans, results and live work without repeating requests", async () => {
  const { overviewSections } = await load("../components/DashboardTab/dashboard-cards.ts", {});
  const sections = overviewSections([
    { title: "Old", lastUsed: 1 }, { title: "Review", question: true, kind: "running" },
    { title: "Error", kind: "failure" }, { title: "Result", kind: "attention" },
    { title: "New", lastUsed: 10 }, { title: "Plan", plan: true }, { title: "Active", kind: "running" },
  ]);
  assert.deepEqual(Object.values(sections).map(rows => Array.from(rows, row => row.title)),
    [["Error", "Plan", "Result"], ["Active"], ["New", "Old"]]);
});
