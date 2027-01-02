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

test("Projects counts active turns, not saved chats or a warm agent process", async () => {
  const paths = await load("./paths.ts", {});
  const { activityKey, projectChatActivity, rollupActivity } = await load("./agent-activity.ts", { "./paths": paths });
  const chat = { agent: "codex", session: "task", recordId: "chat-1" };
  const key = activityKey("project", chat.agent, chat.session);
  const turn = { ...chat, project: "project", turnId: "turn-1" };
  const requests = { approvals: [], questions: [], plans: new Set() };
  const summary = (turns, activity = {}, live = new Set()) =>
    rollupActivity(projectChatActivity("project", [chat], activity, turns, "project", live, requests).statuses);

  assert.equal(summary({ [key]: { state: "running" } }), null);
  assert.equal(summary({ [key]: turn }).activity.kind, "running");
  assert.equal(summary({ [key]: { ...turn, recordId: "chat-old" } }), null);
  assert.equal(summary({ [activityKey("another", chat.agent, chat.session)]: turn }), null);
  assert.equal(summary({}), null);
  assert.equal(summary({}, {}, new Set(["codex\0task"])).activity.kind, "running");

  // A local completion arrives before the next snapshot from the daemon.
  const done = { activity: { kind: "done", label: "Done", detail: null }, seen: true };
  assert.equal(summary({ [key]: turn }, { [key]: done }).activity.kind, "done");
  assert.equal(summary({}, { [key]: { ...done, seen: false } }).activity.kind, "attention");
});

test("a collapsed team counts each live worker once and reports blocked integration after reload", async () => {
  const paths = await load("./paths.ts", {});
  const { activityKey, projectChatActivity, rollupActivity } = await load("./agent-activity.ts", { "./paths": paths });
  const row = (session, phase) => ({ session, agent: "pi", recordId: session, phase });
  const parent = row("parent", "running");
  const worker = row("worker", "running");
  const key = activityKey("project", "pi", "worker");
  const requests = { approvals: [key], questions: [], plans: new Set() };
  const result = projectChatActivity("project", [parent, worker, worker, row("old", "previous")], {}, { [key]: worker }, null, new Set(), requests);
  assert.equal(result.hasApproval, true);
  assert.equal(rollupActivity(result.statuses).count, 1);
  assert.equal(rollupActivity(result.statuses).activity.kind, "running");
  const restored = projectChatActivity("project", [row("parent", "blocked")], {}, {}, null, new Set(), requests);
  assert.equal(restored.hasApproval, false);
  assert.equal(rollupActivity(restored.statuses).activity.kind, "attention");
});

test("Pilot rows and project summaries track each remote completion until viewed", async () => {
  const paths = await load("./paths.ts", {});
  const activity = await load("./agent-activity.ts", { "./paths": paths });
  const { focusChatStatus } = await load("./projects-focus.ts", {});
  const { useHostProjects, hostProjectTree, markHostSeen } = await load("../components/Panels/ProjectsPanel/host-projects.ts", {
    zustand: { create: createStore },
    "@/lib/stores/connect": { useConnect: createStore(() => ({})) },
    "@/lib/agent-activity": activity,
    "@/lib/chat-checkouts": await load("./chat-checkouts.ts", {}),
    "@/lib/paths": paths,
    "../../../../../../companion/src/lib/catalog": await load("../../../../companion/src/lib/catalog.ts", {}),
  });
  const chat = { id: "chat-1", provider: "codex", title: "Task", project: 0, requests: [], updated: "2026-01-01T00:00:00Z", outcome: "done" };
  function checkRow(changes = {}, host = "host") {
    const row = { ...chat, ...changes };
    const catalog = { chats: [row], workspaces: [{ id: "workspace", main: 0 }], projects: ["Project"] };
    const tree = hostProjectTree(host, { catalog, tabs: [] }, { needsAttentionOnly: true }, () => 0, useHostProjects.getState().seen);
    const { path } = tree.ordered[0];
    const session = tree.chats[path].agents[0].sessions[0];
    const key = activity.activityKey(path, row.provider, row.id);
    const kind = tree.statusFor(path, row.provider, session)?.kind;
    const summary = activity.projectChatActivity(path, [{ agent: row.provider, session: row.id, recordId: row.id }],
      tree.activity, tree.turns, tree.liveProject, tree.liveRunning, tree);
    assert.equal(summary.statuses[0]?.kind, kind);
    return [kind, tree.visibleProjects.length, focusChatStatus(summary.hasApproval, summary.hasQuestion, kind, tree.activity[key]?.activity.kind === "done")];
  }

  assert.deepEqual(checkRow(), ["attention", 1, "complete"]);
  markHostSeen("host", chat);
  assert.deepEqual(checkRow(), ["done", 0, null]);
  assert.deepEqual(checkRow({}, "other"), ["attention", 1, "complete"]);
  assert.deepEqual(checkRow({ updated: "2026-01-02T00:00:00Z" }), ["attention", 1, "complete"]);
  assert.deepEqual(checkRow({ running: true }), ["running", 1, null]);
  assert.deepEqual(checkRow({ running: true, waiting: true, requests: [{ kind: "question" }] }), ["attention", 1, "question"]);
  for (const outcome of ["error", "timeout", "failed"]) assert.deepEqual(checkRow({ outcome }), ["failure", 1, "failure"]);
  assert.deepEqual(checkRow({ outcome: "cancelled" }), ["cancelled", 0, null]);
  assert.deepEqual(checkRow({ outcome: null }), [undefined, 0, null]);
});

