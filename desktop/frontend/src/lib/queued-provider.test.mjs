import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";
import * as models from "./agent-models.ts";
import * as fast from "./fast-mode.ts";
import { planDirective, planRequest } from "./agent-plan.ts";
import { fileContext, hasPromptAttachment, pastedTextContext, pasteLimitError, resolveAttachedPath, simpleAttachmentContext } from "./agent-context.ts";

// Exercise the store actions through the native prompt boundary, holding the
// dispatched turn open so the remaining queue and composer can be inspected.
const store = await readFile(new URL("./stores/agents.ts", import.meta.url), "utf8");
const section = (start, end) => store.slice(store.indexOf(start), store.indexOf(end, store.indexOf(start)));
const js = ts.transpileModule([
  section("function queueOptions(", "type Queued ="),
  section("function attachmentOf(", "export type SessionState"),
  section("  const switchingQueue =", "  const waitForSummary ="),
  "const actions = {", section("    removeQueued: (turnId,", "    addContext: (context,"), "};",
].join("\n"), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

function setup(background = false) {
  const requests = [], binds = [], links = [], tabs = [];
  const source = { agent: "codex", name: "chat", key: "codex:chat", recordId: "old", workMode: "simple",
    items: [{ kind: "message", text: "recent reply" }],
    queue: ["a", "b", "c"].map(turnId => ({ turnId, text: turnId, model: "one", thinking: "low",
      fast: true, workMode: "simple", context: [], media: [] })) };
  const state = { project: "p", states: { [source.key]: source }, active: { agent: "codex", name: "chat" },
    sessions: [], attachments: { [source.key]: { media: ["preview"] } },
    select(agent, name) { state.active = { agent, name }; }, clearChanged() {} };
  const sessions = state.states;
  if (background) {
    state.project = "other";
    state.states = {};
  }
  const noop = () => {};
  const settings = { models: { claude: "two", codex: "one" }, thinking: { claude: "high" }, customAgents: [] };
  const patch = (key, fn) => {
    const owned = background ? sessions : state.states;
    owned[key] = { ...owned[key], ...fn(owned[key]) };
  };
  const saved = new Map([["codex:chat", "draft"]]);
  const mocks = {
    ...models, ...fast, get: () => state, set: patch => Object.assign(state, patch),
    fileContext, hasPromptAttachment, pastedTextContext, pasteLimitError, resolveAttachedPath, planDirective, planRequest,
    planForTurn: async () => state.plan,
    savePlan: (...args) => { state.savedPlan = args; },
    sameContext: (a,b) => a.path === b.path && a.text === b.text,
    mediaInfo: path => path.endsWith(".png"),
    mediaFromPath: async (_, path) => ({ media: { path, name: path.split("/").at(-1), kind: "image", mime: "image/png", previewUrl: null } }),
    mediaFromFile: async (_, file) => ({ media: { path: "/temp/" + file.name, name: file.name, kind: "image", mime: file.type, previewUrl: "blob:test" } }),
    releasePreview: url => { if (url) state.released = url; },
    agentPathBlocked: async (_, path) => path === "private" ? "Blocked" : null,
    workspaceProjects: () => null, relativeTo: (_, path) => path.slice(2),
    contextMentionToken: item => item.text == null ? item.path : null,
    mentionSpans: text => [...text.matchAll(/@(\S+)/g)].map(match => ({ token: match[1], start: match.index, end: match.index + match[0].length })),
    removeMentionSpan: (text, start, end) => ({ text: text.slice(0, start) + text.slice(end) }),
    useSettings: { getState: () => ({ agents: settings }) },
    useAgentCatalog: { getState: () => ({ catalog: {}, advertised: null }) },
    sessionsFor: project => project === "p" ? (background ? sessions : state.states) : undefined,
    savedActive: () => source, projectSnapshots: new Map(), sessionKey: (a,n) => a + ":" + n, activityKey: (...args) => args.join("/"),
    patchOwnedSession: (_,key,fn) => patch(key,fn), patchSession: patch, pendingQueueCancels: new Set(),
    agentSessions: async () => [{ name: "chat", recordId: "old", cwd: "tree" }],
    newId: kind => kind, newAgentSession: async () => ({ recordId: "new" }),
    setSessionWorktree: async (...args) => binds.push(args), discardEmptyAgentSession: async () => true,
    sameProject: (a,b) => a === b, projectKey: p => p, identity: async (...parts) => parts.join("/"),
    conversationContext: chat => chat.items.at(-1).text, linkProvider: (...args) => links.push(args),
    emptySession: (_,agent,name,workMode,model) => ({ agent,name,key:agent+":"+name,workMode,model,items:[] }),
    window: new EventTarget(), AGENT_FLUSH_DRAFT_EVENT: "flush", AGENT_MOVE_DRAFT_EVENT: "move",
    AGENT_DRAFT_PRESENCE_EVENT: "presence", composerDraftKey: (_,a,n) => a+":"+n, readState: k => saved.get(k),
    writeState: (k,v) => saved.set(k,v), saveChatOptions: noop, workModeKey: () => "mode",
    chatProjects: () => [], scopeKey: noop, messageOf: e => e.message,
    useEditor: { getState: () => ({ followQueuedProvider: (...args) => tabs.push(args) }) },
    useWorkspace: { getState: () => ({ captureBaseline: noop }) }, profiling: false,
    retainTail: (_,items) => ({ items }), ITEM_LIMIT: 100, remember: noop, updateChatTitle: noop,
    isSimpleMode: () => true, workModeOf: id => ({ id }), modeOf: () => ({}), engineOf: noop, modeSpecOf: noop,
    useChatStats: { getState: () => ({ beginTurn: noop, noteInputs: noop }) },
    localStops: new Map(), pendingSession: new Map(), currentAgentPermissions: async () => ({}),
    simpleAttachmentContext, withAttachments: (text, prior) => prior + "|" + text,
    transcriptDestinations: new Map(), transcriptDestination: noop, turnOwners: new Map(), signalActivity: noop,
    sendAgentPrompt: request => { requests.push(request); return new Promise(noop); },
  };
  const actions = new Function(...Object.keys(mocks), js + "\nreturn actions;")(...Object.values(mocks));
  return { actions, state, requests, tabs, binds, links, saved, settings, chat: () => state.states[source.key] };
}

test("Simple receives the plan present at dispatch without changing the queued request or mode", async () => {
  const { actions, state, chat, requests } = setup();
  chat().queue[0].text = "/plan design the widget";
  state.plan = { turnId: "plan", markdown: "# Latest from disk", linkedPath: "docs/roadmap.md" };
  actions.sendQueuedNow("a");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests[0].workMode, "simple");
  assert.match(requests[0].prompt, /docs\/roadmap.md/);
  assert.equal(requests[0].prompt.split("# Latest from disk").length, 2);
  assert.match(requests[0].prompt, /Plan only.*\n\ndesign the widget$/);
  assert.equal(chat().running.prompt, "/plan design the widget");
});

