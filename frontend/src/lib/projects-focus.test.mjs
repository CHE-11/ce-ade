import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import * as React from "react";
import * as runtime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "../../node_modules/typescript/lib/typescript.js";
import * as logs from "./completion-log.ts";

async function load(file, imports = {}) {
  const source = await readFile(new URL(file, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports = {};
  vm.runInNewContext(outputText, { exports, require: key => imports[key], AbortController, setTimeout, clearTimeout });
  return exports;
}

const { focusCandidates, focusChatStatus, focusTerminalStatus, focusPrompt, focusRows, focusDelay, scheduleFocus } =
  await load("./projects-focus.ts");

test("pending questions and approvals keep priority over an acknowledged follow-up",async()=>{
  const {activeConnectedJob,connectedActivity}=await load("./agent-activity.ts");
  const newest={name:"Studio",incoming:false,state:"running"};
  for(const request of [{id:"one",prompt:"Edit file?"},{id:"two",questions:[{}]}]){
    const original={...newest,pending:[request]};
    assert.equal(activeConnectedJob([newest,original]),original);
    assert.equal(connectedActivity(original,true).label,"Waiting for you");
    assert.equal(connectedActivity(original,false).label,"Reconnect to answer");
    assert.equal(connectedActivity({...original,state:"cancelled"},true).kind,"cancelled");
    assert.equal(activeConnectedJob([newest,{...original,state:"done"}]),newest);
  }
});

test("connected activity distinguishes running, disconnected and review-ready jobs",async()=>{
  const {connectedActivity}=await load("./agent-activity.ts");
  const row={name:"Studio",incoming:true,state:"running",stages:["Read file","cargo test"]};
  assert.equal(connectedActivity(row,true).label,"cargo test");
  assert.equal(connectedActivity(row,false).label,"Disconnected");
  assert.equal(connectedActivity(row,true).detail,"From Studio");
  const done={...row,state:"done",report:{ready:true}};
  assert.equal(connectedActivity(done,true).kind,"attention");
  assert.equal(connectedActivity({...done,decision:"merged"},true).kind,"done");
});

test("Projects uses the same chat layout with a trailing computer only for remote execution", async () => {
  const cn = { cn: (...classes) => classes.filter(Boolean).join(" ") };
  const brand = await load("../components/Agent/AgentBrandIcon.tsx", {
    "react/jsx-runtime": runtime, "../../lib/cn": cn,
  });
  const { ProjectChatRow } = await load("../components/Panels/ProjectsPanel/ProjectChatRow.tsx", {
    "react/jsx-runtime": runtime, "lucide-react": await import("lucide-react"),
    "../../../lib/cn": cn, "../../Agent/AgentBrandIcon": brand,
    "../../../lib/tree": { domId: prefix => prefix },
  });
  const { connectedChatProps } = await load("../components/Panels/ProjectsPanel/ConnectedJobs.tsx", {
    "@/lib/stores/remote-computers": { exchange: { device: () => ({ provider: "claude" }) } },
  });
  const label = "Are you working? ".repeat(12).trim();
  const job = { prompt: label + "\r\nMore details", name: "Studio", confirmedConfig: { provider: "codex" } };
  const render = (props, chatDetails = false) => renderToStaticMarkup(React.createElement(ProjectChatRow, {
    id: "row", focused: true, view: { chatDetails, alternatingRows: true },
    status: React.createElement("span", { id: "status" }, "Done"), ...props,
  }));
  const local = render({ chatKey: "chat", label, agent: "codex" });
  const remote = render(connectedChatProps({ ...job, incoming: false }));
  const incoming = render(connectedChatProps({ ...job, incoming: true }));
  const visible = html => html.replace(/<[^>]*>/g, "");
  assert.equal(visible(remote), visible(local));
  assert.equal(visible(remote), "OpenAI" + label + "Done");
  assert.doesNotMatch(local + incoming, /lucide-monitor/);
  assert.match(remote, /id="row-computer"[^>]*aria-label="On Studio"[^>]*text-emerald-400/);
  assert.match(remote, /row-label[^>]*truncate.*lucide-monitor.*row-status-slot.*id="status"/);
  assert.equal(remote.match(/class="[^"]+"/)[0], local.match(/class="[^"]+"/)[0]);
  assert.match(render(connectedChatProps(job), true), /break-all whitespace-normal/);
  assert.equal(connectedChatProps({ ...job, confirmedConfig: undefined }).agent, "claude");
});

test("Explorer tabs show Focus only when active and outside the Projects split", async () => {
  const layout = { left: { open: false, active: "projects" }, right: {}, projectsExplorerProjectId: "repo" };
  const projects = { projects: [], groups: [] };
  const { ViewTab } = await load("../components/Editor/ViewTab.tsx", {
    react: React, "react/jsx-runtime": runtime,
    "../../lib/stores/layout": { useLayout: select => select(layout) },
    "../../lib/stores/projects": { useProjects: select => select(projects), useAllProjectsActive: () => false },
    "../Panels/ExplorerPanel/ExplorerPanel": { ExplorerPanel: () => "Files" },
    "../Panels/ProjectsFilesPanel/ProjectsFilesPanel": { resolveProjectsExplorerTarget: () => ({}), ProjectsFilesPanel: () => "Files" },
    "../Panels/ProjectsPanel/ProjectsPanel": { ProjectsPanel: ({ focusOnly }) => focusOnly ? "Focus" : "TreeFocus" },
  });
  const render = (tool, active = true) => renderToStaticMarkup(React.createElement(ViewTab, { id: "test", tool, active, project: "repo" }));
  assert.match(render("explorer"), /FilesFocus/);
  assert.doesNotMatch(render("explorer", false), /Focus/);
  const split = render("projects");
  assert.match(split, /Files/);
  assert.equal(split.match(/Focus/g)?.length, 1);
  layout.left.open = true;
  assert.doesNotMatch(render("explorer"), /Focus/);
});

test("Focus logs match SDK exchanges, isolate completion logs and never revive cleared requests", async () => {
  const requests = [];
  const { generateFocus } = await load("./ai-chat-gateway.ts", {
    "./completion-log": logs,
    "./chat-client": { aiChatGatewayKey: async () => "secret-token" },
    ai: {
      createGateway: () => model => model,
      generateText: request => {
        const result = Promise.withResolvers();
        requests.push({ request, result });
        return result.promise;
      },
    },
  });
  const rows = logs.focusLog.useEntries.getState;
  const controller = new AbortController();
  const prompt = '[{"id":0,"title":"Build"}]';
  const pending = generateFocus("test/model", prompt, controller.signal);
  await new Promise(resolve => setImmediate(resolve));
  const { request, result } = requests[0];
  assert.equal(rows()[0].message, request.model);
  assert.equal(rows()[0].exchange.prompt, request.prompt);
  assert.equal(rows()[0].exchange.instructions, request.system);
  assert.equal(rows()[0].exchange.maxOutputTokens, request.maxOutputTokens);
  assert.equal(rows()[0].exchange.outcome, undefined);
  const failed = generateFocus("test/model", prompt, controller.signal);
  await new Promise(resolve => setImmediate(resolve));
  requests[1].result.reject({ statusCode: 429, body: "secret-token" });
  await assert.rejects(failed);
  result.resolve({ text: "malformed raw reply" });
  await pending;
  assert.equal(rows()[0].exchange.response, "malformed raw reply");
  assert.equal(rows()[1].exchange.outcome, "Rate limited (429)");
  assert.doesNotMatch(JSON.stringify(rows()), /secret-token/);
  const cancelled = generateFocus("test/model", prompt, controller.signal);
  controller.abort();
  await assert.rejects(cancelled);
  assert.equal(rows()[2].exchange.outcome, "Cancelled");
  assert.equal(logs.useCompletionLog.getState().length, 0);
  logs.logCompletion("repo", "keep");
  const late = generateFocus("test/model", prompt, new AbortController().signal);
  logs.focusLog.clear("");
  await new Promise(resolve => setImmediate(resolve));
  requests[2].result.resolve({ text: "late" });
  await late;
  assert.equal(rows().length, 0);
  assert.equal(logs.useCompletionLog.getState()[0].message, "keep");
  logs.clearCompletionLog("repo");
});

test("cross-project links survive duplicate names, ranking and local fallback", async () => {
  const opened = [];
  const make = (key, status, kind = "chat") => ({
    key, status, kind, project: "Repo", title: "Build", open: () => opened.push(key), command: "PRIVATE",
  });
  const items = focusCandidates([
    make("A", focusTerminalStatus("Complete", true), "terminal"),
    make("B", focusChatStatus(false, true)),
    make("C", focusChatStatus(true, false)),
    make("D", focusTerminalStatus("Failed (1)", true), "terminal"),
    make("E", focusChatStatus(false, false, "attention", true)),
    make("B", "question"),
  ]);
  assert.equal(items.length, 5);
  const prompt = JSON.parse(focusPrompt(items));
  assert.deepEqual(Object.keys(prompt[0]), ["id", "project", "title", "kind", "status", "action"]);
  const { rows, local } = focusRows(items, JSON.stringify([prompt[3], prompt[1], prompt[1], prompt[0]]));
  assert.equal(local, false);
  assert.deepEqual(Array.from(rows, row => row.item.key), ["C", "B", "D", "A", "E"]);
  for (const row of rows) await row.item.open();
  assert.deepEqual(opened, ["C", "B", "D", "A", "E"]);
  for (const reply of ["", "{", "null", '[{"id":99}]', '[{"id":1,"action":"Run"}]']) {
    const fallback = focusRows(items, reply);
    assert.equal(fallback.local, true);
    assert.equal(fallback.rows[0].item.key, "B");
  }
});

test("idle plans need review across projects until built or discarded", async () => {
  const first = "repo-a\0codex\0chat";
  const second = "project-b\0codex\0chat";
  const state = {
    activePlanKeys: new Set([first, second]),
    activity: {},
    hasChatWork: project => project === "repo-b",
  };
  const { usePlanChats } = await load("./agent/use-plan-chats.ts", {
    "../paths": { projectOwners: new Map([["repo-b", "project-b"]]) },
    "zustand/react/shallow": { useShallow: select => select },
    "../stores/agents": { useAgents: select => select(state) },
  });
  assert.deepEqual([...usePlanChats()], [first]);
  state.activePlanKeys.delete(first);
  state.hasChatWork = () => false;
  state.activity[second] = { activity: { kind: "running" } };
  assert.deepEqual([...usePlanChats()], []);
  state.activity[second].activity.kind = "done";
  assert.deepEqual([...usePlanChats()], [second]);
  assert.equal(focusChatStatus(false, false, "done", true, true), "plan");
  assert.equal(focusChatStatus(false, false, "attention", true, true), "plan");
  assert.equal(focusChatStatus(false, true, "running", false, true), "question");
  assert.equal(focusChatStatus(true, false, "running", false, true), "approval");
  assert.equal(focusChatStatus(false, false, "running", false, true), null);
});

test("no recommendations for saved, running, idle, reviewed or cancelled work", () => {
  for (const state of ["Saved", "Running", "Ready", "Idle", "Starting", "Exited"]) {
    assert.equal(focusTerminalStatus(state, true), null);
  }
  assert.equal(focusTerminalStatus("Complete", false), null);
  for (const kind of ["running", "idle", "cancelled", "done"]) assert.equal(focusChatStatus(false, false, kind), null);
  assert.equal(focusChatStatus(false, false, "failure"), "failure");
  assert.equal(focusRows([]).rows.length, 0);
});

test("automatic refresh skips identical or empty inputs and respects debounce and cooldown", () => {
  assert.equal(focusDelay("", "A", false, 1), null);
  assert.equal(focusDelay("A", "A", false, 1), null);
  assert.equal(focusDelay("B", "A", false, 1000, 3000), 28000);
  assert.equal(focusDelay("B", "A", false, 1000, 50000), 5000);
  assert.equal(focusDelay("A", "A", true, 1000, 3000), 0);
});

test("hidden or collapsed cleanup cancels timers and suppresses late gateway results", async () => {
  let calls = 0;
  const cancel = scheduleFocus(async () => "unexpected", 0, () => calls++, () => calls++);
  cancel();
  const started = Promise.withResolvers();
  const reply = Promise.withResolvers();
  const stop = scheduleFocus(signal => { started.resolve(signal); return reply.promise; }, 0, () => {}, () => calls++);
  const signal = await started.promise;
  stop();
  assert.equal(signal.aborted, true);
  reply.resolve("stale");
  const fallback = await new Promise(resolve => scheduleFocus(async () => { throw Error("offline"); }, 0, () => {}, resolve));
  assert.equal(fallback, "");
  assert.equal(calls, 0);
});

test("older view preferences retain their values and Focus settings round trip", async () => {
  let saved = { pinnedFirst: true, agentsOnly: true };
  const view = await load("../components/Panels/ProjectsPanel/projects-tree-view.ts", {
    "../../../lib/workspace-state": { readState: () => saved, writeState: (_, value) => { saved = value; } },
  });
  const initial = view.readProjectsTreeView();
  assert.equal("pinnedFirst" in initial, false);
  assert.equal(initial.agentsOnly, true);
  assert.equal(initial.agents, "flat");
  assert.equal(initial.tabs, "split");
  assert.equal(initial.chatSort, "tab");
  assert.equal(initial.hideTerminals, true);
  assert.equal(initial.showFocus, true);
  assert.equal(initial.chatDetails, false);
  assert.equal(initial.alternatingRows, false);
  assert.equal(initial.recentFirst, false);
  assert.equal(initial.focusCollapsed, true);
  assert.equal(initial.focusEnabled, true);
  assert.equal(initial.focusHeight, 150);
  assert.equal(initial.focusModel, "");
  view.writeProjectsTreeView({ ...initial, focusEnabled: false, focusModel: "provider/model", focusHeight: 184, focusCollapsed: false, showFocus: false });
  assert.deepEqual({ ...view.readProjectsTreeView() }, { ...saved });
});

test("Focus log follows model changes, unrelated preference edits and Automatic", async () => {
  let saved = {};
  const view = await load("../components/Panels/ProjectsPanel/projects-tree-view.ts", {
    "../../../lib/workspace-state": { readState: () => saved, writeState: (_, value) => { saved = value; } },
  });
  const hook = await load("../components/Panels/ProjectsPanel/useProjectsTreeView.ts", {
    react: React, "./projects-tree-view": view,
  });
  const { FocusLogPanelView } = await load("../components/Panels/LogsPanel/FocusLogPanelView.tsx", {
    "react/jsx-runtime": runtime,
    "../../../lib/completion-log": { focusLog: { useEntries: () => [] } },
    "../../../lib/stores/settings": { useSettings: select => select({ aiChat: { models: { vercel: "default" } } }) },
    "../ProjectsPanel/useProjectsTreeView": hook,
    "./ExchangeLog": { ExchangeLog: ({ status }) => status },
  });
  const render = () => renderToStaticMarkup(React.createElement(FocusLogPanelView, { scope: "" }));
  const updates = [];
  const stop = view.subscribeProjectsTreeView(() => updates.push(render()));
  view.writeProjectsTreeView({ focusModel: "ranker" });
  view.writeProjectsTreeView({ recentFirst: true });
  view.writeProjectsTreeView({ focusModel: "" });
  stop();
  view.writeProjectsTreeView({ focusModel: "later" });
  assert.deepEqual(updates.map(status => status.split(" · ")[0]), ["ranker", "ranker", "default"]);
  assert.match(render(), /^later ·/);
});

test("Ignore expires in one hour and never suppresses attention", async () => {
  const { FOCUS_IGNORE_MS } = await load("./projects-focus.ts");
  assert.equal(FOCUS_IGNORE_MS, 3600000);
  const item = { key: "chat", status: "complete" };
  const ignored = { chat: 100 + FOCUS_IGNORE_MS };
  assert.equal(focusCandidates([item], false, ignored, 3600099).length, 0);
  assert.equal(focusCandidates([item], false, ignored, 3600100).length, 1);
  assert.equal(focusCandidates([item], true, ignored, 3600100).length, 0);
  for (const status of ["approval", "question", "plan", "attention", "failure"]) {
    for (const filter of [true, false]) {
      assert.equal(focusCandidates([{ ...item, status }], filter, ignored, 101)[0].status, status);
    }
  }
});

test("Focus renders linked chat and build controls in local mode and hides them when collapsed", async () => {
  const planIcon = await load("../components/Agent/AgentPlanIcon.tsx", {
    "react/jsx-runtime": runtime,
    "lucide-react": await import("lucide-react"),
    "../../lib/cn": { cn: (...classes) => classes.filter(Boolean).join(" ") },
  });
  const { FocusPanelView } = await load("../components/Panels/ProjectsPanel/FocusPanelView.tsx", {
    "../../Agent/AgentPlanIcon": planIcon,
    react: React,
    "react/jsx-runtime": runtime,
    "lucide-react": await import("lucide-react"),
    "../../../lib/cn": { cn: (...classes) => classes.filter(Boolean).join(" ") },
    "../../../lib/stores/settings": { useSettings: () => "" },
    "../../../lib/projects-focus": { focusCandidates, focusPrompt, focusRows },
    "../../Splitter": { Splitter: () => null },
    "../../Settings/CompletionModelSelector": { CompletionModelSelector: () => null },
  });
  const items = focusCandidates([
    { key: "A", project: "Repo 1", title: "Build", kind: "terminal", status: "complete" },
    { key: "B", project: "Repo 2", title: "Build New Feature", kind: "chat", status: "question" },
    { key: "C", project: "Repo 3", title: "chat-id", displayTitle: "New feature", kind: "chat", status: "plan" },
  ]);
  const render = (visible, focusCollapsed, focusModel = "", focusAttentionOnly = false, focusEnabled = true) => renderToStaticMarkup(React.createElement(FocusPanelView, {
    items, visible, planCount: 1, view: { focusEnabled, focusCollapsed, focusHeight: 150, focusModel, focusAttentionOnly, focusIgnoredUntil: {} },
  }));
  const expanded = render(true, false);
  assert.equal(expanded.match(/title="Ignore for 1 hour"/g)?.length, 1);
  const filtered = render(true, false, "", true);
  assert.match(filtered, /aria-pressed="true".*Build New Feature/);
  assert.doesNotMatch(filtered, /Build complete|Ignore for 1 hour/);
  assert.match(expanded, /Local/);
  assert.match(expanded, /Disable Focus/);
  const disabled = render(true, false, "provider/model", false, false);
  assert.match(disabled, /Focus · Off.*Enable Focus/);
  assert.doesNotMatch(disabled, /projects-focus-(list|splitter|refresh|model-button|toggle|hide)/);
  assert.match(expanded, /Chat · Repo 2.*Terminal · Repo 1/);
  assert.match(expanded, /Choose Focus model/);
  assert.match(expanded, /Repo 3 · New feature — Review plan.*text-yellow-400/);
  assert.doesNotMatch(focusPrompt(items), /New feature/);
  assert.match(render(true, true), /1 plan awaiting review/);
  assert.match(render(true, true, "provider/ranker"), /Focus model: provider\/ranker/);
  assert.match(expanded, /Repo 2 · Build New Feature — Reply.*Repo 1 · Build complete — Review/);
  assert.doesNotMatch(render(true, true), /projects-focus-list/);
  assert.equal(render(false, false), "");
});
