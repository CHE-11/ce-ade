import assert from "node:assert/strict";
import test from "node:test";
import { failedChatStart } from "./project-chat-drafts.ts";
import { restoreTabs, selectChat, closeChat, UNFILED, chatRows, chatAttachment, openBlankChat } from "./stores/chat-mode.ts";

test("New chat moves an empty tab to the end without disturbing stored or live work", () => {
  const state = selectChat(restoreTabs([]), UNFILED, "saved");
  const [blank, saved] = state.tabs;
  const live = { phase: "idle", attachments: [], fileEdits: [] };
  const sessions = new Map([[blank.key, { useAiChat: { getState: () => live } }]]);
  const reused = openBlankChat(state, UNFILED, sessions);
  assert.deepEqual(reused.tabs, [saved, blank]);
  assert.equal(reused.active, blank.key);
  assert.equal(openBlankChat(reused, UNFILED, sessions).tabs.length, 2);
  for (const change of [{ draft: " " }, { draftTitle: "Named" }, { attachments: [{}] }, { project: "other" }]) {
    const restored = { ...state, tabs: [{ ...blank, ...change }, saved] };
    assert.equal(openBlankChat(restored, UNFILED, new Map()).tabs.length, 3);
  }
  for (const change of [{ draft: "unsent" }, { conversation: {} }, { attachments: [{}] }, { importing: 1 },
    { phase: "preparing" }, { openingId: "loading" }, { fileEdits: [{}] }, { error: "retry" }]) {
    sessions.set(blank.key, { useAiChat: { getState: () => ({ ...live, ...change }) } });
    assert.equal(openBlankChat(state, UNFILED, sessions).tabs.length, 3);
  }
});

test("Repeated New Chat actions reuse one editor tab before and after provisioning and flush live edits", async () => {
  const { createStore } = await import("zustand/vanilla");
  const window = Object.assign(new EventTarget(), { setTimeout: () => 0 });
  const globals = { window, Event, CustomEvent, crypto, performance };
  const values = new Map();
  const workspace = {
    beforeWorkspaceFlush() {},
    flushWorkspaceState() {},
    readState: (key, fallback) => values.get(key) ?? fallback,
    writeState: (key, value) => values.set(key, value),
  };
  const paths = await loadHelper("paths", {}, globals);
  const context = await loadHelper("agent-context", {}, globals);
  const imports = {
    zustand: { create: createStore },
    "../paths": paths,
    "../monaco/view-state": { dropViewState() {}, moveViewState() {} },
    "../runtime/resource-subscriptions": { resourceSubscriptions() {} },
    "../workspace-state": workspace,
    "../interaction-metrics": { beginInteraction() {} },
  };
  const editor = await loadHelper("stores/editor", imports, globals);
  const useSettings = createStore(() => ({ agents: { models: {}, thinking: {}, modelThinking: {}, customAgents: [], enabledAgents: null, agentOrder: [] } }));
  let provisions = 0;
  const errors = [];
  const agents = await loadHelper("stores/agents", {
    ...imports, "./editor": editor,
    "../performance/history-retention": await loadHelper("performance/history-retention"),
    "../agent-summary": await loadHelper("agent-summary"),
    "./settings": { useSettings },
    "../agent-continue": await loadHelper("agent-continue", {
      "./agent-mentions": { formatChatTranscript: items => items.filter(item => item.kind === "user" || item.kind === "message").map(item => `${item.kind === "user" ? "User" : "Assistant"}:\n${item.text ?? ""}`).join("\n\n") },
      "./agent-models": await import("./agent-models.ts"),
    }),
    "../agent-models": await import("./agent-models.ts"),
    "../agent-work-modes": { workModeOf: id => ({ id: id ?? "agent" }) },
    "../agent-modes": { isSimpleMode: mode => mode === "simple" },
    "../agent-activity": { activityKey: (...parts) => parts.join("/") },
    "../tree": { messageOf: error => error.message },
    "./toasts": { toastError: (...args) => errors.push(args) },
    "../agent-client": { newAgentSession: async (_project, agent) => {
      if (agent === "claude") throw new Error("Sign in first");
      return { recordId: String(++provisions) };
    } },
  }, globals);
  editor.useEditor.setState({ project: "p" });
  agents.useAgents.setState({ project: "p" });
  const agentContinue = await loadHelper("agent-continue", {
    "./agent-mentions": { formatChatTranscript: items => items.filter(item => item.kind === "user" || item.kind === "message").map(item => `${item.kind === "user" ? "User" : "Assistant"}:\n${item.text ?? ""}`).join("\n\n") },
    "./agent-models": await import("./agent-models.ts"),
  });
  const continueChat = await loadHelper("continue-agent-chat", {
    "./agent-models": await import("./agent-models.ts"),
    "./agent-continue": agentContinue,
    "./paths": paths,
    "./stores/agents": agents, "./stores/editor": editor, "./stores/settings": { useSettings },
  }, globals);
  const { openNewAgentChat, switchAgentProvider, applyAgentPreset } = await loadHelper("reuse-editor-tab", {
    "./agent-summary": await loadHelper("agent-summary"),
    "./chat-projects": { chatProjects: () => [], scopeKey: (...parts) => parts.join("/") },
    "./agent-models": await import("./agent-models.ts"),
    "./agent-continue": agentContinue,
    "./continue-agent-chat": continueChat,
    "./agent-modes": { isSimpleMode: mode => mode === "simple" },
    "./stores/settings": { useSettings }, "./stores/editor": editor, "./stores/agents": agents, "./agent-context": context,
    "./paths": paths, "./workspace-state": workspace,
  }, globals);
  const group = () => editor.useEditor.getState().groups[0];
  const first = openNewAgentChat("codex");
  assert.ok(first);
  assert.equal(openNewAgentChat("codex", group().id), first);
  await new Promise(resolve => setImmediate(resolve));
  const file = editor.useEditor.getState().openFile("file.txt");
  assert.equal(openNewAgentChat("codex"), first);
  assert.deepEqual([...group().tabs], [file, first]);
  assert.equal(provisions, 1);
  const { name } = agents.useAgents.getState().active;
  const key = agents.composerDraftKey("p", "codex", name);
  let live = "unsent";
  window.addEventListener(context.AGENT_FLUSH_DRAFT_EVENT, () => values.set(key, live));
  const second = openNewAgentChat("codex");
  assert.notEqual(second, first);
  assert.equal(openNewAgentChat("codex"), second);
  live = "";
  assert.equal(openNewAgentChat("codex"), first);
  assert.equal(group().active, first);
  assert.equal(provisions, 2);
  const other = openNewAgentChat("claude", group().id);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(group().active, other);
  assert.ok(group().tabs.includes(first));
  const tab = editor.useEditor.getState().tabs[other];
  assert.notEqual(tab.session, "main");
  const state = agents.useAgents.getState().states[agents.sessionKey("claude", tab.session)];
  assert.equal(failedChatStart(state), true);
  assert.equal(failedChatStart({ ...state, recordId: "saved" }), false);
  assert.deepEqual(errors, [["Sign in first", "Could not start claude chat"]]);

  editor.useEditor.getState().activate(first, group().id);
  const source = { agent: "codex", session: name };
  const from = agents.sessionKey("codex", name);
  const files = { context: [{ id: "file" }], media: [{ id: "image", previewUrl: "blob:preview" }] };
  agents.useAgents.setState({ attachments: { [from]: files } });
  live = "last keystroke ";
  assert.equal(switchAgentProvider("p", source, "codex"), undefined);
  const preset = { name: "Review", provider: "other", model: "review-model", thinking: "high" };
  agents.useAgents.getState().setWorkMode("ask", source);
  applyAgentPreset("p", source, preset);
  const moved = group().active;
  const next = editor.useEditor.getState().tabs[moved];
  const to = agents.sessionKey("other", next.session);
  const nextKey = agents.composerDraftKey("p", "other", next.session);
  const current = () => agents.useAgents.getState().states[to];
  assert.equal(current().model, preset.model);
  assert.equal(current().thinking, "high");
  assert.equal(current().workMode, "ask");
  applyAgentPreset("p", next, { ...preset, mode: "simple" });
  assert.equal(current().workMode, "simple");
  applyAgentPreset("p", next, { ...preset, model: "draft", thinking: "low" });
  assert.equal(current().workMode, "simple");
  assert.equal(current().model, "draft");
  assert.equal(current().thinking, "low");
  applyAgentPreset("different", next, preset);
  assert.equal(current().model, "draft");
  await agents.useAgents.getState().setModel("manual", next);
  assert.equal(current().thinking, null);
  assert.equal(group().active, moved);
  assert.ok(!group().tabs.includes(first));
  assert.equal(values.get(key), "");
  assert.equal(values.get(nextKey), live);
  assert.equal(agents.useAgents.getState().attachments[from], undefined);
  assert.equal(agents.useAgents.getState().attachments[to], files);

  live = "";
  agents.useAgents.getState().states[to].items.push({ kind: "user", text: "earlier" });
  applyAgentPreset("p", next, { ...preset, provider: "codex", mode: "my-review" });
  const continued = group().active;
  const continuedTab = editor.useEditor.getState().tabs[continued];
  assert.equal(continuedTab.agent, "codex");
  const destination = agents.useAgents.getState().states[agents.sessionKey("codex", continuedTab.session)];
  assert.equal(destination.model, preset.model);
  assert.equal(destination.thinking, preset.thinking);
  assert.equal(destination.workMode, "my-review");
  assert.equal(agents.savedWorkMode("p", "codex", continuedTab.session), "my-review");
  assert.notEqual(continuedTab.session, editor.useEditor.getState().tabs[second]?.session);
  assert.ok(!group().tabs.includes(moved));
  assert.match(agents.useAgents.getState().states[agents.sessionKey("codex", continuedTab.session)].continuedContext, /earlier/);
  assert.equal(agents.useAgents.getState().states[agents.sessionKey("codex", continuedTab.session)].continuationPending, true);
  const reused = continuedTab;
  assert.equal(agents.useAgents.getState().attachments[agents.sessionKey("codex", reused.session)], files);

  values.set(agents.composerDraftKey("p", "codex", reused.session), "");
  const attachmentsOnly = switchAgentProvider("p", { agent: "codex", session: reused.session }, "other");
  const last = editor.useEditor.getState().tabs[attachmentsOnly];
  assert.equal(last.agent, "other");
  assert.match(agents.useAgents.getState().states[agents.sessionKey("other", last.session)].continuedContext, /earlier/);
  assert.equal(agents.useAgents.getState().attachments[agents.sessionKey("other", last.session)], files);

  editor.useEditor.getState().activate(file, group().id);
  editor.useEditor.getState().followQueuedProvider("p", "other", last.session, "codex", "queued");
  assert.equal(group().active, file);
  assert.ok(editor.agentTabFor(editor.useEditor.getState().tabs, "codex", "queued"));
  assert.equal(editor.agentTabFor(editor.useEditor.getState().tabs, "other", last.session), null);
});

test("Editor tab actions move only matching, untouched tabs in the requested pane", async () => {
  const group = { id: "g", tabs: ["chat", "term", "web", "file"] };
  const session = { historyLoaded: true, items: [], queue: [], recordId: "new" };
  const agents = { project: "p", sessions: [], states: { chat: session }, attachments: {}, select() {} };
  const tabs = {
    chat: { kind: "agent", agent: "a", session: "chat" },
    term: { kind: "terminal", cwd: "p", program: "sh" },
    web: { kind: "browser", key: "key", url: "" },
    file: { kind: "file" },
  };
  const editor = {
    project: "p", groups: [group], tabs,
    moveTab(id) { group.tabs = [...group.tabs.filter(key => key !== id), id]; },
    activate(id) { group.active = id; },
  };
  let draft = " ";
  const input = { value: "query" };
  const { reuseEditorTab } = await loadHelper("reuse-editor-tab", {
    "./chat-projects": { chatProjects: () => [], scopeKey: (...parts) => parts.join("/") },
    "./paths": { sameProject: (a, b) => a === b },
    "./stores/editor": { useEditor: { getState: () => editor } },
    "./stores/agents": { useAgents: { getState: () => agents }, sessionKey: (_, name) => name, composerDraftKey: () => "draft" },
    "./workspace-state": { readState: () => draft },
  }, { document: { getElementById: () => input }, requestAnimationFrame() {} });
  const chat = { kind: "agent", agent: "a" };
  const terminal = { kind: "terminal", shell: "sh" };
  const browser = { kind: "browser" };
  assert.equal(reuseEditorTab("g", chat), undefined);
  draft = "";
  agents.attachments.chat = { media: [{}], context: [] };
  assert.equal(reuseEditorTab("g", chat), undefined);
  delete agents.attachments.chat;
  session.items.push({});
  assert.equal(reuseEditorTab("g", chat), undefined);
  session.items.pop();
  assert.equal(reuseEditorTab("g", browser), undefined);
  input.value = "";
  assert.equal(reuseEditorTab("g", { ...terminal, shell: "bash" }), undefined);
  tabs.term.used = true;
  assert.equal(reuseEditorTab("g", terminal), undefined);
  tabs.term.used = false;
  for (const [request, id] of [[chat, "chat"], [terminal, "term"], [browser, "web"]]) {
    assert.equal(reuseEditorTab("other", request), undefined);
    assert.equal(reuseEditorTab("g", request), id);
    assert.equal(group.active, id);
    assert.equal(group.tabs.at(-1), id);
  }
  assert.deepEqual(group.tabs, ["file", "chat", "term", "web"]);
});