test("a queued paste needs no caption and sends its content, not a project file reference", async () => {
  const { actions, chat, requests, state } = setup();
  const text = "content from clipboard\r\n".repeat(500);
  const attach = pastedText => actions.attachQueued("a", [{ pastedText }], { agent: "codex", session: "chat" }, "p", false);
  await attach(text);
  await attach("x".repeat(2_000_000));
  assert.match(state.notice, /2 million/);
  assert.equal(chat().queue[0].context.length, 1);
  actions.updateQueued("a", "");
  assert.equal(chat().queue[0].text, "");
  actions.updateQueued("a", { removeContext: chat().queue[0].context[0].id });
  assert.equal(chat().queue[0].context.length, 1, "cannot leave an empty queued message");
  actions.sendQueuedNow("a");
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(requests[0].prompt.includes(text));
  assert.deepEqual(requests[0].rulePaths, []);
});

test("queued files follow the turn through reordering and send without changing the draft", async () => {
  const {actions, state, chat, requests} = setup();
  const target = {agent: "codex", session: "chat"};
  const pending = actions.attachQueued("b", ["p/doc.md", "p/img.png", "p/doc.md", "p/img.png", "p/private"], target, "p", false);
  actions.reorderQueued("b", 0, target);
  actions.updateQueued("b", "edited", target);
  await pending;
  const [item, other] = chat().queue;
  assert.deepEqual(item.context.map(file => file.path), ["doc.md"]);
  assert.deepEqual(item.media.map(file => file.path), ["p/img.png"]);
  assert.equal(state.notice, "Blocked");
  assert.equal(item.text, "edited");
  assert.deepEqual(other.context, []);
  actions.updateQueued("b", { removeContext: item.context[0].id }, target);
  assert.deepEqual(chat().queue[0].context, []);
  actions.sendQueuedNow("b", target);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(chat().error ?? null, null);
  assert.deepEqual(requests[0].attachments.map(file => file.path), ["p/img.png"]);
  assert.deepEqual(state.attachments["codex:chat"].media, ["preview"]);
});

