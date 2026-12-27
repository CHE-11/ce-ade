import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";
import * as models from "./agent-models.ts";
import * as fast from "./fast-mode.ts";

// Exercise the store actions through the native prompt boundary, holding the
// dispatched turn open so the remaining queue and composer can be inspected.
const store = await readFile(new URL("./stores/agents.ts", import.meta.url), "utf8");
const section = (start, end) => store.slice(store.indexOf(start), store.indexOf(end, store.indexOf(start)));
const js = ts.transpileModule([
  section("function queueOptions(", "type Queued ="),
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
    simpleAttachmentContext: () => ({}), withAttachments: (text, prior) => prior + "|" + text,
    transcriptDestinations: new Map(), transcriptDestination: noop, turnOwners: new Map(), signalActivity: noop,
    sendAgentPrompt: request => { requests.push(request); return new Promise(noop); },
  };
  const actions = new Function(...Object.keys(mocks), js + "\nreturn actions;")(...Object.values(mocks));
  return { actions, state, requests, tabs, binds, links, saved, settings, chat: () => state.states[source.key] };
}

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
  assert.deepEqual([r.agent,r.recordId,r.turnId,r.model,r.thinking,r.prompt],
    ["claude","new","b","two","high","recent reply|b"]);
  assert.deepEqual(binds,[["p","claude","chat","new","tree"]]);
  assert.deepEqual(links,[["project/p/codex/old","project/p/claude/new"]]);
  assert.deepEqual(tabs,[["p","codex","chat","claude","chat"]]);
  assert.deepEqual(state.states["claude:chat"].queue.map(q => [q.turnId,q.model]), [["a","two"],["c","special"]]);
  assert.deepEqual(state.attachments["claude:chat"].media,["preview"]);
  assert.equal(saved.get("claude:chat"),"draft");
  assert.equal(chat().queue.length, 0);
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