test("New terminal reuses only untouched matching shells and keeps the same process key", async () => {
  let state;
  const { useChatToolTabs } = await loadHelper("../components/ChatMode/ChatModeToolTabs", {
    react: { useCallback: fn => fn, useState: initial => [state ??= initial, update => { state = update(state); }] },
    "@/lib/browser-address": { newBrowserKey: () => "web", BROWSER_TAB_LIMIT: 8 },
  }, { crypto }, ".tsx");
  const tools = useChatToolTabs();
  const options = { cwd: "a", shell: "pwsh", title: "Terminal" };
  tools.openTerminal(options);
  const first = state.active;
  tools.openBrowser();
  tools.openTerminal(options);
  assert.deepEqual([...state.tabs.map(tab => tab.id)], ["web", first]);
  assert.equal(state.active, first);
  tools.markUsed(first);
  tools.openTerminal(options);
  assert.notEqual(state.active, first);
  tools.openTerminal({ ...options, shell: "bash" });
  tools.openTerminal({ ...options, cwd: "b" });
  tools.openTerminal({ ...options, command: "run" });
  assert.equal(state.tabs.length, 6);
  const chats = restoreTabs([]);
  tools.showNewChat(chats);
  assert.equal(state.tail.at(-1), chats.active);
  tools.openTerminal(options);
  assert.equal(state.tabs.length, 6);
  assert.equal(state.tail.at(-1), state.active);
  assert.equal(state.tabs.at(-1).command, undefined);
});

test("chat context includes saved exchanges without errors or nested attachments", () => {
  const chat = { id: "a", title: "One/two", messages: [] };
  assert.throws(() => chatAttachment(chat), /no saved messages/);
  chat.messages.push({ role: "user", text: "Hi", attachments: [{ selection: "private" }] },
    { role: "error", text: "failed" }, { role: "assistant", text: "Hello" });
  assert.equal(chatAttachment(chat).selection, "user: Hi\n\nassistant: Hello");
  chat.messages[0].text = "x".repeat(90000);
  const item = chatAttachment(chat);
  assert.ok(item.selection.length <= 80000 && item.selection.endsWith("assistant: Hello"));
});

test("a project-free draft survives closing, restart and reopening with attachments", () => {
  const first = restoreTabs([]);
  const tab = first.tabs[0];
  assert.equal(tab.project, UNFILED);
  tab.draft = "Unsent";
  tab.attachments = [{ path: "sample.png", folder: false }];
  const closed = closeChat(first, tab.key);
  const restored = restoreTabs([], JSON.parse(JSON.stringify(closed)));
  const [row] = chatRows(restored, {});
  assert.equal(row.title, "Unsent");
  const opened = selectChat(restored, UNFILED, row.id);
  assert.deepEqual(opened.tabs.find(t => t.key === opened.active), tab);
  assert.deepEqual(opened.closedDrafts, []);
  assert.equal(selectChat(opened, UNFILED, row.id).tabs.length, opened.tabs.length);
});

test("opening a chat leaves its date and position unchanged until a draft or saved chat changes", () => {
  const state = restoreTabs([]);
  Object.assign(state.tabs[0], { id: "a", draft: "reply", editedAt: 1 });
  state.lastUsed = { a: 3 };
  const history = { [UNFILED]: [{ id: "b", updatedAt: 2 }, { id: "a", updatedAt: 1 }] };
  const closed = closeChat(state, state.active);
  const reopened = selectChat(closed, UNFILED, "a");
  const dates = s => chatRows(s, history).map(row => [row.id, row.updatedAt]);
  assert.deepEqual(dates(closed), [["b", 2], ["a", 1]]);
  assert.deepEqual(dates(reopened), dates(closed));
  assert.equal(chatRows(reopened, history)[1].draft, "reply");
  Object.assign(reopened.tabs.find(t => t.id === "a"), { draft: "edited", editedAt: 4 });
  assert.deepEqual(dates(reopened), [["a", 4], ["b", 2]]);
  history[UNFILED][0].updatedAt = 5;
  assert.deepEqual(dates(reopened), [["b", 5], ["a", 4]]);
});

test("switching projects and reopening history preserves drafts without duplicating tabs", () => {
  const initial = restoreTabs(["a", "b"]);
  const first = initial.tabs[0];
  first.id = "saved";
  first.draft = "unfinished";
  first.attachments = [{ path: "notes.txt", folder: false, selection: null }];
  const other = selectChat(initial, "b");
  assert.deepEqual(other.tabs[1].attachments, []);
  const restored = restoreTabs(["a", "b"], JSON.parse(JSON.stringify(other)));
  const again = selectChat(restored, "a", "saved");
  assert.equal(again.active, first.key);
  assert.equal(again.tabs.length, 2);
  assert.deepEqual(again.tabs[0], first);
  assert.deepEqual(restoreTabs(["other"], restored).tabs.map(t => t.project), ["other"]);
});

test("close activates an adjacent tab, then opens a new unfiled chat", () => {
  const original = restoreTabs(["a"]);
  const second = selectChat(original, "a", undefined, true);
  const third = selectChat(second, "a", undefined, true);
  const next = closeChat({ ...third, active: second.active }, second.active);
  assert.equal(next.active, third.active);
  const last = closeChat(next, third.active);
  assert.equal(last.active, original.active);
  const fresh = closeChat(last, last.active);
  assert.notEqual(fresh.active, last.active);
  assert.equal(fresh.tabs[0].project, UNFILED);
  assert.equal(fresh.tabs[0].draft, "");
});

test("Chat Mode restores the right sidebar width and defaults older layouts", () => {
  const legacy = { tabs: [], active: "", sidebar: 240, editor: 420, collapsed: [] };
  assert.equal(restoreTabs([], legacy).toolsWidth, 390);
  assert.equal(restoreTabs([], JSON.parse(JSON.stringify({ ...legacy, toolsWidth: 510 }))).toolsWidth, 510);
  assert.equal(restoreTabs([], { ...legacy, toolsWidth: 900 }).toolsWidth, 720);
  assert.equal(restoreTabs([], { ...legacy, toolsWidth: 120 }).toolsWidth, 280);
});