test("pasted screenshots and dropped paths stay with their queued row and release previews", async () => {
  const {actions, chat, state} = setup();
  await actions.attachQueued("c", [
    new File(["image"], "clip.png", {type: "image/png"}),
    {path: "report.md", project: "/other", folder: false},
    {path: "assets", folder: true},
  ], {agent: "codex", session: "chat"}, "p", false);
  const item = chat().queue[2];
  assert.deepEqual(item.context.map(file => [file.path, !!file.folder]), [["/other/report.md", false], ["assets", true]]);
  assert.deepEqual(item.media.map(file => file.path), ["/temp/clip.png"]);
  assert.equal(item.media[0].previewUrl, undefined);
  assert.equal(state.released, "blob:test");
  assert.equal(item.text, "c");
  assert.deepEqual(state.attachments["codex:chat"].media, ["preview"]);
});

test("removing queued media also clears its linked mention but cannot empty a turn", () => {
  const {actions, chat} = setup();
  const media = {path: "p/img.png", mentionToken: "img.png"};
  Object.assign(chat().queue[0], {text: "@img.png", media: [media], context: [{id: "ref", path: "img.png"}]});
  actions.updateQueued("a", {removeMedia: media.path});
  assert.equal(chat().queue[0].media.length, 1);
  actions.updateQueued("a", "Inspect @img.png");
  actions.updateQueued("a", {removeMedia: media.path});
  const [item] = chat().queue;
  assert.equal(item.text, "Inspect");
  assert.deepEqual(item.context, []);
  assert.deepEqual(item.media, []);
});

test("a late picker result cannot attach to the next queued turn", async () => {
  const {actions, chat} = setup();
  const pending = actions.attachQueued("a", ["p/doc.md"], {agent: "codex", session: "chat"}, "p", false);
  actions.removeQueued("a");
  await pending;
  assert.deepEqual(chat().queue.map(item => item.context), [[], []]);
});

test("explicit choices follow queue order and restore inheritance when cleared", () => {
  const {actions, chat} = setup();
  actions.configureQueued("c", {provider:"codex"});
  actions.configureQueued("a", {provider:"claude"});
  const models = () => chat().queue.map(q => q.model);
  assert.deepEqual(models(), ["two", "two", "one"]);
  actions.configureQueued("b", {model:"special"});
  actions.reorderQueued("a", 1);
  assert.deepEqual(models(), ["one", "two", "one"]);
  actions.configureQueued("c", {provider:null});
  assert.deepEqual(models(), ["one", "two", "two"]);
  actions.removeQueued("a");
  assert.deepEqual(models(), ["one", "one"]);
});