test("archived chat activity cannot keep a project status visible or override an open chat", async () => {
  const paths = await load("./paths.ts", {});
  const { activityKey, projectChatActivity, rollupActivity } = await load("./agent-activity.ts", { "./paths": paths });
  const chat = { agent: "codex", session: "task", recordId: "chat-1" };
  const key = activityKey("project", chat.agent, chat.session);
  const activity = { [key]: { activity: { kind: "done", label: "Done" }, seen: false } };
  const requests = { approvals: [key], questions: [key], plans: new Set([key]) };
  const summary = sessions => {
    const { statuses, hasApproval, hasQuestion, hasPlan } = projectChatActivity(
      "project", sessions, activity, {}, "project", new Set(["codex\0other"]), requests,
    );
    return [rollupActivity(statuses)?.activity.kind, hasApproval, hasQuestion, hasPlan];
  };

  assert.deepEqual(summary([chat]), ["attention", true, true, true]);
  assert.deepEqual(summary([]), [undefined, false, false, false]);
  const other = { ...chat, session: "other", recordId: "chat-2" };
  assert.deepEqual(summary([other]), ["running", false, false, false]);
});

test("project removal only asks about running agents in workspaces being closed", async () => {
  const paths = await load("./paths.ts", {});
  const projects = ["a", "b", "c"].map(id => ({ id, path: id }));
  const sessions = { a: { task: { running: null, queue: ["pending"] } } };
  const activity = {};
  const { needsRemovalConfirmation } = await load("../components/Panels/ProjectsPanel/project-removal.ts", {
    "../../../lib/paths": paths,
    "../../../lib/stores/projects": { useProjects: { getState: () => ({ projects, allProjectsPath: "all" }) } },
    "../../../lib/stores/agents": { useAgents: { getState: () => ({ activity, projectSessions: path => sessions[path] }) } },
  });
  const chats = { a: { agents: [{ name: "codex", sessions: [{ name: "task", recordId: "current" }] }] } };
  const turns = {};
  const asks = (...ids) => needsRemovalConfirmation(ids, turns, chats);

  activity["c\0codex\0task"] = { activity: { kind: "running" } };
  assert.equal(asks("a"), false);
  assert.equal(asks("a", "b"), false);
  assert.equal(asks("b", "c"), true);
  sessions.a.task.running = { turnId: "live" };
  assert.equal(asks("a"), true);
  sessions.a.task.running = null;

  const key = "a\0codex\0task";
  turns[key] = { agent: "codex", session: "task", recordId: "old" };
  assert.equal(asks("a"), false);
  turns[key].recordId = "current";
  assert.equal(asks("a"), true);
  activity[key] = { activity: { kind: "done" } };
  assert.equal(asks("a"), false);

  activity["all\0codex\0task"] = { activity: { kind: "running" } };
  assert.equal(asks("a"), false);
  assert.equal(asks("a", "b"), true);
});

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
  assert.equal(saved.projectSort, "recent");
  assert.equal("recentFirst" in saved, false);
  const kept = view.readProjectsTreeView({
    agents: "provider", agentsOnly: false, hideTerminals: false, alternatingRows: true, chatSort: "recent",
  });
  assert.equal(kept.agents, "provider");
  assert.equal(kept.agentsOnly, false);
  assert.equal(kept.hideTerminals, false);
  assert.equal(kept.alternatingRows, true);
  assert.equal(kept.chatSort, "recent");
  view.writeProjectsTreeView({ agents: "computer", chatSort: "manual", manualChatOrder: { p: ["p:one:b", "p:one:a"] } });
  assert.equal(view.readProjectsTreeView().agents, "computer");
  assert.equal(view.readProjectsTreeView().chatSort, "manual");
  view.writeProjectsTreeView({ chatSort: "name" });
  assert.deepEqual([...view.readProjectsTreeView().manualChatOrder.p], ["p:one:b", "p:one:a"]);
  assert.equal(view.readProjectsTreeView({ manualChatOrder: { p: 42 } }).manualChatOrder.p, undefined);
});