async function loadChatStore(modules) {
  const { readFile } = await import("node:fs/promises");
  const { default: ts } = await import("typescript");
  const source = await readFile(new URL("./stores/ai-chat.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source.replaceAll("import.meta.env.DEV", "false"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const api = {};
  const dependencies = {
    zustand: await import("zustand"),
    "../ai-chat-models": await loadHelper("ai-chat-models"),
    "../agent-models": await import("./agent-models.ts"),
    "../standalone-context": await import("./standalone-context.ts"),
    "../use-online": { subscribeOnline: () => () => {} },
    ...modules,
  };
  new Function("require", "exports", "window", outputText)(id => dependencies[id] ?? {}, api, new EventTarget());
  return api;
}

test("a late completion updates only the original Chat Mode tab and uses its storage scope", async () => {
  const reply = Promise.withResolvers();
  const started = Promise.withResolvers();
  const calls = [];
  let emit;
  const conversation = { id: "first", project: "a", messages: [] };
  const modules = {
    "../ai-chat-mentions": { attachmentsForChatSend: async (_text, _project, attachments, scoped) => {
      assert.equal(scoped, true);
      return attachments;
    } },
    "../ai-chat-gateway": { streamGatewayReply: () => { started.resolve(); return reply.promise; } },
    "./settings": { useSettings: { getState: () => ({ aiChat: { models: {} } }) } },
    "../chat-client": {
      listenAiChatEvents: async fn => { emit = fn; return () => {}; },
      aiChatSend: async request => {
        calls.push(request.chatFolder);
        return { turnId: "turn", conversation };
      },
      aiChatComplete: async event => emit(event),
      aiChatMarkRead: async (id, folder) => calls.push([id, folder]),
      aiChatLoad: async (id, folder) => {
        calls.push(folder);
        return { ...conversation, id, messages: [{ text: "answer" }] };
      },
    },
  };
  const api = await loadChatStore(modules);
  const agent = api.useAiChat;
  agent.setState({ draft: "agent", refresh: async () => {} });
  const stop = api.startAiChatPump();
  const a = api.createChatSession("settings").useAiChat;
  const b = api.createChatSession("settings").useAiChat;
  a.setState({ project: "a", draft: "question", refresh: async () => {} });
  const pending = a.getState().send();
  await started.promise;
  b.setState({ project: "b", draft: "other" });
  reply.resolve("answer");
  await pending;
  assert.equal(a.getState().conversation.messages[0].text, "answer");
  assert.equal(a.getState().phase, "idle");
  assert.equal(a.getState().replyOutcome, "done");
  assert.equal(b.getState().replyOutcome, null);
  assert.equal(a.getState().conversation.unread, true);
  b.getState().setVisible("other", true);
  assert.equal(a.getState().conversation.unread, true);
  a.getState().setVisible("chat", true);
  a.getState().setVisible("chat", false);
  assert.equal(a.getState().conversation.unread, false);
  assert.equal(a.getState().replyOutcome, "done");
  a.getState().newConversation();
  assert.equal(a.getState().replyOutcome, null);
  assert.deepEqual(calls, ["settings", "settings", ["first", "settings"]]);
  assert.equal(b.getState().draft, "other");
  assert.equal(b.getState().conversation, null);
  assert.equal(agent.getState().draft, "agent");
  assert.equal(agent.getState().conversation, null);
  stop();
});

test("Agent preset popover explains stale choices inline and only applies valid presets", async () => {
  const nodes = new Map();
  const jsx = (_, props) => nodes.set(props.id, props);
  const valid = { name: "Review", provider: "pi", model: "one", thinking: "low", mode: "ask" };
  const presets = [
    { ...valid, provider: "retired" }, { ...valid, model: "gone" },
    { ...valid, thinking: "high" }, { ...valid, mode: "removed" }, valid,
  ];
  const agents = { presets, models: {}, hiddenModels: {}, workModes: [] };
  const advertised = [{ agent: "pi", models: [{ id: "one", name: "One", efforts: ["low"] }] }];
  const { AgentPresetMenuItems } = await loadHelper("../components/Agent/AgentPresetMenuItems", {
    react: {}, "react/jsx-runtime": { jsx, jsxs: jsx }, "lucide-react": {}, "../ContextMenu": {},
    "../ThinkingLevelIcon": { thinkingLevelColor: () => "" }, "./AgentBrandIcon": { hasAgentBrand: () => false },
    "./useChatProviders": { useChatProviders: () => ({ agents: ["pi"], labelOf: id => id }) },
    "../../lib/agent-models": await import("./agent-models.ts"),
    "../../lib/agent-modes": await import("./agent-modes.ts"),
    "../../lib/stores/settings": { useSettings: read => read({ agents }) },
    "../../lib/stores/agent-catalog": { useAgentCatalog: read => read({ catalog: {}, advertised }) },
  }, {}, ".tsx");
  const applied = [];
  const render = () => {
    nodes.clear();
    AgentPresetMenuItems({ sid: id => "tab-" + id, onPick: preset => applied.push(preset) });
  };
  render();
  [/provider/i, /model/i, /thinking/i, /mode unavailable/i].forEach((reason, index) => {
    const id = "tab-agent-preset-item-" + index;
    assert.equal(nodes.get(id).disabled, true);
    assert.match(nodes.get(id + "-error").children, reason);
    nodes.get(id).onClick();
  });
  assert.equal(nodes.has("tab-agent-preset-item-4-error"), false);
  nodes.get("tab-agent-preset-item-4").onClick();
  assert.deepEqual(applied, [valid]);
  advertised[0].models[0].efforts.push("high");
  render();
  assert.equal(nodes.has("tab-agent-preset-item-2-error"), false);
  assert.equal(nodes.get("tab-agent-preset-item-2").disabled, false);
  agents.modelIgnore = "pi/o?e\nretired";
  render();
  assert.equal(nodes.has("tab-agent-preset-item-4"), false);
  assert.equal(nodes.has("tab-agent-preset-item-0"), false);
  assert.ok(nodes.has("tab-agent-preset-settings"));
});

test("AI Chat preset editor filters models and lets a stale preset be repaired", async () => {
  const nodes = new Map();
  const jsx = (_, props) => nodes.set(props.id, props);
  let edit;
  const { AiChatPresets } = await loadHelper("../components/Settings/AiChatPresets", {
    react: { useMemo: fn => fn(), useState: () => [edit, next => { edit = next; }] },
    "react/jsx-runtime": { jsx, jsxs: jsx }, "react-dom": { createPortal: dialog => dialog },
    "lucide-react": {}, "@/lib/cn": { cn: () => "" }, "./setting-changed": { useChangedClass() {} },
    "../Button": {}, "../Dialogs/Dialog": {}, "./ModelCombobox": {}, "./ThinkingCombobox": {},
    "@/lib/agent-models": await import("./agent-models.ts"),
  }, { document: { body: {} } }, ".tsx");
  const value = { presets: [], hiddenModels: { vercel: ["hidden"] }, fast: true };
  const models = [{ id: "a", reasoningEfforts: ["low"] }, { id: "b", reasoning: false }, { id: "hidden" }, { id: "ignored" }];
  const field = id => {
    nodes.clear();
    AiChatPresets({ value, models, ignored: id => id === "ignored", configured: true, onChange: next => Object.assign(value, next) });
    return nodes.get("ai-chat-preset-" + id);
  };
  const event = { currentTarget: { focus() {} }, preventDefault() {}, stopPropagation() {} };
  field("add").onClick(event);
  field("name").onChange({ target: { value: " Quick " } });
  assert.equal(field("save").disabled, true);
  assert.deepEqual(field("model").models.map(row => row.id), ["a", "b"]);
  field("model").onChange("a");
  assert.deepEqual(field("thinking").offered, ["low"]);
  field("thinking").onChange("low");
  field("form").onSubmit(event);
  assert.deepEqual(structuredClone(value.presets), [{ name: "Quick", provider: "vercel", model: "a", thinking: "low" }]);
  models[0].reasoningEfforts = ["high"];
  field("0-edit").onClick(event);
  assert.equal(field("save").disabled, true);
  assert.match(field("error").children, /thinking/i);
  field("model").onChange("b");
  assert.equal(field("thinking").value, "");
  field("cancel").onClick();
  assert.equal(value.presets[0].model, "a");
  field("0-edit").onClick(event);
  field("thinking").onChange("high");
  field("form").onSubmit(event);
  assert.equal(value.presets[0].thinking, "high");
  field("0-remove").onClick();
  assert.equal(value.presets.length, 0);
  assert.equal(value.fast, true);
});

test("applying a preset sets both choices together without changing Fast, drafts or sibling tabs", async () => {
  const defaults = { models: { vercel: "old" }, thinking: "high", fast: true, presets: [] };
  const saves = [];
  const { createChatSession } = await loadChatStore({
    "./settings": { useSettings: { getState: () => ({ aiChat: defaults, saveAiChat: async next => saves.push(next) }) } },
  });
  const chat = createChatSession("managed").useAiChat;
  const sibling = createChatSession("managed").useAiChat;
  chat.setState({ draft: "Keep me", tabOptions: { fast: true, thinking: "high" } });
  const changes = [];
  const stop = chat.subscribe(state => changes.push(state.tabOptions));
  chat.getState().chooseModel("new", "");
  stop();
  assert.deepEqual(changes, [{ fast: true, model: "new", thinking: "" }]);
  assert.equal(chat.getState().draft, "Keep me");
  assert.deepEqual(sibling.getState().tabOptions, {});
  assert.equal(saves.length, 0);
  createChatSession().useAiChat.getState().chooseModel("new", "low");
  assert.deepEqual(saves, [{ ...defaults, models: { vercel: "new" }, thinking: "low" }]);
});

test("model, Fast and thinking choices belong to one tab and survive layout restoration", async () => {
  const defaults = { models: { vercel: "default" }, thinking: "high", fast: false };
  const { createChatSession } = await loadChatStore({
    "./settings": { useSettings: { getState: () => ({ aiChat: defaults }) } },
  });
  const { chatTabSelection } = await loadHelper("ai-chat-models");
  for (const folder of ["managed", undefined]) {
    const a = createChatSession(folder, !folder);
    const b = createChatSession(folder, !folder);
    a.useAiChat.getState().chooseModel("custom/one");
    a.useAiChat.getState().chooseThinking("");
    b.useAiChat.getState().chooseThinking("low");
    b.useAiChat.getState().chooseFast(false, "second");
    const state = restoreTabs(["p"]);
    state.tabs[0].options = a.useAiChat.getState().tabOptions;
    const restored = restoreTabs(["p"], JSON.parse(JSON.stringify(state)));
    assert.deepEqual(structuredClone(chatTabSelection(defaults, [{ id: "default" }], restored.tabs[0].options, "old", () => false)),
      { model: "custom/one", thinking: "", fast: false });
    assert.deepEqual(b.useAiChat.getState().tabOptions, { model: "second", thinking: "low", fast: false });
    assert.notEqual(openBlankChat(restored, "p", new Map()).active, restored.active);
    assert.equal(defaults.thinking, "high");
    assert.equal(defaults.models.vercel, "default");
  }
});

test("Model Ignore stops a restored AI Chat selection before IPC and keeps the draft", async () => {
  const calls = [];
  const aiChat = { models: { vercel: "allowed/default" }, modelIgnore: "blocked/*" };
  const { createChatSession } = await loadChatStore({
    "./settings": { useSettings: { getState: () => ({ aiChat }) } },
    "../chat-client": { aiChatSend: request => calls.push(request) },
  });
  const { useAiChat } = createChatSession(undefined, true);
  useAiChat.setState({ project: "p", draft: "Keep this", tabOptions: { model: "blocked/custom" } });
  await useAiChat.getState().send();
  assert.equal(calls.length, 0);
  assert.match(useAiChat.getState().error, /Model Ignore/);
  assert.equal(useAiChat.getState().draft, "Keep this");
  assert.equal(useAiChat.getState().phase, "idle");
});

test("text-only chat rejects resolved image mentions before IPC and keeps the draft", async () => {
  const calls = [];
  const { createChatSession } = await loadChatStore({
    "./settings": { useSettings: { getState: () => ({ aiChat: { models: {} } }) } },
    "../ai-chat-mentions": { attachmentsForChatSend: async () => [{ path: "screen.PNG", folder: false, selection: null }] },
    "../chat-client": { aiChatSend: request => { calls.push(request); throw Error("sent"); } },
  });
  const { useAiChat } = createChatSession(undefined, true);
  useAiChat.setState({ project: "p", draft: "Explain @screen.PNG", tabOptions: { model: "plain" },
    models: [{ id: "plain", inputModalities: ["text"] }] });
  await useAiChat.getState().send();
  assert.equal(calls.length, 0);
  assert.match(useAiChat.getState().error, /Images not accepted by plain/);
  assert.equal(useAiChat.getState().draft, "Explain @screen.PNG");
  assert.equal(useAiChat.getState().phase, "idle");
});

test("Arena sends each distinct pair once in fresh Ask tabs with the same prompt and file", async () => {
  const requests = [], streams = [], replies = [];
  let emit;
  const api = await loadChatStore({
    "./settings": { useSettings: { getState: () => ({ aiChat: { models: { vercel: "default" }, thinking: "high" } }) } },
    "../ai-chat-mentions": { attachmentsForChatSend: async (_text, _project, attachments) => attachments },
    "../ai-chat-gateway": { streamGatewayReply: prepared => {
      streams.push(prepared);
      const reply = Promise.withResolvers();
      replies.push(reply);
      return reply.promise;
    } },
    "../chat-client": {
      listenAiChatEvents: async fn => { emit = fn; return () => {}; },
      aiChatSend: async request => {
        requests.push(request);
        const id = String(requests.length);
        return { turnId: "turn-" + id, conversation: { id, project: "p", messages: [] },
          model: request.model, thinking: request.thinking || "high" };
      },
      aiChatComplete: async event => emit(event),
      aiChatLoad: async id => ({ id, project: "p", messages: [] }),
    },
  });
  const stop = api.startAiChatPump();
  const source = api.createChatSession("settings");
  const choices = [{ model: "a", thinking: "" }, { model: "a", thinking: "low" }, { model: "b", thinking: "high" }];
  const attachment = { path: "files/notes.md", folder: false, selection: null };
  source.useAiChat.setState({ project: "p", conversation: { id: "original" }, draft: "Compare", attachments: [attachment],
    tabOptions: { arena: choices } });
  let state = restoreTabs(["p"]), effect;
  const key = state.active;
  const sessions = new Map([[key, source]]);
  const pending = { current: [] };
  const { useChatArena, arenaProblem } = await loadHelper("../components/ChatMode/useChatArena", {
    react: { useRef: () => pending, useLayoutEffect: fn => { effect = fn; } },
    "@/lib/agent-models": await import("./agent-models.ts"),
    "@/lib/stores/ai-chat": api,
    "@/lib/stores/chat-mode": await import("./stores/chat-mode.ts"),
  });
  const render = () => useChatArena(state, update => { state = update(state); }, sessions, () => {}, () => "unsaved");
  assert.ok(arenaProblem([choices[0], choices[0]]));
  assert.ok(arenaProblem([choices[0], { model: "", thinking: "" }]));
  const run = render();
  run(key);
  run(key);
  assert.equal(state.tabs.length, 4);
  assert.equal(state.active, state.tabs[1].key);
  const stores = Array.from(state.tabs.slice(1), tab => sessions.get(tab.key).useAiChat);
  for (const store of stores) store.setState({ refresh: async () => {} });
  render();
  effect();
  effect();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requests.map(({ model, thinking }) => ({ model, thinking })), choices);
  assert.deepEqual(streams.map(item => item.thinking), ["", "low", "high"]);
  for (const request of requests) {
    assert.equal(request.editFiles, false);
    assert.equal(request.conversationId, "");
    assert.equal(request.chatFolder, "settings");
    assert.equal(request.project, "p");
    assert.equal(request.text, "Compare");
    assert.deepEqual(request.attachments, [{ ...attachment, selection: "unsaved" }]);
  }
  assert.equal(source.useAiChat.getState().draft, "Compare");
  assert.equal(attachment.selection, null);
  replies[1].resolve("");
  replies[2].resolve("third");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(stores[0].getState().phase, "waiting");
  assert.equal(stores[1].getState().replyOutcome, "error");
  assert.equal(stores[2].getState().replyOutcome, "done");
  replies[0].resolve("first");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(stores[0].getState().replyOutcome, "done");
  state = restoreTabs(["p"], structuredClone(state));
  render();
  effect();
  assert.equal(requests.length, 3);
  stop();
});

test("the composer switches Agent to Arena and routes Enter and click through the same validated choices", async () => {
  const nodes = new Map(), slots = [];
  let cursor, runs = 0;
  const presets = [
    { name: "Old", provider: "vercel", model: "a", thinking: "high" },
    { name: "Quick", provider: "vercel", model: "a", thinking: "low" },
  ];
  const applied = [];
  const state = {
    status: { keys: [{ provider: "vercel", configured: true }] },
    chooseModel: (...args) => applied.push(args),
    draft: "Try this", phase: "idle", project: "p", attachments: [], models: [{ id: "a", reasoningEfforts: ["low"] }], editFiles: true,
    tabOptions: { model: "a", thinking: "low" }, send: assert.fail,
  };
  const useAiChat = Object.assign(read => read(state), { getState: () => state, setState: patch => Object.assign(state, patch) });
  const jsx = (type, props) => {
    if (props.id) nodes.set(props.id, props);
    if (type === "Arena") arena.ChatModeArena(props);
    return props;
  };
  const imports = {
    react: {
      memo: fn => fn, useEffect() {}, useLayoutEffect() {}, useMemo: fn => fn(),
      useRef: current => slots[cursor++] ??= { current },
      useState(initial) {
        const index = cursor++;
        if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial;
        return [slots[index], value => { slots[index] = value; }];
      },
    },
    "react/jsx-runtime": { jsx, jsxs: jsx }, "lucide-react": {}, "@/lib/cn": { cn: () => "" },
    "./ChatModeSession": { useChatSession: () => ({ chatFolder: "settings", useAiChat }), useChatResources: () => ({ files: [], skills: [] }) },
    "../../ModelInputs": { ImageInputNotice: "ImageInputNotice" },
    "../../Editor/FileIcon": { FileIcon: "FileIcon" }, "@/lib/paths": { fileName: path => path.split("/").at(-1) },
    "./ChatModeArena": { ChatModeArena: "Arena" }, "./ChatModeFastToggle": {}, "../../Settings/ModelCombobox": {},
    "../useChatArena": await loadHelper("../components/ChatMode/useChatArena"),
    "@/lib/ai-chat-models": await loadHelper("ai-chat-models"), "@/lib/agent-models": await import("./agent-models.ts"),
    "@/lib/stores/settings": { useSettings: read => read({ chat: { sendKey: "enter" }, aiChat: { models: {}, presets } }) },
    "@/lib/stores/skills": { useSkills: () => [] }, "@/lib/stores/plugins": { usePlugins: () => [] },
    "@/lib/agent-slash": { slashCommands: () => [] }, "../../Agent/AgentComposerSuggestions": { useSuggestionScroll() {} },
    "../../../lib/use-mention-search": { useMentionSearch: () => ({ hits: [] }) },
    "@/lib/path-drag": { usePathDragComposer() {} }, "@/lib/tab-drag": { useTabComposerOver() {} },
    "@/lib/api-chat-project-files": await loadHelper("api-chat-project-files"),
    "@/lib/stores/projects": { useProjects: { getState: () => ({ projects: [] }) } },
    "../../ThinkingLevelIcon": { thinkingLevelColor: () => "" }, "../../ContextMenu": {},
  };
  const arena = await loadHelper("../components/ChatMode/Conversation/ChatModeArena", imports, {}, ".tsx");
  const { ChatModeComposer } = await loadHelper("../components/ChatMode/Conversation/ChatModeComposer", imports, {}, ".tsx");
  function render() {
    nodes.clear();
    cursor = 0;
    ChatModeComposer({ sid: id => id, visible: true, onRunArena: () => runs++ });
  }
  const enter = () => nodes.get("ai-chat-input").handlersRef.current.onKeyDown({ key: "Enter", nativeEvent: {}, preventDefault() {} });
  render();
  nodes.get("ai-chat-preset-picker").onClick({ currentTarget: { getBoundingClientRect: () => ({}) } });
  render();
  assert.equal(nodes.get("ai-chat-preset-item-0").disabled, true);
  assert.match(nodes.get("ai-chat-preset-item-0-error").children, /thinking/i);
  nodes.get("ai-chat-preset-item-0").onClick();
  assert.deepEqual(applied, []);
  nodes.get("ai-chat-preset-item-1").onClick();
  assert.deepEqual(applied, [["a", "low"]]);
  render();
  assert.equal(nodes.has("ai-chat-preset-menu"), false);
  const controls = nodes.get("ai-chat-composer-mode-thinking").children;
  assert.equal(controls[0].id, "ai-chat-thinking");
  assert.equal(controls[1].id, "ai-chat-mode");
  assert.equal(nodes.get("ai-chat-thinking-label").children, "Low");
  assert.equal(nodes.get("ai-chat-mode-label").children, "Agent");
  state.tabOptions.thinking = "";
  render();
  assert.equal(nodes.get("ai-chat-thinking-label").children, "Default");
  state.tabOptions.thinking = "low";
  render();
  nodes.get("ai-chat-mode").onClick({ currentTarget: { getBoundingClientRect: () => ({}) } });
  render();
  nodes.get("ai-chat-mode-arena").onClick();
  render();
  assert.equal(state.editFiles, false);
  assert.equal(nodes.has("ai-chat-thinking"), false);
  assert.equal(nodes.has("ai-chat-preset-picker"), false);
  assert.equal(nodes.get("ai-chat-arena-0-thinking").value, "low");
  assert.equal(nodes.get("ai-chat-send").disabled, true);
  enter();
  assert.equal(runs, 0);
  nodes.get("ai-chat-arena-1-model").onChange("a");
  render();
  nodes.get("ai-chat-arena-1-thinking").onChange({ target: { value: "high" } });
  render();
  assert.equal(nodes.get("ai-chat-send").disabled, false);
  enter();
  nodes.get("ai-chat-send").onClick();
  assert.equal(runs, 2);
  state.models = [{ id: "a", name: "A", inputModalities: ["text"] }];
  render();
  assert.equal(nodes.get("ai-chat-image-notice").model, "a");
  assert.equal(nodes.get("ai-chat-send").disabled, false);
  state.attachments = [{ path: "photo.HEIC", folder: false, selection: null }];
  render();
  assert.equal(nodes.get("ai-chat-send").disabled, true);
  enter();
  nodes.get("ai-chat-send").onClick();
  assert.equal(runs, 2);
  state.models[0].inputModalities.push("image");
  render();
  assert.equal(nodes.get("ai-chat-image-notice").model, undefined);
  assert.equal(nodes.get("ai-chat-send").disabled, false);
});

async function loadHelper(file, imports = {}, globals = {}, extension = ".ts") {
  const { readFile } = await import("node:fs/promises");
  const { default: ts } = await import("typescript");
  const { runInNewContext } = await import("node:vm");
  const source = await readFile(new URL("./" + file + extension, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    fileName: file + extension,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports = {};
  runInNewContext(outputText, { exports, require: id => imports[id], ...globals });
  return exports;
}

test("Chat Mode Files keeps nested documents separate and protects unsaved tabs", async () => {
  const moves = [];
  const slots = [];
  let cursor, discard = false;
  const reads = [];
  const tools = {
    active: null,
    select(id) { this.active = id; },
    close(id) { if (this.active === id) this.active = null; },
  };
  const { useChatFiles } = await loadHelper("../components/ChatMode/ChatModeFiles", {
    "@/lib/workbench-client": {},
    react: {
      useState(initial) {
        const i = cursor++;
        slots[i] ??= initial;
        return [slots[i], value => { slots[i] = typeof value === "function" ? value(slots[i]) : value; }];
      },
      useRef(initial) { return slots[cursor++] ??= { current: initial }; },
      useEffect(run) { run(); },
    },
    "@/lib/git-client": { chatModeRequest: async (folder, op) => {
      if (op.kind === "sharedDirectory") return folder + "/ai/chats/files";
      assert.equal(folder, "config");
      assert.equal(op.kind, "readFile");
      reads.push(op.name);
      return "original";
    } },
    "@/lib/paths": await loadHelper("paths", {}, { navigator: { userAgent: "Windows" } }),
    "@/lib/stores/chat-mode": { UNFILED },
    "@tauri-apps/plugin-dialog": { confirm: async () => discard },
  }, { window: { addEventListener() {} } }, ".tsx");
  const render = (folder = "config") => {
    cursor = 0;
    return useChatFiles(folder, true, tools, assert.fail);
  };
  render();
  await Promise.resolve();
  await render().open("one/a.txt");
  const file = render().active;
  const originalTab = tools.active;
  file.text = "changed";
  await render().open("two/a.txt");
  await render().open("one/a.txt");
  assert.deepEqual(reads, ["files/one/a.txt", "files/two/a.txt"]);
  assert.equal(render().active.text, "changed");
  assert.equal(render().tabs[0].dirty, true);
  assert.throws(() => render().checkClosed("one"), /Close one/);
  const move = (from, to) => render().move([{ from, to }], async () => moves.push([from, to]));
  await assert.rejects(move("one", "two"), /Close two/);
  await move("one", "nested/one");
  assert.deepEqual(moves, [["one", "nested/one"]]);
  assert.equal(render().active.name, "nested/one/a.txt");
  assert.equal(render().openDraft("nested/one/a.txt"), "changed");
  await move("nested/one/a.txt", "nested/one/A.txt");
  assert.equal(render().active.name, "nested/one/A.txt");
  assert.equal(tools.active, originalTab);
  await render().open("one/a.txt");
  assert.notEqual(tools.active, originalTab);
  await render().close(tools.active);
  await render().open("nested/one/A.txt");
  assert.equal(tools.active, originalTab);
  assert.equal(render().tabs[0].title, "A.txt");
  assert.equal(render().active.text, "changed");
  assert.equal(render().tabs[1].dirty, false);
  let scheduled = true;
  file.cancelAutoSave = () => {
    scheduled = false;
    return () => { scheduled = true; };
  };
  assert.equal(await render().close(tools.active), false);
  assert.equal(scheduled, true);
  assert.equal(render().tabs.length, 2);
  discard = true;
  await render().close(tools.active);
  assert.equal(scheduled, false);
  assert.equal(render().tabs.length, 1);
  render().checkClosed("nested/one");

  await render().open("two-more/a.txt");
  await render().open("two/b.txt");
  const deleting = render().active;
  deleting.text = "draft";
  let cancelled = false;
  deleting.cancelAutoSave = () => { cancelled = true; };
  await assert.rejects(render().remove("two", async () => { throw Error("locked"); }), /locked/);
  assert.equal(render().active.text, "draft");
  assert.equal(cancelled, false);
  await render().remove("TWO", async () => {
    assert.equal(render().tabs.length, 3);
    assert.equal(deleting.saving, true);
    deleting.queuedSave = assert.fail;
  });
  assert.equal(cancelled, true);
  assert.equal(tools.active, null);
  assert.equal(render().tabs.length, 1);
  assert.equal(render().docs[0].name, "two-more/a.txt");
  render().docs[0].text = "private draft";
  const other = render("other");
  assert.equal(other.root, undefined);
  assert.equal(other.docs.length, 0);
  assert.equal(other.openDraft("two-more/a.txt"), undefined);
  await Promise.resolve();
  assert.equal(render("other").root, "other/ai/chats/files");
  assert.equal(render().openDraft("two-more/a.txt"), "private draft");
});

test("New agent chat requests focus once for the created tab and cancels on a switch", async () => {
  let pending, command;
  const { useNewChat } = await loadHelper("../components/ChatMode/useNewChat", {
    react: { useState: () => [pending, value => { pending = value; }], useEffect: run => run() },
    "@/lib/commands": { useKeybindings: ([item], enabled) => { command = enabled && item; } },
    "@/lib/shortcuts": { shortcutBinding: (id, bindings) => bindings[id] },
    "@/lib/stores/settings": { useSettings: read => read({ keybindings: { "agent-new-chat": "Mod+N" } }) },
  });
  const render = (key, enabled = true) => useNewChat(enabled, key, replaceKey => replaceKey ? "replacement-" + replaceKey : "created");
  render("old", false);
  assert.equal(command, false);
  assert.equal(render("old").focusOnReady, undefined);
  assert.equal(command.keybinding, "Mod+N");
  assert.equal(command.global, true);
  command.run();
  render("created").focusOnReady();
  assert.equal(render("created").focusOnReady, undefined);
  render("old").replaceChat("old");
  render("replacement-old").focusOnReady();
  assert.equal(render("replacement-old").focusOnReady, undefined);
  render("old").newChat();
  render("created");
  render("other");
  assert.equal(render("created").focusOnReady, undefined);
});

test("AI History tools toggle files and hand conversation keys to the editor", async () => {
  const element = (type, props) => ({ type, ...props });
  const chat = {
    showFiles: false,
    toggleFiles() { chat.showFiles = !chat.showFiles; },
    renderTab: key => "conversation " + key,
  };
  const { ChatHistoryTools, ChatEditorTab } = await loadHelper("../components/ChatMode/ChatWorkspaceContext", {
    react: { createContext: () => ({}), useContext: () => chat },
    "lucide-react": {},
    "react/jsx-runtime": { jsx: element, jsxs: element },
  }, {}, ".tsx");
  const toggle = () => ChatHistoryTools().children.find(node => node?.id === "chat-toggle-files");
  assert.equal(toggle().title, "Show chat files");
  toggle().onClick();
  assert.equal(toggle().title, "Show AI History Panel");
  toggle().onClick();
  assert.equal(chat.showFiles, false);
  assert.equal(ChatEditorTab({ chatKey: "one" }), "conversation one");
});

test("one searchable chat list includes formerly collapsed chats and has no project actions", async () => {
  const render = (type, props) => typeof type === "function" ? type(props) : { type, ...props };
  const hooks = [];
  let index;
  let action;
  let selected;
  let attached;
  const keyboard = new EventTarget();
  const effects = [];
  let effectIndex;
  function useEffect(run, deps) {
    const i = effectIndex++;
    const old = effects[i];
    if (old && deps.every((value, j) => value === old.deps[j])) return;
    old?.cleanup?.();
    effects[i] = { deps, cleanup: run() };
  }
  const settings = { backupTimeZone: "America/Denver" };
  const { useApiHistory } = await loadHelper("../components/ChatMode/useApiHistory", {
    "./ChatModeTabs": await loadHelper("../components/ChatMode/ChatModeTabs", {
      react: {}, "../ContextMenu": {}, "react/jsx-runtime": {}, "@/lib/cn": {}, "../Editor/TabStripActions": {},
      "lucide-react": { Globe: "globe", FileText: "file", SquareTerminal: "terminal" },
    }, {}, ".tsx"),
    "@/lib/chat-appearance": { useChatTreeStyle: () => ({ fontSize: "15px" }) },
    "@/lib/stores/settings": { useSettings: selector => selector({ settings }) },
    react: { useRef: current => ({ current }), useMemo: fn => fn(), useState: initial => { const i = index++; return [hooks[i] ??= initial, next => { hooks[i] = next; }]; }, useEffect },
    "../ContextMenu": {},
    "@/lib/stores/chat-mode": { UNFILED },
    "react/jsx-runtime": { jsx: render, jsxs: render },
    "lucide-react": { MessageSquare: "chat-icon" },
    "@/lib/cn": { cn: (...classes) => classes.filter(Boolean).join(" ") },
  }, { window: keyboard, HTMLInputElement: class {}, document: { elementFromPoint: x => x > 100 ? { closest: selector => selector === "#chat-column" } : null } }, ".tsx");
  let state = selectChat(restoreTabs([UNFILED, "a"]), "a", "one");
  state.collapsed = ["a"];
  const history = chatRows(state, {
    a: [{ id: "one", project: "a", title: "One", updatedAt: 1 }],
    [UNFILED]: [{ id: "two", project: UNFILED, title: "Two", updatedAt: 2 }],
  });
  let created = false;
  let toolSelected, toolClosed;
  const tools = {
    tabs: [{ id: "shell", kind: "terminal", title: "PowerShell" }, { id: "web", kind: "browser", title: "", url: "https://example.org" }],
    tail: ["web", state.active, "shell", "doc"],
    select: id => { toolSelected = id; }, close: id => { toolClosed = id; },
  };
  function sidebar(query = "", namesOnly = false, matches) {
    effectIndex = 0;
    index = 0;
    const nodes = new Map();
    function visit(node) {
      if (Array.isArray(node)) node.forEach(visit);
      else if (node && typeof node === "object") {
        if (node.id) nodes.set(node.id, node);
        visit(node.children);
      }
    }
    const api = useApiHistory({
      tools, files: [{ id: "doc", kind: "file", title: "notes.md", dirty: true }], search: () => {},
      visible: true, act: next => { action = next; }, select: chat => { selected = chat; },
      history, query, state, matches, newChat: () => { created = true; },
      active: state.tabs.find(tab => tab.key === state.active), attach: id => { attached = id; },
      close: key => { state = closeChat(state, key); },
    }, namesOnly);
    visit([api.actions, api.controls, api.overlay, api.openOnly ? api.openTabsView : api.results.map(api.chatRow)]);
    nodes.set("agent-history-list", { onContextMenu: api.onContextMenu, fontSize: api.fontSize });
    return nodes;
  }
  const withChats = state;
  state = { ...state, tabs: [] };
  const empty = sidebar();
  assert.equal(empty.has("chat-new-tab"), false);
  assert.ok(!empty.get("chat-new").disabled);
  empty.get("chat-new").onClick();
  assert.equal(created, true);
  created = false;
  state = withChats;
  const view = sidebar();
  assert.equal(view.get("chat-new").children.at(-1), "New API chat");
  assert.equal(view.get("chat-icon-two").type, "chat-icon");
  assert.equal(view.get("agent-history-list").fontSize, "15px");
  assert.equal(view.get("history-row-two").style.fontSize, undefined);
  assert.doesNotMatch(view.get("history-row-two").className, /(?:^|\s)text-/);
  assert.match(view.get("history-row-one").className, /row-selected/);
  assert.equal(view.get("history-open-two")["aria-label"], "API chat: Two");
  assert.equal(view.has("chat-new-tab"), false);
  view.get("chat-new").onClick();
  assert.equal(created, true);
  created = false;
  assert.deepEqual([...view.keys()].filter(id => id.startsWith("history-row-")), ["history-row-two", "history-row-one"]);
  assert.equal(view.has("chat-project-add"), false);
  assert.equal(view.has("chat-projects-heading"), false);
  assert.equal(view.has("history-close-two"), false);
  const source = view.get("history-open-two");
  const pointer = { button: 0, isPrimary: true, clientX: 20, clientY: 50,
    currentTarget: { setPointerCapture() {}, hasPointerCapture: () => true } };
  for (const clientX of [60, 200]) {
    source.onPointerDown(pointer);
    source.onPointerMove({ ...pointer, clientX });
    source.onPointerUp({ ...pointer, clientX });
    source.onLostPointerCapture();
    source.onClick({ detail: 1 });
    assert.equal(attached, clientX > 100 ? "two" : undefined);
    assert.equal(selected, undefined);
  }
  assert.ok([...view.keys()].indexOf("history-delete-one") < [...view.keys()].indexOf("history-close-one"));
  assert.equal(view.get("chat-open-only-toggle")["aria-pressed"], false);
  view.get("chat-open-only-toggle").onClick();
  const open = sidebar();
  assert.equal(open.get("chat-open-only-toggle")["aria-pressed"], true);
  assert.equal(open.has("history-open-two"), false);
  assert.equal(view.has("sidebar-open-shell"), false);
  assert.equal(open.get("sidebar-icon-shell").type, "terminal");
  assert.equal(open.get("sidebar-icon-web").type, "globe");
  assert.equal(open.get("sidebar-icon-doc").type, "file");
  assert.deepEqual([...open.keys()].filter(id => id.startsWith("sidebar-open-") || id === "history-open-one"),
    ["sidebar-open-web", "history-open-one", "sidebar-open-shell", "sidebar-open-doc"]);
  assert.equal(sidebar("example.org").get("sidebar-open-web").title, "Browser");
  assert.equal(sidebar("terminal").has("sidebar-open-doc"), false);
  sidebar("terminal").get("sidebar-open-shell").onClick();
  assert.equal(toolSelected, "shell");
  open.get("sidebar-close-doc").onClick();
  assert.equal(toolClosed, "doc");
  assert.ok(open.has(`history-open-draft-${state.tabs[0].key}`));
  assert.equal(sidebar("two").has("history-open-two"), false);
  sidebar("one").get("history-close-one").onClick();
  assert.equal(sidebar().has("history-open-one"), false);
  sidebar().get("chat-open-only-toggle").onClick();
  assert.ok(sidebar().has("history-open-two"));
  assert.equal(sidebar().has("history-close-one"), false);
  assert.ok(sidebar().has("history-open-one"));
  assert.equal(action, undefined);
  assert.equal(selected, undefined);
  view.get("history-open-one").onClick({});
  assert.equal(selected.project, "a");
  assert.equal(sidebar("ONE").has("history-open-two"), false);
  assert.equal(sidebar("ONE").has("history-open-one"), true);
  assert.equal(sidebar("message body", false, ["two"]).has("history-open-two"), true);
  assert.equal(sidebar("message body", true, ["two"]).has("history-open-two"), false);
  assert.equal(sidebar("two", true).has("history-open-two"), true);
  function runMenu(target, item) {
    const event = { target: {}, clientX: 12, clientY: 34,
      preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; } };
    sidebar().get(target).onContextMenu(event);
    assert.ok(event.defaultPrevented && event.stopped);
    assert.equal(sidebar().has("chat-sidebar-menu-new-project"), false);
    if (item === "delete-selected") {
      assert.equal(sidebar().get("chat-sidebar-menu").label, "Selected chats");
      assert.equal(sidebar().has("chat-sidebar-menu-clear-selection"), false);
    }
    if (item === "rename-chat") assert.equal(sidebar().has("chat-sidebar-menu-close-tab"), false);
    sidebar().get("chat-sidebar-menu-" + item).onClick();
    assert.equal(hooks[1], null);
  }
  state = selectChat(state, "a", "one");
  runMenu("history-row-one", "close-tab");
  assert.equal(sidebar().has("history-close-one"), false);
  assert.equal(action, undefined);
  runMenu("history-row-one", "rename-chat");
  assert.equal(action.id, "one");
  runMenu("agent-history-list", "new-api-chat");
  assert.equal(created, true);
  assert.equal(view.has("history-details-one"), false);
  sidebar().get("chat-details-toggle").onClick();
  assert.ok(sidebar().has("history-details-one"));
  // One millisecond after midnight UTC is still the previous day in Denver.
  for (const zone of ["America/Denver", "UTC", "Invalid/Zone"]) {
    settings.backupTimeZone = zone;
    const expected = new Intl.DateTimeFormat(undefined, {
      dateStyle: "short", timeStyle: "short", timeZone: zone === "Invalid/Zone" ? "UTC" : zone,
    }).format(1);
    const rows = sidebar();
    assert.ok(rows.get("history-details-one").children.startsWith(expected));
    assert.ok(rows.get("history-open-one").title.includes(expected));
  }
  sidebar().get("history-open-two").onClick({ ctrlKey: true });
  assert.equal(selected.id, "one");
  sidebar().get("history-open-one").onClick({ shiftKey: true });
  assert.equal(sidebar().has("chat-clear-selection"), false);
  assert.equal(sidebar().get("history-open-two")["aria-pressed"], true);
  const escape = () => keyboard.dispatchEvent(Object.assign(new Event("keydown", { cancelable: true }), { key: "Escape" }));
  assert.equal(escape(), false);
  assert.equal(sidebar().get("history-open-two")["aria-pressed"], false);
  assert.equal(sidebar().get("history-open-one")["aria-pressed"], false);
  assert.equal(escape(), true);
  sidebar().get("history-open-two").onClick({ ctrlKey: true });
  sidebar().get("history-open-one").onClick({ shiftKey: true });
  runMenu("history-row-two", "delete-selected");
  assert.deepEqual([...action.ids], ["two", "one"]);
  state = selectChat(state, "a", "one");
  runMenu("history-row-two", "close-selected-tabs");
  assert.equal(sidebar().has("history-close-one"), false);
  assert.ok(sidebar().has("history-open-two"));
  sidebar().get("history-open-one").onClick({ ctrlKey: true });
  sidebar().get("history-open-one").onClick({ ctrlKey: true });
  assert.equal(sidebar().get("history-open-one")["aria-pressed"], false);
});

test("chat code blocks copy their text with indentation and blank lines intact", async () => {
  const code = "  const value = 1;\n\n";
  const Markdown = () => null;
  const nodes = new Map();
  const render = (type, props) => nodes.set(props.id ?? type, props);
  let copied, status;
  const { AgentMarkdown } = await loadHelper("../components/Agent/AgentMarkdown", {
    "../../lib/agent/markdown-cache": {},
    "../../lib/cn": { cn: (...classes) => classes.filter(Boolean).join(" ") },
    "react-markdown": { __esModule: true, default: Markdown },
    "rehype-sanitize": { defaultSchema: { protocols: {} } },
    "lucide-react": {},
    react: {
      memo: fn => fn, useMemo: fn => fn(), useId: () => "block", useEffect() {}, lazy: () => null,
      useRef: () => ({ current: { textContent: code + "\n" } }),
      useState: initial => [initial, value => { status = value; }],
    },
    "react/jsx-runtime": { jsx: render, jsxs: render },
  }, { navigator: { clipboard: { writeText: async text => { copied = text; } } } }, ".tsx");

  const props = { id: "message", source: "", project: null };
  AgentMarkdown(props);
  assert.equal(nodes.get(Markdown).components.pre, undefined);

  AgentMarkdown({ ...props, copyCodeBlocks: true });
  nodes.get(Markdown).components.pre({ children: code });
  await nodes.get("chat-code-block-copy").onClick();
  assert.equal(copied, code);
  assert.equal(status, "Copied");
});

test("agent Markdown previews completed Mermaid fences and keeps their copyable source", async () => {
  const react = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const diagrams = [];
  const { AgentMarkdown } = await loadHelper("../components/Agent/AgentMarkdown", {
    react: { ...react, lazy: () => ({ source }) => { diagrams.push(source); return null; } },
    "react/jsx-runtime": await import("react/jsx-runtime"),
    "react-markdown": { __esModule: true, ...await import("react-markdown") },
    "rehype-sanitize": { __esModule: true, ...await import("rehype-sanitize") },
    "remark-gfm": { __esModule: true, ...await import("remark-gfm") },
    "../../lib/agent/markdown-cache": await import("./agent/markdown-cache.ts"),
    "../../lib/cn": { cn: (...classes) => classes.filter(Boolean).join(" ") },
    "lucide-react": { Copy: () => null },
  }, {}, ".tsx");
  const diagram = "graph TD\n  A --> B";
  const source = ["`mermaid`", "```ts", "const x = 1;", "```", "```Mermaid", diagram, "```"].join("\n");
  const render = props => renderToStaticMarkup(react.createElement(AgentMarkdown, {
    id: "message", project: null, source, copyCodeBlocks: true, renderMermaid: true, ...props,
  }));
  assert.doesNotMatch(render({ streaming: true }), /hidden=""/);
  render({ renderMermaid: false });
  assert.deepEqual(diagrams, []);
  const html = render({});
  assert.deepEqual(diagrams, [diagram]);
  assert.equal(html.match(/title="Copy code"/g).length, 2);
  assert.match(html, /<pre[^>]*hidden=""[^>]*><code class="language-Mermaid">graph TD/);
});

test("transcript menus distinguish blank space, messages and selected text", async () => {
  const { transcriptSelection } = await import("./agent/selected-markdown.ts");
  const state = { phase: "idle", conversation: { messages: [] } };
  const nodes = new Map();
  const hooks = [];
  let index, copied, selection, chatFolder = "chat";
  const render = (_, props) => { if (props.id) nodes.set(props.id, props); };
  class Element {
    closest(selector) {
      return selector === "[data-ai-chat-row]" && this.row ? { dataset: { aiChatRow: this.row } } : null;
    }
  }
  const { ChatModeTranscript } = await loadHelper("../components/ChatMode/Conversation/ChatModeTranscript", {
    "@/lib/agent/selected-markdown": {
      transcriptSelection: panel => transcriptSelection(panel, selection ?? null),
    },
    "@/lib/transcript-prompt": await import("./transcript-prompt.ts"),
    react: {
      useMemo: compute => compute(),
      memo: fn => fn, useEffect() {}, useLayoutEffect() {}, useRef: current => ({ current }),
      useState(initial) {
        const key = index++;
        if (!(key in hooks)) hooks[key] = initial;
        return [hooks[key], value => { hooks[key] = value; }];
      },
    },
    "react/jsx-runtime": { jsx: render, jsxs: render },
    "./ChatModeSession": { useChatSession: () => ({ chatFolder, scroll: {}, useAiChat: read => read(state) }) },
    "@/lib/agent-transcript-rows": { TRANSCRIPT_VIRTUAL_THRESHOLD: 10 },
    "../../ContextMenu": {}, "lucide-react": {},
  }, {
    Element, window: { getSelection: () => selection },
    navigator: { clipboard: { writeText: async text => { copied = text; } } },
  }, ".tsx");
  function draw() {
    nodes.clear();
    index = 0;
    ChatModeTranscript({ sid: id => id, visible: true, onCopyConversation: () => { copied = "all"; } });
  }
  function open(row) {
    draw();
    nodes.get("ai-chat-transcript").onContextMenu({
      target: Object.assign(new Element(), { row }), currentTarget: { contains: () => true },
      preventDefault() {}, stopPropagation() {},
    });
    draw();
  }
  open();
  assert.ok(nodes.has("ai-chat-focus-composer"));
  assert.equal(nodes.get("ai-chat-copy-conversation").disabled, true);
  assert.ok(!nodes.has("ai-chat-copy-message"));
  assert.ok(!nodes.has("ai-chat-copy-markdown"));
  state.conversation.messages.push({ id: "a", role: "user", text: "first\nsecond", attachments: [] });
  open("a");
  assert.ok(nodes.has("ai-chat-edit-message"));
  assert.ok(nodes.has("ai-chat-revert-message"));
  assert.equal(nodes.get("ai-chat-copy-message").label, "Copy Chat");
  assert.equal(nodes.get("ai-chat-copy-conversation").label, "Copy Entire Chat");
  nodes.get("ai-chat-copy-quote").onClick();
  assert.equal(copied, "> first\n> second");
  open("a");
  nodes.get("ai-chat-copy-markdown").onClick();
  assert.equal(copied, "first\nsecond");
  selection = { anchorNode: {}, toString: () => "second" };
  open("a");
  nodes.get("ai-chat-copy-markdown").onClick();
  assert.equal(copied, "second");
  open("a");
  nodes.get("ai-chat-copy-quote").onClick();
  assert.equal(copied, "> second");
  open("a");
  nodes.get("ai-chat-copy-message").onClick();
  assert.equal(copied, "first\nsecond");
  selection = null;
  open();
  nodes.get("ai-chat-copy-conversation").onClick();
  assert.equal(copied, "all");
  chatFolder = null;
  state.conversation.messages.push({ id: "b", role: "assistant", text: "reply", attachments: [] });
  open("b");
  nodes.get("ai-chat-copy-message").onClick();
  assert.equal(copied, "reply");
  open("b");
  nodes.get("ai-chat-copy-conversation").onClick();
  assert.equal(copied, "all");
  open();
  assert.ok(!nodes.has("ai-chat-message-menu"));
});

test("Chat tabs show the owning provider and distinguish live, finished and stopped replies", async () => {
  const nodes = new Map();
  function render(type, props) {
    if (typeof type === "function") return type(props);
    nodes.set(props.id, { ...props, type });
    return props;
  }
  const { ChatModeTabIcon } = await loadHelper("../components/ChatMode/ChatModeTabIcon", {
    "react/jsx-runtime": { jsx: render, jsxs: render },
    "lucide-react": { Loader2: "spinner", CircleCheck: "check", CircleSlash: "stopped", CircleX: "failed" },
    "../Agent/AgentBrandIcon": { AgentBrandIcon: "provider" },
    "@/lib/model-groups": await loadHelper("model-groups"),
    "@/lib/agent-models": await import("./agent-models.ts"),
    "@/lib/ai-chat-models": await loadHelper("ai-chat-models"),
    "@/lib/stores/settings": { useSettings: read => read({ aiChat: { models: { vercel: "openai/gpt-4o" } } }) },
  }, {}, ".tsx");
  const state = { models: [], phase: "idle", conversation: null };
  const session = { useAiChat: read => read(state) };
  ChatModeTabIcon({ id: "tab", session });
  assert.equal(nodes.get("tab-provider").agent, "codex");
  assert.ok(!nodes.has("tab-status"));
  state.conversation = { model: "anthropic/claude", messages: [] };
  state.phase = "streaming";
  ChatModeTabIcon({ id: "tab", liveId: "chat-live-test", session });
  assert.equal(nodes.get("tab-provider").agent, "claude");
  assert.equal(nodes.get("chat-live-test").type, "spinner");
  state.phase = "idle";
  for (const [outcome, icon] of [["done", "check"], ["cancelled", "stopped"], ["error", "failed"]]) {
    state.replyOutcome = outcome;
    ChatModeTabIcon({ id: "tab", session });
    assert.equal(nodes.get("tab-status").type, icon);
  }
  state.tabOptions = { model: "openai/gpt-4o" };
  ChatModeTabIcon({ id: "tab", session });
  assert.equal(nodes.get("tab-provider").agent, "codex");
  ChatModeTabIcon({ id: "saved", savedModel: "google/gemini" });
  assert.equal(nodes.get("saved-provider").agent, "antigravity");
});

test("the tab strip plus button creates an unfiled chat without forwarding the click event", async () => {
  let add;
  function render(_type, props) {
    if (props.id === "chat-tab-add") add = props.onClick;
    return props;
  }
  const { ChatModeTabs } = await loadHelper("../components/ChatMode/ChatModeTabs", {
    "./ChatModeTabIcon": { ChatModeTabIcon: () => null },
    "../../lib/stores/settings": { useSettings: select => select({ tabStyle: { showTitle: true, padding: 12, verticalPadding: 0, textSize: 12, width: 0 } }) },
    react: { useRef: () => ({}), useEffect: () => {}, useState: value => [value, () => {}] },
    "../ContextMenu": {},
    "react/jsx-runtime": { jsx: render, jsxs: render },
    "lucide-react": {},
    "@/lib/cn": { cn: () => "" },
    "../Editor/TabStripActions": { TabStripActions: () => null },
  }, {}, ".tsx");
  let state = restoreTabs(["project"]);
  state.tabs[0].draft = "keep";
  ChatModeTabs({
    state, titles: {}, sessions: new Map(),
    files: [], tools: { tabs: [], active: null },
    create: (project = UNFILED) => { state = selectChat(state, project, undefined, true); },
  });
  add({ type: "click" });
  assert.equal(state.tabs[1].project, UNFILED);
  assert.equal(state.active, state.tabs[1].key);
  assert.equal(state.tabs[0].draft, "keep");
});

test("Chat Mode file and tool tabs activate and close independently of the saved conversation", async () => {
  const nodes = new Map();
  const render = (_type, props) => {
    if (props.id) nodes.set(props.id, props);
    return props;
  };
  const { ChatModeTabs } = await loadHelper("../components/ChatMode/ChatModeTabs", {
    "./ChatModeTabIcon": { ChatModeTabIcon: () => null },
    "../../lib/stores/settings": { useSettings: select => select({ tabStyle: { showTitle: false, padding: 4, verticalPadding: 5, textSize: 14, width: 160 } }) },
    react: { useRef: () => ({}), useEffect: () => {}, useState: value => [value, () => {}] },
    "../ContextMenu": {},
    "react/jsx-runtime": { jsx: render, jsxs: render },
    "lucide-react": {},
    "@/lib/cn": { cn: () => "" },
    "../Editor/TabStripActions": { TabStripActions: () => null },
  }, {}, ".tsx");
  const state = restoreTabs(["project"]);
  const actions = [];
  ChatModeTabs({
    state, titles: {}, sessions: new Map(),
    files: [
      { kind: "file", id: "file-a", title: "notes.txt", dirty: true },
      { kind: "file", id: "file-b", title: "notes.txt", dirty: false },
    ],
    tools: {
      tabs: [{ kind: "browser", id: "browser-id", title: "Example" }, { kind: "terminal", id: "shell", title: "PowerShell" }],
      tail: ["browser-id", "shell", state.active],
      active: "file-a", select: id => actions.push(["select", id]), close: id => actions.push(["close", id]),
    },
  });
  assert.equal(nodes.get(`chat-select-${state.active}`)["aria-current"], false);
  assert.equal([...nodes.keys()].filter(id => id.startsWith("chat-select-")).at(-1), `chat-select-${state.active}`);
  assert.equal(nodes.get("chat-select-browser-id")["aria-current"], false);
  assert.equal(nodes.get("chat-select-file-a")["aria-current"], true);
  assert.equal(nodes.get("chat-select-file-a")["aria-label"], "notes.txt");
  assert.ok(nodes.has(`chat-tab-icon-${state.active}`));
  assert.match(nodes.get("chat-tabs-scroll").className, /editor-tabs-scroll/);
  assert.equal(nodes.get("chat-tab-file-a").style.width, 160);
  assert.equal(nodes.get("chat-tab-file-a").style.paddingBlock, 5);
  assert.equal(nodes.get("chat-tabs").style.height, "calc(2.5rem + 10px)");
  assert.equal(nodes.get("chat-select-file-b")["aria-current"], false);
  nodes.get("chat-select-file-b").onClick({ stopPropagation() {} });
  nodes.get("chat-close-file-a").onClick({ stopPropagation() {} });
  nodes.get("chat-select-shell").onClick({ stopPropagation() {} });
  nodes.get("chat-close-browser-id").onClick({ stopPropagation() {} });
  assert.deepEqual(actions, [["select", "file-b"], ["close", "file-a"], ["select", "shell"], ["close", "browser-id"]]);
});

test("Chat Mode selects ranges, toggles tabs and stops bulk close on cancellation", async () => {
  const nodes = new Map();
  const render = (_, props) => nodes.set(props.id, props);
  const values = [];
  let index;
  const { ChatModeTabs } = await loadHelper("../components/ChatMode/ChatModeTabs", {
    "./ChatModeTabIcon": { ChatModeTabIcon: () => null },
    "../../lib/stores/settings": { useSettings: select => select({ tabStyle: { showTitle: true, padding: 12, verticalPadding: 0, textSize: 12, width: 0 } }) },
    react: {
      useRef: () => ({}), useEffect: () => {},
      useState(initial) {
        const slot = index++;
        if (!(slot in values)) values[slot] = initial;
        return [values[slot], value => { values[slot] = value; }];
      },
    },
    "../ContextMenu": {},
    "react/jsx-runtime": { jsx: render, jsxs: render },
    "lucide-react": {},
    "@/lib/cn": { cn: () => "" },
    "../Editor/TabStripActions": {},
  }, {}, ".tsx");
  const state = restoreTabs(["project"]);
  const closed = [];
  function draw() {
    index = 0;
    nodes.clear();
    ChatModeTabs({
      state, titles: {}, sessions: new Map(), close: key => closed.push(key),
      files: ["a", "b"].map(id => ({ id, kind: "file", title: id, dirty: true })),
      tools: { active: null, tabs: [{ id: "shell", kind: "terminal" }],
        close: async key => { closed.push(key); return false; } },
    });
  }
  const event = { stopPropagation() {}, preventDefault() {} };
  draw();
  nodes.get("chat-select-shell").onClick({ ...event, shiftKey: true });
  draw();
  assert.equal(nodes.get("chat-select-b")["aria-pressed"], true);
  nodes.get("chat-select-b").onClick({ ...event, ctrlKey: true });
  draw();
  nodes.get("chat-tab-a").onContextMenu(event);
  draw();
  assert.equal(nodes.get("chat-tab-menu-close").label, "Close selected (3)");
  await nodes.get("chat-tab-menu-close").onClick();
  assert.deepEqual(closed, [state.active, "a"]);
  draw();
  nodes.get("chat-tab-b").onContextMenu(event);
  draw();
  assert.equal(nodes.get("chat-tab-menu-close").label, "Close");
  await nodes.get("chat-tab-menu-right").onClick();
  assert.deepEqual(closed, [state.active, "a", "shell"]);
});

test("Chat Files follow the current save mode and serialize edits during autosave", async () => {
  const editor = { autoSave: "off", autoSaveDelay: 650 };
  const doc = { name: "test.ts", project: UNFILED, text: "", original: "" };
  const writes = [];
  let edit, blur, text, timer, detach, finish, formatted = 0;
  const model = { getValue: () => text, dispose() {} };
  const instance = {
    addCommand() {}, dispose() {},
    onDidChangeModelContent(fn) { edit = value => { text = value; fn(); }; },
    onDidBlurEditorText(fn) { blur = fn; },
    getAction: () => ({ isSupported: () => true, run: async () => { formatted++; } }),
  };
  const monaco = { Uri: { from() {} }, KeyMod: {}, KeyCode: {},
    editor: { create: () => instance, createModel: () => model } };
  const { ChatModeEditor } = await loadHelper("../components/ChatMode/ChatModeEditor", {
    react: { useRef: () => ({ current: {} }), useImperativeHandle() {}, useEffect() {},
      useLayoutEffect(fn) { detach = fn(); } },
    "react/jsx-runtime": { jsx() {}, jsxs() {} }, "lucide-react": {},
    "@/lib/monaco/setup": { monaco, setupMonaco() {} }, "@/lib/monaco/theme": {},
    "@/lib/monaco/options": { editorOptions() {} }, "@/lib/monaco/layout": { watchEditorSize: () => () => {} },
    "@/lib/use-suggestions-disabled": { useSuggestionsDisabled() {} },
    "@/lib/chat-appearance": { useChatEditorAppearance() {} },
    "@/lib/stores/settings": { useSettings: Object.assign(() => editor, { getState: () => ({ editor }) }) },
    "@/lib/git-client": { chatModeRequest: (_, op) => new Promise(resolve => {
      writes.push([op.original, op.text]);
      finish = resolve;
    }) },
  }, { window: {
    setTimeout(fn, delay) { assert.equal(delay, 650); timer = fn; return 1; },
    clearTimeout() { timer = undefined; },
  } }, ".tsx");
  ChatModeEditor({ doc, folder: "config", changed() {}, error: assert.fail });
  edit("one");
  blur();
  assert.equal(timer, undefined);
  assert.equal(writes.length, 0);
  editor.autoSave = "onFocusChange";
  editor.formatOnSave = true;
  blur();
  await new Promise(setImmediate);
  assert.equal(formatted, 1);
  editor.autoSave = "afterDelay";
  edit("two");
  edit("three");
  detach();
  timer();
  assert.equal(writes.length, 1);
  finish();
  await new Promise(setImmediate);
  assert.deepEqual(writes, [["", "one"], ["one", "three"]]);
  finish();
  await new Promise(setImmediate);
  assert.equal(doc.original, "three");
});

test("Chat Mode settings and rail share overrides and preserve them while synced", async () => {
  const main = { editor: { fontSize: 14 }, tree: { textSize: 13, padding: 8, rowHeight: 22 } };
  const state = { sync: true };
  const useChatAppearance = Object.assign(() => state, { setState: patch => Object.assign(state, patch) });
  const nodes = new Map();
  const render = (_, props) => nodes.set(props.id, props);
  const { ChatAppearance } = await loadHelper("../components/Settings/ChatAppearance", {
    "./SettingsSwitch": { SettingsSwitch: "input" },
    "@/components/Combobox": { Combobox: "select" },
    "@/lib/chat-appearance": { useChatAppearance, mainAppearance: () => main },
    "@/lib/projects-metrics": {},
    "@/lib/stores/settings": { useSettings() {} },
    "react/jsx-runtime": { jsx: render, jsxs: render },
  }, {}, ".tsx");
  let opened = false;
  ChatAppearance({ prefix: "settings", onOpenEditor: () => { opened = true; } });
  nodes.get("settings-settings-link").onClick();
  assert.equal(opened, true);
  function control(prefix, key) {
    nodes.clear();
    ChatAppearance({ prefix });
    return nodes.get(prefix + "-" + key);
  }
  assert.equal(control("settings", "tree").disabled, true);
  control("rail", "sync-toggle").onChange({ target: { checked: false } });
  control("settings", "padding").onChange({ target: { valueAsNumber: 17 } });
  control("rail", "fontSize").onChange({ target: { valueAsNumber: 18 } });
  assert.equal(control("rail", "padding").value, 17);
  assert.equal(control("settings", "fontSize").value, 18);
  control("settings", "sync-toggle").onChange({ target: { checked: true } });
  assert.equal(control("rail", "padding").value, 8);
  assert.equal(control("rail", "fontSize").value, 14);
  control("rail", "sync-toggle").onChange({ target: { checked: false } });
  assert.equal(control("settings", "padding").value, 17);
});

test("chat panels resize from the inner edge without a right activity rail", async () => {
  const render = (type, props) => ({ type, ...props });
  const runtime = { jsx: render, jsxs: render };
  const { Splitter } = await loadHelper("../components/Splitter", {
    "react/jsx-runtime": runtime, "../lib/cn": { cn: () => "" },
  }, {}, ".tsx");
  const { ChatModeRail } = await loadHelper("../components/ChatMode/ChatModeRail", {
    react: { useRef: () => ({}), useState: initial => [initial], useLayoutEffect: () => {} },
    "react/jsx-runtime": runtime, "lucide-react": {}, "@/lib/cn": { cn: () => "" },
    "@/lib/stores/chat-mode": { CHAT_TOOLS_WIDTH: { min: 280, default: 390, max: 720 } },
    "../Splitter": { Splitter },
  }, {}, ".tsx");
  let width = 510;
  const props = { width, resize: next => { width = next; }, skills: [] };
  assert.equal(ChatModeRail({ ...props, tool: null }), null);
  for (const [tool, key] of [["skills", "ArrowRight"], ["models", "ArrowLeft"]]) {
    width = 510;
    const pane = ChatModeRail({ ...props, tool });
    assert.equal(pane.id, "chat-tools-pane");
    const [handle, panel] = pane.children;
    assert.equal(panel.style.width, 510);
    const separator = handle.type(handle);
    separator.onKeyDown({ key, preventDefault() {} });
    assert.equal(width, 526);
    separator.onDoubleClick();
    assert.equal(width, 390);
  }
});

test("the skill rail expands nested folders and restores browsing after search", async () => {
  const state = [];
  let cursor;
  const render = (type, props) => ({ type, ...props });
  const { ChatModeRail } = await loadHelper("../components/ChatMode/ChatModeRail", {
    react: {
      useRef: () => ({}), useLayoutEffect() {}, useMemo: fn => fn(),
      useState(initial) {
        const i = cursor++;
        if (!(i in state)) state[i] = initial;
        return [state[i], value => { state[i] = value; }];
      },
    },
    "react/jsx-runtime": { jsx: render, jsxs: render }, "lucide-react": {},
    "@/lib/cn": { cn: () => "" }, "../Splitter": {},
    "@/lib/stores/chat-mode": { CHAT_TOOLS_WIDTH: { min: 280, max: 720 } },
    "@/lib/skill-tree": await loadHelper("skill-tree"),
    "@/lib/agent-slash": { slashCommands: () => [{ skillId: "a", id: "check" }] },
  }, {}, ".tsx");
  let inserted;
  function view() {
    cursor = 0;
    const nodes = {};
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (node?.type?.name === "Library") return visit(node.type(node));
      if (node?.id) nodes[node.id] = node;
      if (node?.children) visit(node.children);
    }
    visit(ChatModeRail({ tool: "skills", width: 390, insert: value => { inserted = value; },
      skills: [{ id: "a", folder: "tools/web/check", name: "Check", hasSkillFile: true }] }));
    return nodes;
  }
  const leaf = "mode-library-skill-tools%2Fweb%2Fcheck";
  const nested = "mode-library-folder-tools%2Fweb-toggle";
  view()["mode-library-folder-tools-toggle"].onClick();
  assert.equal(view()[nested]["aria-expanded"], false);
  view()["mode-library-search"].onChange({ target: { value: "check" } });
  view()[leaf].onClick();
  assert.equal(inserted, "check");
  view()["mode-library-search"].onChange({ target: { value: "" } });
  assert.equal(view()[nested]["aria-expanded"], false);
  view()["mode-library-expand"].onClick();
  assert.ok(view()[leaf]);
  view()["mode-library-collapse"].onClick();
  assert.equal(view()[nested], undefined);
});

async function mountComposer(globals = {}, props = {}) {
  class Element { dataset = {}; }
  class Break extends Element {}
  const { ComposerInput } = await loadHelper("../components/Agent/ComposerInput", {
    "../../lib/agent-context": await loadHelper("agent-context"),
    "../../lib/markdown-fences": await loadHelper("markdown-fences"),
    react: {
      forwardRef: render => render,
      useRef: current => ({ current }),
      useImperativeHandle: (ref, create) => { ref.current = create(); },
      useLayoutEffect: () => {},
    },
    "react/jsx-runtime": { jsx: (_, props) => props, jsxs: (_, props) => props },
  }, { HTMLElement: Element, HTMLBRElement: Break, Node: { TEXT_NODE: 3 }, ...globals }, ".tsx");
  const api = {};
  const view = ComposerInput({ id: "test", value: "Re", onCaret: () => {}, ...props }, api);
  const input = view.children.find(child => child?.id === "test");
  return { api, input, Element, Break };
}

test("agent paste diverts large text before DOM insertion, including menu fallback, but leaves small text and media alone", async () => {
  const inserted = [], attached = [];
  const { api, input } = await mountComposer({
    window: { getSelection: () => null },
    document: { execCommand(command, _, text) { inserted.push([command, text.length]); return true; } },
  }, {
    onPaste: event => event.clipboardData.files.length > 0,
    onLargePaste: (text, code) => attached.push({ text, code }),
  });
  input.ref.current = { focus() {} };
  const paste = (text, files = []) => {
    let cancelled = false;
    input.onPaste({ clipboardData: { files, getData: () => text }, preventDefault() { cancelled = true; } });
    if (!files.length) assert.equal(cancelled, true);
  };
  const log = "@src/file.ts\r\n".repeat(100_000);
  paste("hello");
  paste(log);
  paste(log, [{}]);
  api.current.insertText(log);
  api.current.insertText(log, "code");
  api.current.insertText("hello", "code");
  assert.deepEqual(inserted, [["insertText", 5], ["insertText", "\n```\nhello\n```\n".length]]);
  assert.deepEqual(attached.map(item => item.code), [false, false, true]);
  assert.ok(attached.every(item => item.text === log));
});

test("composer menus use the last editing line, restore the caret and respect the next click", async () => {
  const { toggleListOnLine } = await loadHelper("composer-lists");
  const text = { nodeType: 3, textContent: "Re\nNext" };
  const selection = {
    anchorNode: text, anchorOffset: 1,
    removeAllRanges() {},
    addRange(range) { this.anchorOffset = range.offset; },
  };
  const { api, input } = await mountComposer({
    window: { getSelection: () => selection },
    document: { createRange: () => ({ setStart(node, offset) { this.offset = offset; }, collapse() {} }) },
  });
  input.ref.current = {
    childNodes: [text], contains: node => node === text,
    focus() { selection.anchorNode = text; selection.anchorOffset = 0; },
  };
  input.onMouseUp();
  selection.anchorNode = null;
  const edit = toggleListOnLine(text.textContent, api.current.editingCaret(), "bullet");
  assert.equal(edit.text, "- Re\nNext");
  assert.equal(edit.caret, 3);
  api.current.focusAtLastCaret();
  assert.equal(selection.anchorOffset, 1);
  selection.anchorOffset = 2;
  input.onMouseUp();
  assert.equal(api.current.caret(), 2);
});

test("the composer reads accessibility edits, line breaks and mention tokens before sending", async () => {
  const { api, input, Element, Break } = await mountComposer();
  const chip = new Element();
  chip.dataset.mentionToken = "notes.txt";
  input.ref.current = { childNodes: [
    { nodeType: 3, textContent: "Reply with OK only." }, new Break(), chip,
  ] };
  assert.equal(api.current.readValue(), "Reply with OK only.\n@notes.txt");
  input.ref.current.childNodes = [];
  assert.equal(api.current.readValue(), "");
});

test("API Chat drop references preserve project ownership without copying into Chat files", async () => {
  const tree = await loadHelper("tree");
  const paths = await loadHelper("paths", { "./tree": tree }, { navigator: { userAgent: "Windows" } });
  const { droppedFileReference, fileReferenceLabel } = await loadHelper("api-chat-project-files", { "./paths": paths });
  const shared = "C:/config/chats/files";
  const projects = [
    { id: "first", path: "C:/work", name: "First", localPath: true },
    { id: "nested", path: "C:/work/second", name: "Second", localPath: true },
    { id: "remote", path: "C:/remote", name: "Remote", localPath: false },
  ];
  const drop = detail => droppedFileReference(detail, shared, projects);
  assert.equal(drop({ path: "files/my file.txt", project: "C:/work" }), "project:first/files/my file.txt");
  assert.equal(drop({ path: "C:\\WORK\\second\\my file.txt" }), "project:nested/my file.txt");
  assert.equal(drop({ path: "my file.txt", project: shared }), "files/my file.txt");
  assert.equal(drop({ path: "C:/remote/file.txt" }), null);
  assert.equal(drop({ path: "C:/work/../elsewhere/file.txt" }), null);
  assert.equal(drop({ path: "C:/work/second" }), null);
  assert.equal(fileReferenceLabel("project:nested/my file.txt", projects), "Second · my file.txt");
});

test("API Chat only passes explicit project attachments to the Agent edit tools", async () => {
  const path = "project:code/src/my file.ts";
  const requests = [], results = [];
  const api = await loadChatStore({
    "../ai-chat-mentions": { attachmentsForChatSend: async (_text, _project, attachments) => attachments },
    "../ai-chat-gateway": { isAbort: () => false, gatewayErrorText: String, streamGatewayReply: async (prepared, _signal, handlers) => {
      assert.deepEqual(prepared.editableFiles.map(file => file.path), requests.at(-1).editFiles ? [path] : []);
      handlers.onEdit?.({ path, text: "updated" });
      return "Done.";
    } },
    "../chat-file-edits": await loadHelper("chat-file-edits", {}, { TextEncoder }),
    "./settings": { useSettings: { getState: () => ({ aiChat: { models: {} } }) } },
    "../chat-client": {
      aiChatSend: async request => {
        requests.push(request);
        const editableFiles = [path, "project:code/src/unattached.ts"].map(path => ({ path, original: "before", grant: "grant" }));
        return { turnId: "turn", conversation: { id: "chat", project: "owner", messages: [] }, editableFiles };
      },
      aiChatComplete: async result => results.push(result),
    },
  });
  for (const editFiles of [false, true]) {
    const store = api.createChatSession("settings").useAiChat;
    store.setState({ project: "owner", draft: "Look at this", editFiles, refresh: async () => {},
      attachments: [{ path, folder: false, selection: null }] });
    await store.getState().send();
    assert.equal(requests.at(-1).attachments[0].path, path);
    assert.equal(requests.at(-1).editFiles, editFiles);
    assert.equal(store.getState().error, null);
    assert.equal(results.at(-1)?.kind, "done", results.at(-1)?.message);
    assert.deepEqual(Array.from(store.getState().fileEdits, file => file.path), editFiles ? [path] : []);
  }
});

test("Chat Mode never expands file names in message text beyond the attached files", async () => {
  const fences = await loadHelper("markdown-fences");
  const skills = ["review", "write"].map(name => ({
    name, id: name, folder: name, description: "", hasSkillFile: true, scope: "library",
  }));
  const { attachmentsForChatSend } = await loadHelper("ai-chat-mentions", {
    "./markdown-fences": fences,
    "./paths": { isAbsolutePath: path => path.startsWith("/") },
    "./agent-mentions": await loadHelper("agent-mentions", { "./markdown-fences": fences }),
    "./agent-slash": await loadHelper("agent-slash", {
      "./markdown-fences": fences, "./agent-work-modes": { WORK_MODES: [{}, { label: "mode" }], workModeOf: () => ({ id: "agent", label: "Agent", hint: "" }) }, "./agent-modes": { allModes: () => [{ id: "plan", slash: "plan", hidden: false }, { id: "ask", slash: "ask", hidden: false }, { id: "swarm", slash: "swarm", hidden: false }, { id: "cheap", slash: "cheap", hidden: false }] },
    }),
    "./stores/skills": {
      chatLibrary: async () => skills,
      invokedSkillsPrompt: async (project, selected) => {
        assert.equal(project, null);
        return selected.map(s => s.id).join(",");
      },
    },
  });
  const attachments = await attachmentsForChatSend(
    '@"image (1).png" @notes.txt @skill:review /write @chat:agent:name @../outside /plugin/repo:skill',
    "project", [{ path: "notes.txt", selection: null, folder: false }], true);
  assert.deepEqual(Array.from(attachments, a => a.path), ["notes.txt", "skill:attached"]);
  assert.equal(attachments[1].selection, "review,write");
  const none = await attachmentsForChatSend("@private.txt @files/secret.txt @../outside", "project", [], true);
  assert.equal(none.length, 0);
});

test("clipboard imports attach returned project names, including screenshots and Explorer files", async () => {
  const attached = [];
  const { importChatFiles } = await loadHelper("chat-mode-paste", {
    "./git-client": { chatModeRequest: async (folder, op) => {
      assert.equal(folder, "config");
      assert.equal(op.project, "original");
      if (op.kind === "pasteFiles") return ["report.txt"];
      assert.equal(op.name, "image.png");
      assert.equal(op.data, "iVBORw==");
      return "image (1).png";
    } },
  }, { FileReader: class {
    readAsDataURL() { this.result = "data:image/png;base64,iVBORw=="; this.onload(); }
  } });
  const paste = files => importChatFiles("config", "original", files, name => attached.push(name));
  await paste([{ name: "", type: "image/png", size: 4 }]);
  await paste([]);
  await assert.rejects(paste([{ name: "large", size: 21 * 1024 * 1024 }]), /20 MB/);
  assert.deepEqual(attached, ["image (1).png", "report.txt"]);
});

import { startupState, initialMode } from "./window-state.ts";

test("new windows inherit the mode but never the primary tabs or drafts", () => {
  assert.equal(initialMode("workspace-dashboard-3"), "dashboard");
  assert.equal(initialMode("workspace-chat-42"), "chat");
  assert.equal(initialMode("workspace-knowledge-7"), "agent");
  assert.equal(initialMode("workspace-agent-13"), "agent");
  assert.equal(initialMode("main"), "agent");
  const primary = restoreTabs([]);
  primary.tabs[0].draft = "private";
  const second = restoreTabs([], startupState(true, primary));
  assert.equal(second.tabs[0].draft, "");
  assert.equal(restoreTabs([], startupState(false, primary)).tabs[0].draft, "private");
  const history = { [UNFILED]: [{ id: "one", project: UNFILED, title: "Shared", updatedAt: 1 }] };
  assert.equal(chatRows(second, history)[0].title, "Shared");
});

test("Agent Mode opens the last standalone file and keeps drafts across recent file selections", async () => {
  let saved;
  const { useFiles, openFiles, closeAgentFile, updateFile, forgetFile } = await loadHelper("standalone", {
    zustand: await import("zustand"),
    "./paths": { sameProject: (a, b) => a === b },
    "./workspace-state": { writeState: (_, state) => { saved = state; } },
    "./git-client": { standaloneDocument: async path => ({ path, file: { text: path } }) },
  });
  const state = useFiles.getState;
  await openFiles(["one.md", "two.md"], "agent");
  assert.equal(state().agentPath, "two.md");
  assert.equal(state().openNonce, 0);
  assert.equal(saved.active, "");
  assert.deepEqual([...saved.recent], ["two.md", "one.md"]);
  updateFile("two.md", { draft: "edited" });
  closeAgentFile();
  await openFiles(["one.md"], "agent");
  await openFiles(["two.md"], "agent");
  await forgetFile("one.md");
  assert.deepEqual([...state().recent], ["two.md"]);
  assert.equal(state().agentPath, "two.md");
  assert.equal(state().docs.get("two.md").draft, "edited");
  await openFiles(["chat.md"]);
  assert.equal(state().active, "chat.md");
  assert.equal(state().agentPath, "");
  assert.equal(state().openNonce, 1);
});

test("expanded mentions stay text across edits and only the selected copy loses its chip", async () => {
  const fences = await loadHelper("markdown-fences");
  const { composerParts, movePlainMentions, removeMentionSpan } = await loadHelper("agent-mentions", {
    "./markdown-fences": fences,
  });
  const text = "@file @file";
  const plain = new Set([6]);
  const parts = composerParts(text, null, undefined, plain);
  assert.equal(parts[0].kind, "mention");
  assert.equal(parts[1].text, " @file");
  const removed = removeMentionSpan(text, 0, 5);
  const shifted = movePlainMentions(plain, text, removed.text, removed.caret);
  assert.equal(composerParts(removed.text, null, undefined, shifted)[0].text, "@file");
  assert.equal(movePlainMentions(plain, text, "@file", 5).size, 0);
  assert.equal(movePlainMentions(shifted, "@file", text, 6).has(6), true);
  assert.equal(movePlainMentions(plain, text, "@file @edited", 13).has(6), true);
});
