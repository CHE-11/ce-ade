import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import * as React from "react";
import * as runtime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "../../node_modules/typescript/lib/typescript.js";

async function load(file, imports = {}) {
  const source = await readFile(new URL(file, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports = {};
  vm.runInNewContext(outputText, { exports, require: key => imports[key] });
  return exports;
}

const paths = await load("./paths.ts", {});
const summary = await load("./agent-summary.ts", {});
const { mergeProjectsByProject, orderMergedChats } = await load("../components/Panels/ProjectsPanel/merged-projects.ts", {
  "../../../lib/paths": paths,
  "./project-chat-order": await load("../components/Panels/ProjectsPanel/project-chat-order.ts", { "../../../lib/agent-summary": summary }),
});

const project = (id, name, path, lastOpenedAt = 0) => ({
  id, name, path, paths: [], localPath: !id.startsWith("host/"), pinned: false, lastOpenedAt,
});

const alphabetical = (left, right) =>
  (left.name || paths.fileName(left.path)).localeCompare(right.name || paths.fileName(right.path), undefined, { sensitivity: "base" });

const recentFirst = (left, right) =>
  (right.lastOpenedAt - left.lastOpenedAt) || alphabetical(left, right);

test("mergeProjectsByProject combines matching UUID and name projects across computers without collapsing local duplicates", () => {
  const sources = [
    { project: project("uuid-shared", "ce-ade", "C:\\repos\\ce-ade", 100), computerId: "", computerName: "Laptop", projectUuid: "uuid-shared" },
    { project: project("local-work-app", "app", "C:\\work\\app", 50), computerId: "", computerName: "Laptop", projectUuid: "local-work-app" },
    { project: project("local-home-app", "app", "C:\\home\\app", 20), computerId: "", computerName: "Laptop", projectUuid: "local-home-app" },
    { project: project("host/desk/ws-1", "ce-ade-renamed", "host/desk/ws-1", 500), computerId: "desk", computerName: "Office", projectUuid: "uuid-shared" },
    { project: project("host/desk/ws-2", "App", "host/desk/ws-2", 400), computerId: "desk", computerName: "Office", projectUuid: "remote-app-uuid" },
    { project: project("host/desk/ws-3", "relay", "host/desk/ws-3", 300), computerId: "desk", computerName: "Office", projectUuid: "remote-relay" },
    { project: project("host/mac/ws-4", "Relay", "host/mac/ws-4", 600), computerId: "mac", computerName: "MacBook", projectUuid: "mac-relay" },
  ];

  const alpha = mergeProjectsByProject(sources, alphabetical);
  assert.equal(alpha.length, 4);

  const ceAde = alpha.find(item => item.id === "uuid-shared");
  assert.ok(ceAde);
  assert.equal(ceAde.name, "ce-ade");
  assert.equal(ceAde.localSource?.computerName, "Laptop");
  assert.deepEqual(Array.from(ceAde.remoteSources, item => item.computerName), ["Office"]);
  assert.equal(ceAde.lastOpenedAt, 500);
  assert.equal(ceAde.expandKey, paths.projectKey("C:\\repos\\ce-ade"));

  const apps = alpha.filter(item => item.name.toLowerCase() === "app");
  assert.equal(apps.length, 2, "Distinct local folders with the same name must stay separate");
  assert.equal(apps.find(item => item.id === "local-work-app")?.sources.length, 2);
  assert.equal(apps.find(item => item.id === "local-home-app")?.sources.length, 1);

  const relay = alpha.find(item => item.name.toLowerCase() === "relay");
  assert.ok(relay);
  assert.equal(relay.localSource, undefined);
  assert.deepEqual(Array.from(relay.remoteSources, item => item.computerName), ["Office", "MacBook"]);
  assert.equal(relay.lastOpenedAt, 600);

  const recent = mergeProjectsByProject(sources, recentFirst);
  assert.deepEqual(Array.from(recent, item => item.name), ["relay", "ce-ade", "app", "app"]);
});

test("orderMergedChats sorts combined chats across computers by recency, name, tab, running status and provider", () => {
  const items = [
    { agentName: "Claude", computerName: "Laptop", session: { name: "c1", title: "Alpha", lastUsedAt: "2026-01-02T00:00:00Z", createdAt: "2026-01-01T00:00:00Z" } },
    { agentName: "Claude", computerName: "Office", session: { name: "c2", title: "Beta", lastUsedAt: "2026-01-04T00:00:00Z", createdAt: "2026-01-03T00:00:00Z" } },
    { agentName: "Codex", computerName: "Office", session: { name: "c3", title: "Alpha", lastUsedAt: "2026-01-03T00:00:00Z", createdAt: "2026-01-05T00:00:00Z" } },
    { agentName: "claude", computerName: "MacBook", session: { name: "c4", title: "Draft", lastUsedAt: null } },
  ];

  const byRecent = orderMergedChats(items, { agents: "flat", chatSort: "recent", runningFirst: false }, () => 1, () => 99);
  assert.deepEqual(Array.from(byRecent.flatChats, item => item.session.name), ["c4", "c2", "c3", "c1"]);

  const byRunning = orderMergedChats(
    items,
    { agents: "flat", chatSort: "recent", runningFirst: true },
    item => item.session.name === "c1" ? 0 : 1,
    () => 99,
  );
  assert.deepEqual(Array.from(byRunning.flatChats, item => item.session.name), ["c1", "c4", "c2", "c3"]);

  const byName = orderMergedChats(items, { agents: "flat", chatSort: "name", runningFirst: false }, () => 1, () => 99);
  assert.deepEqual(Array.from(byName.flatChats, item => `${item.session.name}:${item.computerName}`), [
    "c1:Laptop", "c3:Office", "c2:Office", "c4:MacBook",
  ]);

  const byProvider = orderMergedChats(items, { agents: "provider", chatSort: "recent", runningFirst: false }, () => 1, () => 99);
  assert.deepEqual(Array.from(byProvider.providerGroups, group => group.name), ["Claude", "Codex"]);
  assert.deepEqual(Array.from(byProvider.providerGroups[0].items, item => item.session.name), ["c4", "c2", "c1"]);
  assert.deepEqual(Array.from(byProvider.providerGroups[1].items, item => item.session.name), ["c3"]);
});

test("combined projects group by computer ID, not display name, and sort inside each section", () => {
  const row = (id, name, title, lastUsedAt) => ({
    source: { computerId: id, project: { id: id || "p" } }, computerName: "Desktop",
    agentName: "pi", session: { name, title, lastUsedAt },
  });
  const items = [row("", "a", "Alpha", "2026-01-01"), row("", "b", "Beta", "2026-03-01"),
    row("", "z", "Zulu", "2026-02-01"), row("remote", "a", "Alpha", "2026-04-01")];
  const sort = (agents, chatSort) => orderMergedChats(items, {
    agents, chatSort, manualChatOrder: { p: ["remote:pi:a", "p:pi:b"] },
  }, () => 1, item => item.session.name === "z" ? 0 : 1, "p");
  const { computerGroups } = sort("computer", "tab");
  assert.equal(computerGroups.length, 2);
  assert.equal(computerGroups[0].items.map(item => item.session.name).join(""), "zab");
  assert.equal(computerGroups[1].items[0], items[3]);
  assert.deepEqual([...sort("flat", "manual").flatChats], [items[3], items[1], items[0], items[2]]);
  assert.equal(sort("computer", "manual").computerGroups[0].items.map(item => item.session.name).join(""), "baz");
});

test("Projects puts the agent logo and desktop icon together under the chat title", async () => {
  const cn = { cn: (...classes) => classes.filter(Boolean).join(" ") };
  const brand = await load("../components/Agent/AgentBrandIcon.tsx", {
    "react/jsx-runtime": runtime, "../../lib/cn": cn,
  });
  const { ProjectChatRow } = await load("../components/Panels/ProjectsPanel/ProjectChatRow.tsx", {
    "react/jsx-runtime": runtime, "lucide-react": await import("lucide-react"),
    "../../../lib/cn": cn, "../../Agent/AgentBrandIcon": brand,
    "../../../lib/tree": { domId: prefix => prefix },
  });
  const html = renderToStaticMarkup(React.createElement(ProjectChatRow, {
    id: "row",
    chatKey: "chat-1",
    agent: "codex",
    label: "Fix login",
    computerName: "Office workstation",
    focused: true,
    view: { chatDetails: false, alternatingRows: false },
    style: {},
    onOpen: () => {},
    status: null,
  }));
  assert.match(html, /id="project-chat-text"/);
  assert.match(html, /id="project-chat-name"[^>]*>Fix login<\/span>/);
  assert.match(html, /id="project-chat-computer"[^>]*font-normal/);
  assert.match(html, /id="project-chat-computer-icon"/);
  const provider = html.slice(html.indexOf('id="project-chat-computer"'), html.indexOf('id="project-chat-computer-icon"'));
  assert.match(provider, /id="project-chat-icon"/);
  assert.match(provider, /mr-0\.5 size-\[0\.8em\]/);
  assert.match(html, /id="project-chat-computer-name"[^>]*>Office workstation<\/span>/);
  assert.match(html, /title="Fix login · Office workstation"/);

  const { SavedChatRow } = await load("../components/Agent/SavedChatRow.tsx", {
    "react/jsx-runtime": runtime, "lucide-react": await import("lucide-react"),
    "@/lib/cn": cn, "./AgentBrandIcon": brand,
  });
  const saved = renderToStaticMarkup(React.createElement(SavedChatRow, {
    id: "saved", item: { agent: "pi", title: "Fix login" }, grouped: false, style: {},
    computerName: "Office workstation", onOpen: () => {},
  }));
  for (const [prefix, row] of [["project-chat", html], ["saved", saved]]) {
    const ids = [...row.matchAll(/id="([^"]+)"/g)].map(match => match[1]);
    const parts = ["name", "computer", "icon", "computer-icon", "computer-name"].map(part => `${prefix}-${part}`);
    assert.deepEqual(ids.filter(id => parts.includes(id)), parts);
    assert.match(row, /-computer-name"[^>]*>Office workstation<\/span>/);
  }
});

test("allComputers tree view preference defaults to false for older saves and persists", async () => {
  let saved = { computerView: "selector" };
  const view = await load("../components/Panels/ProjectsPanel/projects-tree-view.ts", {
    "../../../lib/workspace-state": { readState: () => saved, writeState: (_, value) => { saved = value; } },
  });
  assert.equal(view.readProjectsTreeView().allComputers, false);
  view.writeProjectsTreeView({ allComputers: true });
  assert.equal(view.readProjectsTreeView().allComputers, true);
  view.writeProjectsTreeView({ allComputers: false });
  assert.equal(view.readProjectsTreeView().allComputers, false);
});
