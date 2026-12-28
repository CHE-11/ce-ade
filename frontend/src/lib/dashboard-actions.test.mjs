import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as icons from "lucide-react";
import * as jsx from "react/jsx-runtime";
import ts from "typescript";
import { createStore } from "zustand/vanilla";

async function load(path, modules = {}, globals = {}) {
  const source = await readFile(new URL(path, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports = {};
  vm.runInNewContext(outputText, {
    exports,
    require: (name) => name === "react/jsx-runtime" ? jsx : modules[name] ?? {},
    document: { getElementById: () => null },
    HTMLInputElement: class {}, HTMLTextAreaElement: class {}, AbortController, ...globals,
  });
  return exports;
}

// Exercise the controls and their handlers without a native agent, gateway or live permission request.
function renderHooks() {
  let cursor = 0;
  const slots = [];
  return {
    render: (component, props) => { cursor = 0; return component(props); },
    useState(initial) {
      const key = cursor++;
      if (!(key in slots)) slots[key] = typeof initial === "function" ? initial() : initial;
      return [slots[key], (next) => { slots[key] = typeof next === "function" ? next(slots[key]) : next; }];
    },
    useRef(current) { return this.useState({ current })[0]; },
    useCallback: (fn) => fn, useMemo: (fn) => fn(), useEffect() {},
  };
}

function find(node, id) {
  if (node?.props?.id === id || node?.props?.scope + "-question" === id) return node.props;
  const children = node?.props?.children ?? node;
  if (Array.isArray(children)) {
    for (const child of children) {
      const match = find(child, id);
      if (match) return match;
    }
  } else if (children !== node) return find(children, id);
}

function key(key, more = {}) {
  return { key, ctrlKey: true, currentTarget: { contains: () => true }, target: { closest: () => null },
    nativeEvent: {}, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...more };
}

async function loadTopBar() {
  const layout = { left: { open: false }, right: { open: false }, bottomOpen: false, railLabels: false };
  const { TopBar } = await load("../components/TopBar.tsx", {
    "../lib/cn": { cn: (...classes) => classes.filter(Boolean).join(" ") },
    "../lib/agent/waiting-requests": { useWaitingCount: () => 2 },
    "../lib/stores/settings": { useSettings: () => ({}) },
    "../lib/stores/layout": { useLayout: select => select(layout) },
    "../lib/shortcuts": { shortcutLabel: id => ({ "show-dashboard": "Ctrl+D", "quick-open": "Ctrl+P", "command-palette": "Ctrl+Shift+P" })[id] },
    "lucide-react": icons,
  });
  return { TopBar, layout };
}

test("all five top bar controls switch the current workbench and keep its editors mounted", async () => {
  const hooks = renderHooks();
  const { initialMode, useWorkspaceMode } = await load("./window-state.ts", {
    react: { ...hooks, useRef: hooks.useRef.bind(hooks) },
  });
  const { TopBar } = await loadTopBar();
  const render = () => hooks.render(useWorkspaceMode, initialMode("workspace-dumb-7"));
  let state = render();
  assert.equal(state.mode, "dumb");
  for (const mode of ["agent", "knowledge", "chat", "dumb", "dashboard", "knowledge", "agent"]) {
    const bar = TopBar({ mode: state.mode, onModeChange: state.showWorkspace });
    find(bar, "top-bar-mode-" + mode).onClick();
    state = render();
    assert.equal(state.mode, mode);
    assert.equal(state.modeRef.current, mode);
  }
  for (const mode of ["chat", "knowledge", "dumb"]) assert.ok(state.started.has(mode));
});

test("Dumb keeps temporary edits out of Chat and file history", async () => {
  const writes = [];
  const { temporaryFiles, useFiles, openFiles, updateFile, confirmFileExit } = await load("./standalone.ts", {
    zustand: await import("zustand"),
    "./paths": { sameProject: (a, b) => a === b },
    "./workspace-state": { writeState: (_, state) => writes.push(state) },
    "./git-client": { standaloneDocument: async path => ({ path, file: { text: "original" } }) },
    "@tauri-apps/plugin-dialog": { confirm: async () => false },
  });
  await openFiles(["shared.md"]);
  updateFile("shared.md", { draft: "chat" });
  const chat = useFiles.getState();
  await temporaryFiles.openFiles(["shared.md", "private.md"]);
  temporaryFiles.updateFile("shared.md", { draft: "temporary" });
  assert.equal(temporaryFiles.useFiles.getState().active, "private.md");
  assert.equal(temporaryFiles.useFiles.getState().docs.get("shared.md").draft, "temporary");
  assert.equal(useFiles.getState(), chat);
  assert.equal(chat.docs.get("shared.md").draft, "chat");
  assert.equal(writes.length, 1);
  updateFile("shared.md", { draft: "original" });
  assert.equal(await confirmFileExit(), false);
});

test("Dumb keeps drafts, active file and recents across a folder rename and a failed rename", async () => {
  const paths = await load("./paths.ts");
  const writes = [];
  const { temporaryFiles: files } = await load("./standalone.ts", {
    zustand: await import("zustand"), "./paths": paths,
    "./git-client": { standaloneDocument: async (path, change) => {
      if (change) writes.push(path);
      return { path, file: { path, text: change?.text ?? "original" } };
    } },
  });
  await files.openFiles(["/root/ab/n.md", "/root/a/n.md"]);
  files.updateFile("/root/a/n.md", { draft: "edit" });
  const move = apply => files.moveFiles("/root", [{ from: "a", to: "b" }], apply);
  await assert.rejects(move(async () => { throw Error("failed"); }), /failed/);
  assert.equal(files.useFiles.getState().active, "/root/a/n.md");
  await move(async () => files.updateFile("/root/a/n.md", { draft: "latest" }));
  const { docs, active, recent } = files.useFiles.getState();
  assert.deepEqual([...recent], ["/root/b/n.md", "/root/ab/n.md"]);
  assert.equal(active, "/root/b/n.md");
  assert.equal(docs.has("/root/a/n.md"), false);
  assert.equal(docs.get(active).draft, "latest");
  assert.equal(docs.get(active).file.path, active);
  await files.saveFile(active);
  assert.deepEqual(writes, [active]);
});

test("Dumb removes deleted files from open tabs and recents only after success", async () => {
  const { temporaryFiles: files } = await load("./standalone.ts", {
    zustand: await import("zustand"), "./paths": await load("./paths.ts"),
    "./git-client": { standaloneDocument: async path => ({ path, file: { text: "original" } }) },
  });
  await files.openFiles(["/root/ab/n.md", "/other/a/n.md", "/root/a/n.md", "/root/a/sub/x.md"]);
  files.updateFile("/root/a/sub/x.md", { draft: "edit" });
  const remove = apply => files.removeFiles("/root", "a", apply);
  await assert.rejects(remove(async () => { throw Error("locked"); }), /locked/);
  assert.equal(files.useFiles.getState().docs.get("/root/a/sub/x.md").draft, "edit");
  await remove(async () => assert.equal(files.useFiles.getState().docs.size, 4));
  const { docs, recent, active } = files.useFiles.getState();
  assert.deepEqual([...docs.keys()], ["/root/ab/n.md", "/other/a/n.md"]);
  assert.deepEqual([...recent], ["/other/a/n.md", "/root/ab/n.md"]);
  assert.equal(active, "/other/a/n.md");
  await files.removeFiles("/root", "ab/n.md", async () => {});
  assert.equal(files.useFiles.getState().active, active);
});

test("Chat questions follow open tabs from running to unread and disappear after viewing", async () => {
  const cleanup = [], opened = [];
  const paths = await load("./paths.ts", { "./tree": { normalizePath: path => path } });
  const { useChatQuestions, usePublishChatQuestions } = await load("../components/ChatMode/useChatQuestions.ts", {
    react: { useRef: current => ({ current }), useLayoutEffect: run => cleanup.push(run()) },
    zustand: { create: createStore }, "@/lib/paths": paths,
  });
  const { DashboardQuestions, useDashboardQuestions } = await load("../components/DashboardTab/DashboardQuestions.tsx", {
    "../ChatMode/useChatQuestions": { useChatQuestions: useChatQuestions.getState },
    "./dashboard-cards": await load("../components/DashboardTab/dashboard-cards.ts"),
    "./DashboardParts": { Section: ({ children }) => children },
    "@/lib/paths": paths, "@/lib/cn": { cn: (...args) => args.join(" ") }, "lucide-react": icons,
  });
  const local = createStore(() => ({ phase: "preparing", sendingDraft: "Follow-up?", draft: "Private draft", tabOptions: {} }));
  const managed = createStore(() => ({ phase: "idle", draft: "Unsent" }));
  usePublishChatQuestions("local", [{ key: "one", project: "repo" }], new Map([["one", { useAiChat: local }]]),
    () => opened.push("local"), key => opened.push(key));
  usePublishChatQuestions("managed", [{ key: "two", project: "a" }, { key: "three", project: "a", id: "saved" }],
    new Map([["two", { useAiChat: managed }]]), () => opened.push("managed"), key => opened.push(key),
    { a: [{ id: "closed", unread: true }, { id: "saved", title: "Restored", unread: true }] });
  const rows = filters => useDashboardQuestions({ projects: [{ id: "p", path: "repo" }] }, { query: "", ...filters });
  assert.deepEqual(Array.from(rows(), row => row.prompt), ["Restored", "Follow-up?"]);
  assert.equal(rows({ filter: "attention" }).length, 1);
  assert.equal(rows({ projectId: "p" })[0].status, "Running");
  const view = () => DashboardQuestions({ rows: rows() });
  find(view(), "dashboard-question-managed-three").onClick();
  assert.deepEqual(opened, ["three", "managed"]);
  const conversation = { messages: [], model: "model", unread: true };
  local.setState({ phase: "idle", replyOutcome: "done", conversation });
  assert.equal(rows({ query: "FOLLOW" })[0].status, "Finished");
  const markup = renderToStaticMarkup(view());
  assert.match(markup, /Finished.*Unread/);
  assert.doesNotMatch(markup, /Private draft|Unsent/);
  find(view(), "dashboard-question-local-one").onClick();
  assert.deepEqual(opened, ["three", "managed", "one", "local"]);
  local.setState({ conversation: { ...conversation, unread: false } });
  assert.equal(rows({ projectId: "p" }).length, 0);
  cleanup.forEach(stop => stop?.());
  local.setState({ phase: "waiting" });
  assert.equal(view(), null);
});

test("the Dashboard segment selects a workspace and carries the waiting count and shortcut", async () => {
  let mode = "agent";
  const { TopBar, layout } = await loadTopBar();
  const render = () => TopBar({ mode, onModeChange: next => { mode = next; } });
  const iconsOnly = render();
  layout.railLabels = true;
  const labeled = render();
  for (const mode of ["dashboard", "agent", "chat", "knowledge", "dumb"]) {
    const id = `top-bar-mode-${mode}`;
    assert.ok(find(iconsOnly, id + "-icon"));
    assert.ok(find(iconsOnly, id)["aria-label"]);
    assert.equal(find(iconsOnly, id + "-label"), undefined);
    assert.ok(find(labeled, id + "-label"));
  }
  const button = find(render(), "top-bar-mode-dashboard");
  assert.equal(button["aria-pressed"], false);
  assert.match(button.title, /Dashboard.*2 requests waiting.*Ctrl\+D/);
  assert.equal(find(render(), "top-bar-dashboard-badge").children, 2);
  button.onClick();
  assert.equal(mode, "dashboard");
  assert.equal(find(render(), "top-bar-mode-dashboard")["aria-pressed"], true);
  assert.equal(find(render(), "top-bar-mode-agent")["aria-pressed"], false);
  assert.equal(find(render(), "top-bar-quick-open"), undefined);
  find(render(), "top-bar-mode-agent").onClick();
  assert.ok(find(render(), "top-bar-quick-open"));
});

test("Knowledge top bar offers file search and commands with a vault and no Agent project", async () => {
  const { TopBar } = await loadTopBar();
  const { KnowledgePalette } = await load("../components/KnowledgeMode/KnowledgePalette.tsx", {
    react: React, "@/lib/cn": { cn: () => "" }, "@/lib/commands": { fuzzyScore: () => 1 },
  });
  const renderPalette = mode => renderToStaticMarkup(React.createElement(KnowledgePalette, {
    open: true, mode, loadingFiles: false, items: [
      { id: "file", group: "Files", label: "Diary.md" },
      { id: "command", group: "Commands", label: "Open graph" },
    ],
  }));
  const render = hasVault => TopBar({
    mode: "knowledge", hasVault, active: null,
    onQuickOpen: () => renderPalette("files"), onCommands: () => renderPalette("commands"),
  });
  const bar = render(true);
  const search = find(bar, "top-bar-knowledge-quick-open");
  const commands = find(bar, "top-bar-knowledge-commands");
  assert.equal(search.disabled, false);
  assert.equal(commands.disabled, false);
  assert.match(search.title, /Search files.*Ctrl\+P/);
  assert.match(commands.title, /Ctrl\+Shift\+P/);
  assert.equal(find(bar, "top-bar-deep-search"), undefined);
  const files = search.onClick();
  assert.match(files, /Diary\.md/);
  assert.doesNotMatch(files, /Open graph/);
  const actions = commands.onClick();
  assert.match(actions, /Open graph/);
  assert.doesNotMatch(actions, /Diary\.md/);
  assert.equal(find(render(false), search.id).disabled, true);
  assert.equal(find(render(false), commands.id).disabled, true);
  assert.ok(find(TopBar({ mode: "agent" }), "top-bar-deep-search"));
});

test("the Dashboard reveals Agent only after a project or chat opens successfully", async () => {
  const project = { id: "p", path: "project" };
  let opened = false;
  let switches = 0;
  const { useDashboard } = await load("../components/DashboardTab/useDashboard.ts", {
    react: renderHooks(),
    "../../lib/stores/projects": { useProjects: select => select({ groups: [], groupPaths: {} }) },
    "../../lib/stores/agents": { useAgents: select => select({ pendingPermissions: {}, pendingQuestions: {} }) },
    "../../lib/open-project": { openSavedProject: async id => id === project.id && opened },
    "../Panels/ProjectsPanel/useProjectChats": { useProjectChats: () => ({
      projects: [project], ordered: [], customAgents: [],
      openChat: async (place, agent, name) => place === project && agent === "agent" && name === "chat" && opened,
    }) },
    "./dashboard-state": { useDashboardState: () => ({}) },
    "./review-queue": { orderReviews: items => items },
  });
  const data = useDashboard(() => { switches++; });
  await data.openProject(project.id);
  await data.openChatAt(project.id, "agent", "chat");
  assert.equal(switches, 0);
  opened = true;
  await data.openChatAt(null, "agent", "chat");
  assert.equal(switches, 0);
  await data.openChatAt(project.id, "agent", "chat");
  assert.equal(switches, 1);
  await data.openProject(project.id);
  assert.equal(switches, 2);
});

test("running tasks update across projects and only open the selected live terminal", async () => {
  const hooks = renderHooks();
  const runs = {};
  const events = [];
  const terminals = [{ project: "/b", task: "Dev", taskRunId: 2, key: "tab", sessionKey: "session" }];
  const store = state => Object.assign(select => select(state), { getState: () => state });
  const { DashboardTasks } = await load("../components/DashboardTab/DashboardTasks.tsx", {
    react: hooks, "lucide-react": icons,
    "../../lib/stores/tasks": { useTasks: store({ runs }) },
    "../../lib/stores/terminals": { useTerminals: store({ terminals, activate: (path, key) => events.push([path, key]) }) },
    "../../lib/stores/layout": { useLayout: store({ showTool: tool => events.push(tool) }) },
    "../../lib/stores/toasts": { toastInfo: message => events.push(message) },
    "../../lib/open-project": { openSavedProject: async id => { events.push(id); return true; } },
    "../../lib/paths": { projectKey: path => path },
  }, { document: { getElementById: () => ({ isConnected: true, focus() {} }) } });
  const places = ["a", "b"].map(id => ({ id, name: id.toUpperCase(), path: "/" + id }));
  const render = () => hooks.render(DashboardTasks, { places, onShowAgent: () => events.push("agent") });
  const open = () => find(render(), "dashboard-tasks").onClick({ currentTarget: { getBoundingClientRect: () => ({ right: 1, bottom: 2 }) } });
  const row = key => "dashboard-task-" + encodeURIComponent(key);
  open();
  assert.ok(find(render(), "dashboard-tasks-empty"));
  runs["/a\nDev"] = { running: true, generation: 1, state: "starting" };
  runs["/b\nDev"] = { running: true, generation: 2, state: "ready" };
  runs["/b\nDone"] = { running: false, generation: 3 };
  assert.equal(find(render(), "dashboard-tasks-count").children, 2);
  assert.equal(find(render(), row("/a\nDev")).disabled, true);
  assert.equal(find(render(), row("/b\nDev") + "-status").children, "Ready");
  await find(render(), row("/b\nDev")).onClick();
  assert.deepEqual(events, ["b", "terminal", ["/b", "tab"], "agent"]);
  open();
  const opening = find(render(), row("/b\nDev")).onClick();
  runs["/b\nDev"] = { running: true, generation: 4 };
  await opening;
  assert.deepEqual(events.slice(4), ["b", "This task is no longer running."]);
});

test("approval errors and gateway timeouts are toasted, while superseded checks stay silent", async () => {
  const notices = [];
  const ask = await load("./approval-ask.ts", { "./completion-log": { redactLogText: text => text } });
  let review;
  const { checkApproval, useDashboardState } = await load("../components/DashboardTab/dashboard-state.ts", {
    zustand: { create: createStore },
    "../../lib/stores/agents": { useAgents: { subscribe() {} } },
    "../../lib/stores/toasts": { toastError: message => notices.push(message) },
    "../../lib/approval-ask": { approvalReviewError: ask.approvalReviewError, approvalCommand: () => ({}), approvalAskPrompt: () => "Review" },
    "../../lib/ai-chat-gateway": { generateApprovalReview: () => review() },
  });
  const check = () => checkApproval({ requestId: "a" }, "Review?", "test-model", "");
  const result = () => useDashboardState.getState().checks.a;
  review = async () => { throw Object.assign(new Error("Model unavailable"), { statusCode: 404 }); };
  await check();
  assert.equal(result().status, "error");
  assert.equal(result().message, "HTTP 404 · Model unavailable");
  assert.deepEqual(notices, [result().message]);
  review = async () => { throw new DOMException("Gateway deadline exceeded", "TimeoutError"); };
  await check();
  assert.match(result().message, /timed out.*Gateway deadline exceeded/);
  assert.equal(notices[1], result().message);
  const stale = check();
  review = async () => "Verdict: unclear";
  await Promise.all([stale, check()]);
  assert.equal(notices.length, 2);
  assert.equal(result().status, "done");
});

const preview = await load("./permission-preview.ts");
async function reviewFixture(kind, fields = {}) {
  const hooks = renderHooks();
  hooks.useRef = hooks.useRef.bind(hooks);
  const calls = [];
  const state = { pendingPermissions: {}, pendingQuestions: {}, respondPermission: async (...args) => calls.push(args),
    respondQuestion: async (...args) => calls.push(args) };
  const request = { requestId: "req", turnId: "turn", project: "other", agent: "claude", session: "one",
    toolCall: { kind: "execute", rawInput: { command: "pnpm test" } },
    questions: [{ id: "q", question: "Which one?", options: [{ label: "Release" }, { label: "Debug" }] }], ...fields };
  const source = kind === "approval" ? state.pendingPermissions : state.pendingQuestions;
  source.req = request;
  const cn = { cn: (...args) => args.filter(Boolean).join(" ") };
  const modules = {
    react: hooks, "../../lib/cn": cn, "../../lib/permission-preview": preview,
    "../../lib/stores/agents": { useAgents: { getState: () => state } },
    "../../lib/stores/settings": { useSettings: (select) => select({ agents: {} }) },
    "./dashboard-state": { useDashboardState: (select) => select({ checks: {} }) },
  };
  const cards = await load("../components/DashboardTab/ReviewCard.tsx", modules);
  const actions = { blocked: () => null, answer: async (_id, _outcome, send) => { await send(); return null; } };
  const props = { id: "review", item: { kind, id: "req", request, chat: {} }, actions, tabbable: true };
  const render = () => hooks.render(kind === "approval" ? cards.ApprovalCard : cards.QuestionCard, props);
  return { actions, render, calls, source, request, props, cn };
}

test("approvals send the displayed request once, ignore held keys and respect the movement guard", async () => {
  const { render, actions, calls } = await reviewFixture("approval");
  const card = render();
  card.props.onKeyDown(key("Enter", { repeat: true }));
  actions.blocked = () => "The list moved";
  find(card, "review-allow").onClick();
  assert.equal(calls.length, 0);
  actions.blocked = () => null;
  card.props.onKeyDown(key("Enter"));
  find(card, "review-deny").onClick();
  assert.deepEqual(calls, [["turn", "req", true, "once"]]);
});

test("deny is scoped to the original turn and a stale request can never send a decision", async () => {
  const { render, source, calls } = await reviewFixture("approval");
  const card = render();
  delete source.req;
  card.props.onKeyDown(key("Enter"));
  assert.equal(calls.length, 0);
  const next = await reviewFixture("approval");
  next.render().props.onKeyDown(key("Backspace"));
  assert.deepEqual(next.calls, [["turn", "req", false, "deny"]]);
});

test("an approval shortcut inside the AI dialog does not approve the command", async () => {
  const { render, calls } = await reviewFixture("approval");
  render().props.onKeyDown(key("Enter", { target: { closest: () => ({ role: "dialog" }) } }));
  assert.equal(calls.length, 0);
});

test("a standalone terminal task offers no turn-wide or chat-wide decision", async () => {
  const { render } = await reviewFixture("approval", { source: "task", turnId: null, agent: null, session: null });
  find(render(), "review-more").onClick({ currentTarget: { getBoundingClientRect: () => ({ right: 100, bottom: 100 }) } });
  const menu = render();
  assert.equal(find(menu, "review-menu-chat"), undefined);
  assert.equal(find(menu, "review-menu-turn"), undefined);
  assert.ok(find(menu, "review-menu-project"));
});

test("the embedded question submits a selection and note to its request, or skips it", async () => {
  const { render, calls, cn } = await reviewFixture("question");
  const hooks = renderHooks();
  hooks.useRef = hooks.useRef.bind(hooks);
  const { AgentQuestionCard } = await load("../components/Agent/AgentQuestionCard.tsx", { react: hooks, "../../lib/cn": cn });
  const props = find(render(), "review-question");
  const question = () => hooks.render(AgentQuestionCard, props);
  assert.ok(find(question(), "review-agent-question-submit").disabled);
  question().props.onKeyDown(key("2", { ctrlKey: false }));
  find(question(), "review-agent-question-add-note").onClick();
  find(question(), "review-agent-question-note-input").onChange({ target: { value: "  Keep symbols  " } });
  question().props.onKeyDown(key("Enter"));
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [["req", [{ id: "q", question: "Which one?", selected: ["Debug"], other: null }], false, "Keep symbols"]]);
  const other = await reviewFixture("question");
  find(other.render(), "review-question").onSkip();
  assert.deepEqual(JSON.parse(JSON.stringify(other.calls)), [["req", [], true]]);
});

test("sending a reply rechecks the saved record and plan after the asynchronous history read", async () => {
  const calls = [];
  const ref = { project: "other", agent: "claude", session: "same", recordId: "original" };
  let recordId = "replacement";
  let plan = { turnId: "p1", markdown: "Plan" };
  const messages = await load("./agent/chat-message.ts", {
    "../stores/agents": {
      useAgents: { getState: () => ({ projectSessions: () => ({}), remotePrompt: (...args) => { calls.push(args); return true; } }) },
      historyItems: (items) => items, sessionKey: () => "key", savedPlans: () => ({ active: plan }),
    },
    "../agent-client": { agentSessionHistory: async () => [], agentSessions: async () => [{ name: "same", recordId }] },
  });
  await assert.rejects(messages.sendChatMessage(ref, "hi"), /no longer available/);
  recordId = ref.recordId;
  const build = messages.sendChatMessage(ref, "", { plan, build: true });
  plan = { ...plan, markdown: "Revised" };
  await assert.rejects(build, /plan changed/);
  assert.equal(calls.length, 0);
  await messages.sendChatMessage(ref, "continue");
  assert.deepEqual(calls[0].slice(0, 5), ["other", "claude", "same", "original", "continue"]);
});

test("the Board routes a waiting card to review without a one-click approval", async () => {
  const review = [];
  const hooks = renderHooks();
  const { DashboardCardActions } = await load("../components/DashboardTab/DashboardCardActions.tsx");
  const props = { id: "card", card: { reviewId: "req", permissionRequestId: "req", approval: true }, onReview: () => review.push("req") };
  const action = hooks.render(DashboardCardActions, props);
  assert.equal(find(action, "card-allow"), undefined);
  find(action, "card-review").onClick();
  assert.deepEqual(review, ["req"]);
});

test("the Dashboard renders a command and an answer form together even without any saved chats", async () => {
  const modules = {
    react: React, "lucide-react": icons, "../../lib/cn": await load("./cn.ts", {
      clsx: await import("clsx"), "tailwind-merge": await import("tailwind-merge"),
    }),
    "../../lib/permission-preview": preview,
    "../../lib/command-risks": await load("./command-risks.ts"),
    "../../lib/stores/settings": { useSettings: (select) => select({ agents: {} }) },
    "./dashboard-state": { useDashboardState: (select) => select({ checks: {} }) },
    "./review-queue": await load("../components/DashboardTab/review-queue.ts"),
    "./clock": { useClock: () => 60000 },
    "../Agent/AgentBrandIcon": { hasAgentBrand: () => false },
  };
  modules["../Button"] = await load("../components/Button.tsx", { ...modules, "../lib/cn": modules["../../lib/cn"] });
  modules["../Agent/AgentQuestionCard"] = await load("../components/Agent/AgentQuestionCard.tsx", modules);
  for (const name of ["DashboardParts", "ApprovalDetails", "ReviewCard", "ReviewQueue"]) {
    modules["./" + name] = await load("../components/DashboardTab/" + name + ".tsx", modules);
  }
  const chat = { projectName: "App", title: "Test workspace" };
  const items = [
    { kind: "approval", id: "a/b", since: 0, chat, request: { requestId: "a/b", toolCall: { rawInput: { command: "git push origin main" } } } },
    { kind: "question", id: "a-b", since: 300, chat, request: { requestId: "a-b", questions: [{ id: "q", question: "Which release?", options: [] }] } },
  ];
  const render = (matches) => renderToStaticMarkup(React.createElement(modules["./ReviewQueue"].ReviewQueue, { id: "inbox", items, matches }));
  const html = render(() => true);
  for (const text of ["git push origin main", "Allow once", "Deny", "Check with AI", "Which release?", "Submit", "Skip"]) assert.ok(html.includes(text), text);
  const ids = Array.from(html.matchAll(/ id="([^"]+)"/g), (match) => match[1]);
  assert.equal(new Set(ids).size, ids.length);
  const hidden = render(() => false);
  assert.match(hidden, /2 waiting requests are/);
  assert.match(hidden, /Show all/);
  assert.doesNotMatch(hidden, /All caught up/);
});

test("Insights renders saved local turns, partial coverage and an empty project without polling accounts", async () => {
  const now = Date.now();
  const turns = [1, 2].map((n) => ({ turnId: "turn-" + n, startedAt: now - n, durationMs: 7000, status: "done",
    toolCalls: { read: 1 }, model: "Build model", usage: n === 1 ? { total: 20 } : {} }));
  const modules = {
    react: React, "lucide-react": icons, "../../lib/cn": { cn: (...args) => args.filter(Boolean).join(" ") },
    "../../lib/chat-stats": await load("./chat-stats.ts"),
    "../../lib/agent-models": { BUILTIN_AGENTS: ["codex"] },
    "../../lib/paths": { projectOwner: () => "saved-id" },
    "../../lib/workspace-state": { stateEntries: () => [["chat-stats:saved-id", { chat: { agent: "codex", session: "one", turns } }]] },
    "../Agent/AgentBrandIcon": { hasAgentBrand: () => false },
    "./clock": { useClock: () => now }, "./insights": await load("../components/DashboardTab/insights.ts"),
  };
  for (const name of ["DashboardCharts", "DashboardParts", "DashboardInsights"]) {
    modules["./" + name] = await load("../components/DashboardTab/" + name + ".tsx", modules);
  }
  const data = { places: [{ id: "app", name: "App", path: "repo" }], labelOf: () => "Codex" };
  const render = (projectId, measure) => renderToStaticMarkup(React.createElement(modules["./DashboardInsights"].DashboardInsights, {
    id: "insights", data, settings: { measure, period: 7, showLimits: false }, projectId,
  }));
  const html = render("app", "tokens");
  for (const text of ["Reported for 1 of 2 turns", "Tokens by provider", "Build model", "Turn starts by local time", "Codex"]) assert.ok(html.includes(text), text);
  assert.match(render("app", "cost"), /No provider reported cost/);
  assert.match(render("other", "turns"), /No finished turns/);
});

test("a live session with a reused name cannot supply another record's preview", async () => {
  const live = { historyLoaded: true, recordId: "new", running: {}, items: [{ kind: "message", text: "wrong" }] };
  const messages = await load("./agent/chat-message.ts", {
    "../stores/agents": {
      useAgents: { getState: () => ({ projectSessions: () => ({ chat: live }) }) },
      historyItems: (items) => items, sessionKey: () => "chat",
    },
    "../agent-client": { agentSessionHistory: async () => [{ kind: "message", text: "saved" }] },
  });
  const chat = { project: "project", agent: "agent", session: "chat", recordId: "old" };
  assert.equal((await messages.chatItems(chat))[0].text, "saved");
  assert.equal(messages.liveChat({ ...chat, recordId: "new" }), live);
});
