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
  "../../../lib/agent-summary": summary,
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
  assert.deepEqual(ceAde.remoteSources.map(item => item.computerName), ["Office"]);
  assert.equal(ceAde.lastOpenedAt, 500);
  assert.equal(ceAde.expandKey, paths.projectKey("C:\\repos\\ce-ade"));

  const apps = alpha.filter(item => item.name.toLowerCase() === "app");
  assert.equal(apps.length, 2, "Distinct local folders with the same name must stay separate");
  assert.equal(apps.find(item => item.id === "local-work-app")?.sources.length, 2);
  assert.equal(apps.find(item => item.id === "local-home-app")?.sources.length, 1);

  const relay = alpha.find(item => item.name.toLowerCase() === "relay");
  assert.ok(relay);
  assert.equal(relay.localSource, undefined);
  assert.deepEqual(relay.remoteSources.map(item => item.computerName), ["Office", "MacBook"]);
  assert.equal(relay.lastOpenedAt, 600);

  const recent = mergeProjectsByProject(sources, recentFirst);
  assert.deepEqual(recent.map(item => item.name), ["relay", "ce-ade", "app", "app"]);
});

test("orderMergedChats sorts combined chats across computers by recency, name, tab, running status and provider", () => {
  const items = [
    { agentName: "Claude", computerName: "Laptop", session: { name: "c1", title: "Alpha", lastUsedAt: "2026-01-02T00:00:00Z", createdAt: "2026-01-01T00:00:00Z" } },
    { agentName: "Claude", computerName: "Office", session: { name: "c2", title: "Beta", lastUsedAt: "2026-01-04T00:00:00Z", createdAt: "2026-01-03T00:00:00Z" } },
    { agentName: "Codex", computerName: "Office", session: { name: "c3", title: "Alpha", lastUsedAt: "2026-01-03T00:00:00Z", createdAt: "2026-01-05T00:00:00Z" } },
    { agentName: "claude", computerName: "MacBook", session: { name: "c4", title: "Draft", lastUsedAt: null } },
  ];

  const byRecent = orderMergedChats(items, { agents: "flat", chatSort: "recent", runningFirst: false }, () => 1, () => 99);
  assert.deepEqual(byRecent.flatChats.map(item => item.session.name), ["c4", "c2", "c3", "c1"]);

  const byRunning = orderMergedChats(
    items,
    { agents: "flat", chatSort: "recent", runningFirst: true },
    item => item.session.name === "c1" ? 0 : 1,
    () => 99,
  );
  assert.deepEqual(byRunning.flatChats.map(item => item.session.name), ["c1", "c4", "c2", "c3"]);

  const byName = orderMergedChats(items, { agents: "flat", chatSort: "name", runningFirst: false }, () => 1, () => 99);
  assert.deepEqual(byName.flatChats.map(item => `${item.session.name}:${item.computerName}`), [
    "c1:Laptop", "c3:Office", "c2:Office", "c4:MacBook",
  ]);

  const byProvider = orderMergedChats(items, { agents: "provider", chatSort: "recent", runningFirst: false }, () => 1, () => 99);
  assert.deepEqual(byProvider.providerGroups.map(group => group.name), ["Claude", "Codex"]);
  assert.deepEqual(byProvider.providerGroups[0].items.map(item => item.session.name), ["c4", "c2", "c1"]);
  assert.deepEqual(byProvider.providerGroups[1].items.map(item => item.session.name), ["c3"]);
});

test("ProjectChatRow renders computer name under the chat title when provided", async () => {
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
