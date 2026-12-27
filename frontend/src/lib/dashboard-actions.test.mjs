import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as icons from "lucide-react";
import * as jsx from "react/jsx-runtime";
import ts from "typescript";

async function load(path, modules = {}) {
  const source = await readFile(new URL(path, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports = {};
  vm.runInNewContext(outputText, {
    exports,
    require: (name) => name === "react/jsx-runtime" ? jsx : modules[name] ?? {},
    document: { getElementById: () => null },
    HTMLInputElement: class {}, HTMLTextAreaElement: class {},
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