test("send now continues on the new record with context, draft, worktree and remaining queue", async () => {
  const {actions, state, requests, tabs, binds, links, saved, chat} = setup();
  actions.configureQueued("b", {provider:"claude"});
  actions.sendQueuedNow("b");
  actions.sendQueuedNow("b");
  actions.configureQueued("c", {model:"special"});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(chat().error ?? null, null);
  assert.deepEqual(state.active, {agent:"claude",name:"chat"});
  assert.equal(requests.length, 1);
  const [r] = requests;
  assert.deepEqual([r.agent,r.recordId,r.turnId,r.model,r.thinking], ["claude","new","b","two","high"]);
  assert.match(r.prompt, /<!-- \/ce-ade-plan -->\n\nrecent reply\|b$/);
  assert.deepEqual(binds,[["p","claude","chat","new","tree"]]);
  assert.deepEqual(links,[["project/p/codex/old","project/p/claude/new"]]);
  assert.deepEqual(tabs,[["p","codex","chat","claude","chat"]]);
  assert.deepEqual(state.states["claude:chat"].queue.map(q => [q.turnId,q.model]), [["a","two"],["c","special"]]);
  assert.deepEqual(state.attachments["claude:chat"].media,["preview"]);
  assert.equal(saved.get("claude:chat"),"draft");
  assert.equal(chat().queue.length, 0);
});

test("a provider switch takes the freshly hydrated link, not the old composer snapshot", async () => {
  const {actions, state, chat, requests} = setup();
  state.plan = { turnId: "p7", linkedPath: "design.md", markdown: "# Updated plan" };
  chat().plan = { ...state.plan, markdown: "# Old plan" };
  actions.configureQueued("a", {provider:"claude"});
  actions.sendQueuedNow("a");
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(state.savedPlan, ["p", "claude", "chat", state.plan]);
  assert.match(requests[0].prompt, /# Updated plan/);
  assert.doesNotMatch(requests[0].prompt, /# Old plan/);
});

test("a mobile switch on a background project leaves the active composer alone", async () => {
  const {actions, state, requests, tabs} = setup(true);
  const target = { agent: "codex", session: "chat" };
  actions.configureQueued("a", {provider:"claude"}, target, "p");
  actions.sendQueuedNow("a", target, "p");
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requests.map(r => [r.project, r.agent]), [["p", "claude"]]);
  assert.deepEqual(state.states, {});
  assert.equal(state.active.agent, "codex");
  assert.equal(tabs[0][0], "p");
});

test("a removed head cannot dispatch a stale provider or consume the following turn", async () => {
  const {actions, requests, tabs} = setup();
  actions.configureQueued("a", {provider:"claude"});
  actions.sendQueuedNow("a");
  actions.removeQueued("a");
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requests.map(r => [r.turnId, r.agent]), [["b","codex"]]);
  assert.deepEqual(tabs, []);
});

test("Model Ignore keeps a newly excluded queued turn for retry instead of sending the provider default", async () => {
  for (const pattern of ["codex/*", "one"]) {
    const {actions, settings, requests, chat} = setup();
    settings.modelIgnore = pattern;
    actions.sendQueuedNow("a");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(requests.length, 0);
    assert.equal(chat().queue[0].turnId, "a");
    assert.match(chat().error, /Model Ignore/);
    settings.modelIgnore = "";
    actions.sendQueuedNow("a");
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(requests.map(r => r.model), ["one"]);
  }
});

test("a disabled destination leaves the message queued for retry", async () => {
  const {actions, settings, requests, chat} = setup();
  actions.configureQueued("a", {provider:"claude"});
  settings.enabledAgents = ["codex"];
  actions.sendQueuedNow("a");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.length, 0);
  assert.equal(chat().queue[0].turnId,"a");
  assert.match(chat().error,/no longer enabled/);
});