test("manual project order survives sort switches and preserves hidden siblings", async () => {
  let saved = { recentFirst: true };
  const { readProjectsTreeView: read, writeProjectsTreeView: write } = await load("../components/Panels/ProjectsPanel/projects-tree-view.ts", {
    "../../../lib/workspace-state": { readState: () => saved, writeState: (_, value) => { saved = value; } },
  });
  assert.equal(read().projectSort, "recent");
  assert.equal(read({ recentFirst: false }).projectSort, "alphabetical");
  assert.equal(read({ projectSort: "unknown" }).projectSort, "alphabetical");
  assert.deepEqual([...read({ manualProjectOrder: 42 }).manualProjectOrder], []);
  const { projectComparator, reorderSiblingKeys } = await load("../components/Panels/ProjectsPanel/project-order.ts", {
    "../../../lib/paths": await load("./paths.ts", {}),
  });
  const projects = ["a", "d", "c", "b"].map((id, index) => ({ id, name: id, lastOpenedAt: index }));
  const order = () => {
    const { projectSort, manualProjectOrder } = read();
    return [...projects].sort(projectComparator(projectSort, manualProjectOrder)).map(row => row.id).join("");
  };
  assert.equal(order(), "bcda");
  write({ projectSort: "manual", manualProjectOrder: ["a", "b", "a"] });
  assert.equal(order(), "abcd");
  const moved = reorderSiblingKeys(read().manualProjectOrder, ["a", "c"], "c", "a", false);
  assert.deepEqual([...moved], ["c", "b", "a"]);
  write({ manualProjectOrder: moved });
  assert.equal(order(), "cbad");
  write({ projectSort: "alphabetical" });
  assert.equal(order(), "abcd");
  write({ projectSort: "manual" });
  assert.equal(order(), "cbad");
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

test("tab order puts open tabs first, then sorts closed chats by visible label rather than recency", async () => {
  const { orderProjectChats } = await load("../components/Panels/ProjectsPanel/project-chat-order.ts", {
    "../../../lib/agent-summary": await load("./agent-summary.ts", {}),
  });
  for (const agents of ["flat", "provider", "computer"]) {
    const groups = [{ name: "pi", sessions: [
      { name: "a", title: "Alpha", lastUsedAt: "2025-02-01" },
      { name: "b", requestSummary: "Beta", lastUsedAt: "2025-03-01" },
      { name: "c", title: "Charlie" }, { name: "z", title: "Zulu" },
    ] }];
    const tabs = ["z", "c", "z"].map(session => ({ agent: "pi", session }));
    const result = orderProjectChats(groups, { agents, chatSort: "tab" }, () => 1, tabs, "p");
    assert.equal(result.flatChats.map(row => row.session.name).join(""), "zcab");
  }
});

test("manual moves keep other groups and projects intact, then append unarranged chats oldest first", async () => {
  const { reorderSiblingKeys: reorderChatKeys } = await load("../components/Panels/ProjectsPanel/project-order.ts", {});
  const { orderProjectChats } = await load("../components/Panels/ProjectsPanel/project-chat-order.ts", {
    "../../../lib/agent-summary": await load("./agent-summary.ts", {}),
  });
  const keys = ["p:pi:a", "p:pi:b", "p:pi:c"];
  const saved = [keys[0], "p:other:x", keys[1]];
  const moved = reorderChatKeys(saved, keys, keys[0], keys[2], true);
  assert.deepEqual([...moved], [keys[1], "p:other:x", keys[2], keys[0]]);
  assert.deepEqual([...reorderChatKeys(moved, [keys[1], keys[2], keys[0]], keys[0], keys[1], false)],
    [keys[0], "p:other:x", keys[1], keys[2]]);
  assert.equal(reorderChatKeys(saved, keys, keys[0], "another:pi:a", true), null);
  assert.equal(reorderChatKeys(saved, keys, keys[0], keys[1], false), null);
  const order = projectId => orderProjectChats([{ name: "pi", sessions: [
    { name: "draft", lastUsedAt: null }, { name: "c", lastUsedAt: "2026-03-01" },
    { name: "new", lastUsedAt: "2026-04-01" }, { name: "old", lastUsedAt: "2026-01-01" },
    { name: "a", lastUsedAt: "2026-05-01" }, { name: "b", lastUsedAt: "2026-02-01" },
  ] }], { agents: "flat", chatSort: "manual", manualChatOrder: { p: moved } }, () => 1, [], projectId)
    .flatChats.map(row => row.session.name).join(",");
  assert.equal(order("p"), "b,c,a,old,new,draft");
  assert.equal(order("q"), "old,b,c,new,a,draft");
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
