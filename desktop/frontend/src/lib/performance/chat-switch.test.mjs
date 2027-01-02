import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";
import { create } from "zustand";
import * as retention from "./history-retention.ts";
import * as agentPlan from "../agent-plan.ts";
import * as agentContext from "../agent-context.ts";
import * as models from "../agent-models.ts";
import * as fast from "../fast-mode.ts";

const source = await readFile(new URL("../stores/agents.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const settle = (ms = 5) => new Promise(resolve => setTimeout(resolve, ms));

/** The real agent store. Everything that it imports and this file does not name does nothing. */
function setup({ runningTurns = async () => [], text = name => "saved " + name, rows = 1, paged = false, plans = {} } = {}) {
  const reads = [], copies = [], toasts = [], editors = [];
  let turn = 0;
  const saved = new Map();
  const idle = { getState: () => new Proxy({}, { get: () => () => undefined }), subscribe() {} };
  const read = async (project, name, recordId, known) => {
    reads.push([project, name, recordId]);
    const revision = text(name);
    if (known === revision) return { unchanged: true };
    copies.push(name);
    return { revision, older: paged ? { message: 3, part: 0, id: "older" } : undefined,
      entries: Array.from({ length: rows }, (_, i) => ({ kind: "message", id: "history-0-" + i, text: text(name) })) };
  };
  const modules = {
    zustand: { create },
    "../performance/history-retention": retention,
    "../performance/profiler": { profiling: false },
    "../paths": { relativeTo: () => null, projectKey: path => path, projectOwner: path => path, sameProject: (a, b) => a === b, newId: kind => kind === "turn" ? "turn-" + ++turn : kind + "-new" },
    "../workspace-state": {
      readState: (key, fallback) => saved.get(key) ?? fallback, writeState: (key, value) => saved.set(key, value),
      stateEntries: prefix => [...saved].filter(([key]) => key.startsWith(prefix)),
    },
    "./settings": { useSettings: { getState: () => ({ agents: { cacheChatPages: paged, defaultAgent: "codex", models: {}, thinking: {} } }), subscribe() {} },
      currentAgentPermissions: async () => ({ permissionMode: "read-project-strict" }) },
    "./editor": { useEditor: { getState: () => ({ tabs: {}, openPlan: (...args) => editors.push(args) }), subscribe() {} } },
    "./agent-catalog": { useAgentCatalog: { getState: () => ({ catalog: {}, advertised: null }) } },
    "../agent-models": models,
    "../fast-mode": fast,
    "../agent-modes": { isSimpleMode: id => id === "simple", modeOf: id => ({ id }), engineOf: () => "turn", modeSpecOf: () => null },
    "../agent-alerts": { alertAgentTurn: async () => {}, alertAgentApproval: async () => {}, alertAgentQuestion: async () => {} },
    "../chat-projects": { chatProjects: () => [], scopeKey: () => "", saveChatProjects() {} },
    "../agent-context": agentContext,
    "../agent-plan": agentPlan,
    "../agent-transcript-rows": { copyForTextBatch: items => [...items] },
    "../tree": { messageOf: String },
    "./toasts": { showToast: toast => String(toasts.push(toast)), dismissToast() {} },
    "../agent-summary": { createTitleRequests: () => ({ cancel() {} }), requestSummary: () => null },
    "../agent-work-modes": { workModeOf: id => ({ id: id ?? "agent" }) },
    "../transcript-prompt": { transcriptPrompt: text => ({ text, labels: [] }), withAttachments: text => text },
    "../agent-activity": { activityKey: (...parts) => parts.join("\0"), outcomeOf: kind => ({ kind }) },
    "../agent-client": {
      runningAgentTurns: runningTurns,
      isLegacyNoteSession: name => name === 'knowledge-vault' || name.startsWith('knowledge-vault-'),
      agentSessions: async () => [],
      listAgentPlans: async () => [],
      closeAgentSession: async () => {},
      agentSessionHistory: (project, agent, name, limit, recordId, known) => read(project, name, recordId, known),
      agentHistoryPage: (project, agent, name, recordId, cursor, known) => read(project, name, recordId, known),
      ...plans,
    },
    "../git-client": { activeSwarm: async () => null, activeCheap: async () => null, readPlanSource: plans.readPlanSource, transcriptSettings: async () => ({}) },
  };
  const api = {};
  const stub = new Proxy({}, { get: (_, key) => String(key).startsWith("use") ? idle : () => undefined });
  const handlers = {};
  new Function("require", "exports", "window", "document", "CSS", outputText)(id => modules[id] ?? stub, api, {
    setTimeout, clearTimeout, addEventListener(name, fn) { handlers[name] = fn; }, dispatchEvent() {},
  }, { querySelector: () => null }, { escape: String });
  const state = api.useAgents.getState;
  const texts = name => state().states[api.sessionKey("codex", name)]?.items.map(item => item.text);
  return { api, state, reads, copies, saved, texts, handlers, toasts, editors };
}

test("a project Markdown link persists separately, coalesces against the durable version and clears without writing the source", async () => {
  const calls = [];
  const { api, state, saved } = setup({ plans: {
    readPlanSource: async (_project, path) => ({ path, markdown: "initial" }),
    saveAgentPlan: async (...args) => { calls.push(args); },
  } });
  const modeKey = "agent-work-mode:work\0codex\0chat";
  saved.set(modeKey, "plan");
  state().setProject("work", { agent: "codex", name: "chat" });
  await settle();
  const key = api.sessionKey("codex", "chat");
  assert.equal(state().states[key].workMode, "ask");
  assert.equal(saved.get(modeKey), "ask");
  await state().attachPlan(key, "notes.md");
  await settle();
  assert.equal(state().states[key].plan.linkedPath, "notes.md");
  assert.equal(calls[0][6], undefined);
  state().editPlan(key, "intermediate");
  state().editPlan(key, "latest");
  api.flushPendingPlanWrites();
  state().editPlan(key, "again");
  api.flushPendingPlanWrites();
  await settle();
  assert.deepEqual(calls.slice(1).map(args => [args[3].markdown, args[6]]), [["latest", "initial"], ["again", "latest"]]);
  state().editPlan(key, null);
  await settle();
  assert.equal(state().states[key].plan, undefined);
  assert.deepEqual(calls.at(-1), ["work", "codex", "chat", null, []]);
});

test("New plan creates a managed draft in Ask and cannot replace an attached document", async () => {
  const writes = [];
  const { api, state, editors } = setup({ plans: { saveAgentPlan: async (...args) => writes.push(args) } });
  state().setProject("work", { agent: "codex", name: "chat" });
  state().setWorkMode("ask");
  const key = api.sessionKey("codex", "chat");
  await state().attachPlan(key, null);
  await state().attachPlan(key, null);
  await settle();
  assert.equal(state().states[key].workMode, "ask");
  assert.deepEqual(editors, [["codex", "chat"]]);
  assert.deepEqual(writes, [["work", "codex", "chat", { turnId: "plan-new", markdown: "# Plan\n\n" }, []]]);
  assert.match(state().notice, /Clear the current plan/);
});

test("a switch waits for the previous chat's last debounced file edit before saving the new link", async () => {
  const writes = [];
  const { api, state } = setup({ plans: {
    readPlanSource: async (_, path) => ({ path, markdown: "original" }),
    saveAgentPlan: async (_, agent, session, plan, _completed, _import, expected) => {
      if (expected !== undefined) await new Promise(resolve => setImmediate(resolve));
      writes.push([agent, session, plan.linkedPath, expected]);
    },
  } });
  state().setProject("work", { agent: "codex", name: "a" });
  const from = api.sessionKey("codex", "a"), to = api.sessionKey("claude", "b");
  await state().attachPlan(from, "roadmap.md");
  await state().prepareSession("claude", "b");
  state().editPlan(from, "latest");
  state().inheritPlan(from, to);
  await settle();
  assert.deepEqual(writes, [["codex", "a", "roadmap.md", undefined], ["codex", "a", "roadmap.md", "original"], ["claude", "b", "roadmap.md", undefined]]);
  assert.equal(state().states[to].plan.markdown, "latest");
  assert.notEqual(state().states[to].plan, state().states[from].plan);
});

test("a large clipboard attachment stays with its original project and never needs a disk path", async () => {
  const { api, state } = setup();
  const chat = { agent: "codex", name: "chat" };
  const key = api.sessionKey(chat.agent, chat.name);
  state().setProject("work", chat);
  const log = "line\n".repeat(50_000);
  state().addContext(agentContext.pastedTextContext(log));
  assert.equal(state().attachments[key].context[0].text, log);
  state().setProject("other", chat);
  assert.equal(state().attachments[key], undefined);
  state().setProject("work", chat);
  const [attachment] = state().attachments[key].context;
  assert.equal(attachment.text, log);
  state().removeContext(attachment.id);
  assert.equal(state().attachments[key].context.length, 0);
  await settle();
});

test("queued messages reread the original; a complete update writes before detaching", async () => {
  const requests = [], writes = [];
  let disk = "attached";
  const { api, state } = setup({ plans: {
    readPlanSource: async (_, path) => ({ path, markdown: disk }),
    saveAgentPlan: async (_, _agent, _chat, active, completed, _import, expected) => {
      writes.push([active?.markdown, completed.length, expected]);
      if (expected !== undefined) disk = active.markdown;
    },
    sendAgentPrompt: request => new Promise(resolve => requests.push({ ...request, resolve })),
  } });
  api.useAgents.setState({ noteCapturedChanges: () => true });
  state().setProject("work", { agent: "codex", name: "chat" });
  const key = api.sessionKey("codex", "chat");
  state().setWorkMode("simple");
  await state().attachPlan(key, "roadmap.md");
  disk = "before dispatch";
  state().send("first");
  state().send("second");
  await settle();
  assert.equal(requests.length, 1, state().states[key].error);
  assert.match(requests[0].prompt, /before dispatch/);
  disk = "after enqueue";
  requests[0].resolve({ turnId: requests[0].turnId, status: "done" });
  await settle();
  assert.equal(requests.length, 2, state().states[key].error);
  assert.match(requests[1].prompt, /after enqueue/);
  const { turnId, resolve } = requests[1];
  state().applyEvents([{ turnId, message: { params: { update: { sessionUpdate: "agent_message",
    content: { text: "<!-- plan-update -->\n- [x] Verified\n<!-- plan-complete -->" } } } } }]);
  assert.equal(disk, "after enqueue");
  resolve({ turnId, status: "done" });
  await settle();
  assert.equal(state().states[key].plan, undefined);
  assert.equal(disk, "- [x] Verified");
  assert.deepEqual(writes, [["attached", 0, undefined], [disk, 0, "after enqueue"], [undefined, 1, undefined]]);
});

test("explicit plan messages persist in all modes, but regular checklists do not", async () => {
  for (const workMode of ["ask", "simple", "security-test", "agent", "custom"]) {
    const writes = [];
    const { api, state, handlers } = setup({ plans: { saveAgentPlan: async (...args) => writes.push(args) } });
    state().setProject("work", { agent: "codex", name: "chat" });
    await settle();
    const key = api.sessionKey("codex", "chat");
    const chat = state().states[key];
    api.useAgents.setState({ states: { [key]: { ...chat, running: { turnId: "t", workMode } } } });
    const send = text => state().applyEvents([{ turnId: "t", message: { params: { update: {
      sessionUpdate: "agent_message", content: { text },
    } } } }]);
    send("- [ ] One\n- [ ] Two");
    assert.equal(state().states[key].plan, undefined);
    const action = "<!-- plan-update -->\n- [ ] Track this\n<!-- /plan-update -->";
    send(workMode === "security-test" ? "<!-- ce-ade-security-report -->\n" + JSON.stringify({ stale: false, draft: { planAction: action } }) : "Reply\n" + action);
    const saves = [];
    handlers["flush-chat-layout"]({ detail: saves });
    await Promise.all(saves);
    assert.deepEqual(writes, [["work", "codex", "chat", { turnId: "t", markdown: "- [ ] Track this" }, []]]);
  }
});

test("failed writes survive a refresh and offer a project-scoped retry", async () => {
  const saved = [];
  const { api, state, handlers, toasts } = setup({ plans: {
    listAgentPlans: async () => [{ agent: "codex", session: "chat", active: { turnId: "t", markdown: "old" } }],
    saveAgentPlan: async (...args) => { if (saved.push(args) === 1) throw new Error("read-only"); },
  } });
  state().setProject("one", { agent: "codex", name: "chat" });
  await settle();
  const key = api.sessionKey("codex", "chat");
  state().editPlan(key, "keep this");
  api.flushPendingPlanWrites();
  await settle();
  const detail = { dirty: false };
  handlers["check-window-close"]({ detail });
  assert.equal(detail.dirty, true);
  state().preloadPlans("one", true);
  await settle();
  assert.equal(state().states[key].plan.markdown, "keep this");
  assert.equal(toasts[0].projectKey, "one");
  toasts[0].action.onClick();
  await settle();
  assert.deepEqual(saved[1], saved[0]);
});

test("automatic empty-chat cleanup waits for plan hydration and keeps unsent plans", async () => {
  const gate = Promise.withResolvers();
  const removed = [];
  const { state } = setup({ plans: {
    listAgentPlans: () => gate.promise,
    discardEmptyAgentSession: async (_, _agent, name) => { removed.push(name); return false; },
  } });
  const rows = [{ name: "linked" }, { name: "blank" }, { name: "unused" }];
  state().preloadPlans("other");
  const pending = state().discardChats("other", "codex", rows, () => true);
  await settle();
  assert.deepEqual(removed, []);
  gate.resolve([
    { agent: "codex", session: "linked", active: { turnId: "a", markdown: "", linkedPath: "missing.md" } },
    { agent: "codex", session: "blank", active: { turnId: "b", markdown: "" } },
  ]);
  await pending;
  assert.deepEqual(removed, ["unused"]);
  assert.equal(state().activePlanKeys.size, 2);
});

test("a failed save blocks chat archival until the latest edit is durable", async () => {
  const calls = [];
  const { api, state, toasts } = setup({ plans: {
    listAgentPlans: async () => [{ agent: "codex", session: "chat", active: { turnId: "t", markdown: "old" } }],
    saveAgentPlan: async (_project, _agent, _name, plan) => {
      if (calls.push(plan.markdown) === 1) throw new Error("read-only");
    },
    archiveAgentPlans: async () => { calls.push("archive"); },
  } });
  state().setProject("work", { agent: "codex", name: "chat" });
  await settle();
  state().editPlan(api.sessionKey("codex", "chat"), "latest");
  await state().closeChats("work", "codex", ["chat"]);
  await settle();
  assert.deepEqual(calls, ["latest"]);
  toasts[0].action.onClick();
  await settle();
  assert.deepEqual(calls, ["latest", "latest", "archive"]);
});

test("closing an unopened project chat imports its old workspace plan before archival", async () => {
  const calls = [];
  const { api, state, saved } = setup({ plans: {
    saveAgentPlan: async (...args) => { calls.push(args); },
    archiveAgentPlans: async (...args) => { calls.push(args); },
  } });
  const key = "agent-plan:other\0codex\0chat";
  const active = { turnId: "first", markdown: "from workspace" };
  saved.set(key, { active });
  await state().closeChats("other", "codex", ["chat"]);
  await settle();
  assert.deepEqual(calls, [["other", "codex", "chat", active, [], true], ["other", "codex", "chat"]]);
  assert.equal(saved.get(key), null);
  assert.equal(api.savedPlans("other", "codex", "chat").active, undefined);
});

test("plan saves flush on switch and window close, and a slow save cannot resurrect a closed chat", async () => {
  const calls = [];
  const gate = Promise.withResolvers();
  const active = { turnId: "first", markdown: "draft" };
  const { api, state, handlers } = setup({ plans: {
    listAgentPlans: async project => project === "one" ? [{ agent: "codex", session: "chat", active, completed: [{ turnId: "old", markdown: "done" }] }] : [],
    saveAgentPlan: (...args) => { calls.push(["save", ...args]); return gate.promise; },
    archiveAgentPlans: async (...args) => { calls.push(["archive", ...args]); },
  } });
  const target = { agent: "codex", name: "chat" };
  state().setProject("one", target);
  await settle();
  const key = api.sessionKey("codex", "chat");
  state().editPlan(key, "latest");
  state().setProject("two", target);
  await settle();
  assert.equal(state().states[key].plan, undefined);
  assert.deepEqual(calls, [["save", "one", "codex", "chat", { ...active, markdown: "latest" }, []]]);
  await state().closeChats("one", "codex", ["chat"]);
  const saves = [];
  handlers["flush-chat-layout"]({ detail: saves });
  assert.equal(saves.length, 1);
  assert.equal(calls.length, 1);
  gate.resolve();
  await Promise.all(saves);
  assert.deepEqual(calls[1], ["archive", "one", "codex", "chat"]);
  assert.equal(api.savedPlans("one", "codex", "chat").active, undefined);
});

test("workspace plans migrate only after a successful write, and archived files leave the project cache", async () => {
  const gate = Promise.withResolvers();
  const { api, state, saved } = setup({ plans: { saveAgentPlan: () => gate.promise } });
  const key = "agent-plan:agent-work-mode:one\0codex\0chat";
  const active = { turnId: "first", markdown: "old workspace plan" };
  saved.set(key, { active });
  state().setProject("one", { agent: "codex", name: "chat" });
  await settle();
  assert.deepEqual(saved.get(key), { active });
  gate.resolve();
  await settle();
  assert.equal(saved.get(key), null);
  assert.deepEqual(api.savedPlans("one", "codex", "chat").active, active);
  state().setProject("two");
  state().setProject("one");
  await settle();
  assert.equal(state().states[api.sessionKey("codex", "chat")].plan, undefined);
  assert.equal(state().activePlanKeys.size, 0);
});

for (const cleared of [false, true]) test(`coordinated reload ${cleared ? 'rejects cleared' : 'restores pending'} requests without taking over the follower`, async () => {
  const session = 'assignment-12345678-aaaa-bbbb-cccc-123456789abc';
  const owner = {project: 'one', agent: 'codex', session, turnId: 'worker'};
  const row = {...owner, coordinated: true, recordId: 'record', prompt: 'Investigate', startedAt: 1};
  const question = {...owner, requestId: 'q', questions: [{question: 'Where?'}]};
  const permission = {turnId: 'worker', requestId: 'p', prompt: 'Check file', toolCall: null};
  let resolve, joins = 0, reads = 0;
  const {api, state, texts} = setup({ runningTurns: async () => [row], plans: {
    joinAgentTurn: async () => { joins++; },
    orchestratorPending: turn => new Promise(done => { assert.equal(turn, 'worker'); reads++; resolve = done; }),
  }});
  state().setProject('one', {agent: 'codex', name: session, recordId: 'record'});
  await settle();
  try {
    assert.equal(reads, 1);
    assert.equal(joins, 0);
    assert.deepEqual(texts(session), ['saved ' + session]);
    state().managedTurn({...row, done: false, status: null});
    assert.equal(reads, 1, 'a late start must not install a second owner');
    if (cleared) { state().clearPermissionRequest('p'); state().clearQuestionRequest('q'); }
    resolve({permission, questions: [question, {...question, turnId: 'other', requestId: 'wrong'}]});
    await settle();
    // No live event is needed to restore either control. A duplicate event
    // must also leave the original restored request intact.
    if (!cleared) {
      assert.equal(state().pendingQuestions.q, question);
      state().applyQuestionRequest({...question, title: 'duplicate'});
      assert.equal(state().pendingQuestions.q, question);
    }
    assert.deepEqual(Object.keys(state().pendingQuestions), cleared ? [] : ['q']);
    assert.deepEqual(Object.keys(state().pendingPermissions), cleared ? [] : ['p']);
    state().applyPermissionRequest({...permission, prompt: 'late event'});
    assert.equal(state().pendingPermissions.p?.prompt, cleared ? undefined : permission.prompt);
    if (!cleared) assert.equal(state().pendingPermissions.p.session, session);
  } finally {
    state().managedTurn({...row, done: true, status: 'done'});
  }
  await settle();
  assert.equal(state().states[api.sessionKey('codex', session)].running, null);
  assert.deepEqual(state().pendingQuestions, {});
  assert.deepEqual(state().pendingPermissions, {});
  assert.equal(reads, 1);
});

test('a managed prompt racing a history read keeps one live reply and the saved guidance labels', async () => {
  const session = 'orchestrator-12345678-aaaa-bbbb-cccc-123456789abc';
  const row = {project: 'one', agent: 'codex', session, recordId: 'record', turnId: 'parent', prompt: 'Review', startedAt: 1};
  const gate = Promise.withResolvers();
  const {state, texts, api} = setup({plans: {
    orchestratorPending: async () => ({permission: null, questions: []}),
    agentSessionHistory: () => gate.promise,
  }});
  state().setProject('one', {agent: row.agent, name: session, recordId: row.recordId});
  await settle();
  state().managedTurn({...row, done: false, status: null});
  try {
    state().applyEvents([{turnId: row.turnId, message: {params: {update: {
      sessionUpdate: 'agent_message_chunk', content: {text: 'answer'},
    }}}}]);
    gate.resolve({entries: [{kind: 'user', id: row.turnId, text: row.prompt, rules: ['UI'], skills: ['Review']},
      {kind: 'message', id: 'saved', text: 'answer'}]});
    await settle();
    assert.deepEqual(texts(session), ['Review', 'answer']);
    const [prompt] = state().states[api.sessionKey(row.agent, session)].items;
    assert.deepEqual(prompt.rules, ['UI']);
    assert.deepEqual(prompt.skills, ['Review']);
  } finally {
    state().managedTurn({...row, done: true, status: 'done'});
  }
});

test('coordinated reload after background completion replaces the streamed tail exactly once', async () => {
  const session = 'assignment-12345678-aaaa-bbbb-cccc-123456789abc';
  const target = {agent: 'codex', name: session, recordId: 'record'};
  const row = {project: 'one', agent: target.agent, session, recordId: target.recordId, turnId: 'worker', prompt: 'Investigate', startedAt: 1};
  let saved = 'previous';
  const {state, texts} = setup({text: name => name === session ? saved : 'unrelated', plans: {
    orchestratorPending: async () => ({permission: null, questions: []}),
  }});
  state().setProject('one', target);
  await settle();
  state().managedTurn({...row, done: false, status: null});
  try {
    state().applyEvents([{turnId: row.turnId, message: {params: {update: {
      sessionUpdate: 'ce_ade_rules', rules: ['base.mdc'], skills: ['Review'],
    }}}}]);
    assert.deepEqual(texts(session), ['previous', 'Investigate']);
    const prompt = Object.values(state().projectSessions('one'))[0].items.at(-1);
    assert.deepEqual(prompt.rules, ['base.mdc']);
    assert.deepEqual(prompt.skills, ['Review']);
    state().setProject('two', {agent: 'codex', name: 'other'});
    await settle();
    state().applyEvents([{turnId: row.turnId, message: {params: {update: {
      sessionUpdate: 'agent_message_chunk', content: {text: 'answer'},
    }}}}]);
    assert.deepEqual(texts('other'), ['unrelated']);
    assert.equal(Object.values(state().projectSessions('one'))[0].items.at(-1).text, 'answer');
    saved = 'answer';
  } finally {
    state().managedTurn({...row, done: true, status: 'done'});
  }
  assert.equal(state().hasChatWork('one', 'codex', session), false);
  state().setProject('one', target);
  await settle();
  assert.deepEqual(texts(session), ['answer']);
});

test("a project switch reads only the chat that was clicked, by its record", async () => {
  const { state, reads, copies, saved, texts } = setup();
  saved.set("agent:one", { agent: "codex", name: "last" });
  state().setProject("one", { agent: "codex", name: "clicked", recordId: "record" });
  state().select("codex", "clicked", "record");
  await settle();
  assert.deepEqual(copies, ["clicked"]);
  assert.ok(reads.every(read => read.join() === "one,clicked,record"));
  assert.deepEqual(texts("clicked"), ["saved clicked"]);
  assert.deepEqual(saved.get("agent:one"), { agent: "codex", name: "clicked" });
  state().setProject("two");
  state().setProject("one");
  assert.equal(state().active.name, "clicked");
});

test("switching back shows the transcript at once and keeps unchanged rows", async () => {
  let reply = "before";
  const { api, state, copies, texts } = setup({ text: () => reply });
  const chat = { agent: "codex", name: "chat", recordId: "record" };
  const items = () => state().states[api.sessionKey("codex", "chat")].items;
  state().setProject("one", chat);
  await settle();
  const first = items();
  for (const project of ["two", "three", "four"]) state().setProject(project);
  state().setProject("one", chat);
  assert.equal(items(), first);
  await settle();
  assert.equal(items(), first);
  state().setProject("two");
  reply = "after";
  state().setProject("one", chat);
  assert.deepEqual(texts("chat"), ["before"]);
  await settle();
  assert.deepEqual(texts("chat"), ["after"]);
  assert.equal(copies.filter(name => name === "chat").length, 2);
});

for (const paged of [false, true]) test("a long chat is kept too, and an unchanged one is not copied again" + (paged ? " with cached pages" : ""), async () => {
  const { api, state, copies, texts } = setup({ rows: 1500, paged });
  const chat = { agent: "codex", name: "long", recordId: "record" };
  state().setProject("one", chat);
  await settle();
  state().setProject("two");
  state().setProject("one", chat);
  assert.equal(texts("long").length, 1500);
  await settle();
  assert.equal(texts("long").length, 1500);
  assert.equal(state().states[api.sessionKey("codex", "long")].older?.message, paged ? 3 : undefined);
  // Opening other chats in between must not push this one out.
  for (const name of ["b", "c"]) {
    state().setProject("two");
    state().setProject("one", { agent: "codex", name, recordId: name });
    await settle();
  }
  state().setProject("two");
  state().setProject("one", chat);
  assert.equal(texts("long").length, 1500);
  await settle();
  assert.deepEqual(copies.filter(name => name !== "main"), ["long", "b", "c"]);
});

test("a slow agent service does not hold the saved messages back or hide a reply that lands meanwhile", async () => {
  let answer, reply = "partial";
  const { state, texts } = setup({ runningTurns: () => new Promise(resolve => { answer = resolve; }), text: () => reply });
  state().setProject("one", { agent: "codex", name: "chat", recordId: "record" });
  await settle();
  assert.deepEqual(texts("chat"), ["partial"]);
  reply = "finished";
  answer([]);
  await settle(20);
  assert.deepEqual(texts("chat"), ["finished"]);
});

test("an early read never lands in a project opened after it", async () => {
  const { state, texts } = setup({ runningTurns: () => new Promise(() => {}), text: () => "from " + state().project });
  state().setProject("one", { agent: "codex", name: "chat", recordId: "a" });
  state().setProject("two", { agent: "codex", name: "chat", recordId: "b" });
  const before = texts("chat");
  await settle();
  assert.deepEqual(before, []);
  assert.deepEqual(texts("chat"), ["from two"]);
});
