import test from "node:test";
import assert from "node:assert/strict";
import { agentFast, gatewayFast, gatewayTier, supportsFast } from "./fast-mode.ts";

test("Fast requires exact account and model support", () => {
  const rows = [{ agent: "codex", session: "ce-ade-models", cwd: "", models: [
    { id: "a", fast: true }, { id: "b", fast: false },
  ] }];
  assert.equal(supportsFast(rows, "codex", "a"), true);
  assert.equal(supportsFast(rows, "codex", "b"), false);
  assert.equal(supportsFast(rows, "custom", "a"), false);
  assert.equal(supportsFast(null, "codex", "a"), false);
});

test("explicit regular overrides a Fast default until model reset", () => {
  const settings = { modelFast: { codex: { a: true } } };
  assert.equal(agentFast(settings, "codex", "a", false), false);
  assert.equal(agentFast(settings, "codex", "a", null), true);
  assert.equal(agentFast(settings, "codex", "b", null), false);
  assert.equal(agentFast({}, "codex", "a"), false);
});

test("Vercel Fast uses speed on documented and newly advertised base models", () => {
  const catalog = [{ id: "new/base", fast: true }, { id: "custom/gpt-5.4", fast: false }];
  for (const id of ["anthropic/claude-opus-5", "moonshotai/kimi-k2.7-code", "zai/glm-5.2", "new/base"]) {
    assert.deepEqual(gatewayTier(gatewayFast(id, catalog)), { providerOptions: { gateway: { speed: "fast" } } });
  }
  assert.deepEqual(gatewayTier(gatewayFast("openai/gpt-5.4", [])), { providerOptions: { gateway: { serviceTier: "priority" } } });
  assert.equal(gatewayFast("openai/gpt-5.4", [{ id: "openai/gpt-5.4", fast: true }]), "fast");
  assert.equal(gatewayFast("new/priority", [{ id: "new/priority", priority: true }]), "priority");
  assert.equal(gatewayFast("new/both", [{ id: "new/both", priority: true, fast: true }]), "fast");
  assert.equal(gatewayFast("openai/gpt-5.4", [{ id: "openai/gpt-5.4", fast: false, priority: false }]), undefined);
  assert.equal(gatewayFast("custom/gpt-5.4", catalog), undefined);
  assert.deepEqual(gatewayTier(undefined), {});
});

test("Model Ignore blocks saved Gateway tools before generation and respects rule changes", async () => {
  const aiChat = { modelIgnore: "blocked/*\nTest Preview" };
  const calls = [];
  const api = await isolatedModule("./ai-chat-gateway.ts", {
    "./stores/settings": { useSettings: { getState: () => ({ aiChat }) } },
    "./agent-models": await import("./agent-models.ts"),
    "./chat-client": { aiChatModels: async () => [{ id: "alias", name: "Test Preview" }], aiChatGatewayKey: async () => "fake" },
    ai: { createGateway: () => model => model, generateText: async ({ model }) => {
      calls.push(model);
      return { text: "ok", usage: { outputTokenDetails: {} } };
    } },
  });
  const complete = id => api.completeCode(id, "example", 20, new AbortController().signal, "complete");
  await assert.rejects(complete("blocked/custom"), /Model Ignore/);
  await assert.rejects(complete("alias"), /Model Ignore/);
  assert.deepEqual(calls, []);
  aiChat.modelIgnore = "";
  await complete("alias");
  assert.deepEqual(calls, ["alias"]);
});

test("AI Chat uses the native Gateway catalog including models beyond the old cap", async () => {
  const models = Array.from({ length: 401 }, (_, i) => ({ id: "test/" + i, name: String(i) }));
  models.push({ id: "zai/glm-5.2", name: "GLM", fast: true });
  const api = await isolatedModule("./ai-chat-gateway.ts", {
    "./chat-client": { aiChatModels: async provider => {
      assert.equal(provider, "vercel");
      return models;
    } },
  });
  assert.equal((await api.listGatewayModels()).at(-1).fast, true);
});

test("Gateway streams the selected model, thinking and priority without tools", async () => {
  const calls = [];
  const api = await isolatedModule("./ai-chat-gateway.ts", {
    "./fast-mode": { gatewayTier },
    "./chat-client": { aiChatGatewayKey: async () => "fake" },
    ai: {
      createGateway: () => model => model,
      streamText(options) {
        calls.push(options);
        return { fullStream: [{ type: "reasoning-delta", text: "checking" }, { type: "text-delta", text: "done" }] };
      },
    },
  });
  const model = "openai/gpt-5.4";
  const messages = [{ role: "user", text: "one" }, { role: "assistant", text: "two" }, { role: "user", text: "three" }];
  const parts = [];
  const reply = await api.streamGatewayReply({ model, messages, fast: true, thinking: "medium" },
    new AbortController().signal, { onText: text => parts.push(text), onReasoning: text => parts.push(text) },
    gatewayFast(model, []));
  assert.equal(reply, "done");
  assert.deepEqual(parts, ["checking", "done"]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, model);
  assert.equal(calls[0].reasoning, "medium");
  assert.deepEqual(calls[0].providerOptions.gateway, { serviceTier: "priority" });
  assert.deepEqual(calls[0].messages, messages.map(({ role, text }) => ({ role, content: text })));
  assert.equal(calls[0].tools, undefined);
});

test("Gateway retry keeps the base model and Fast, then reads served speed after streaming", async () => {
  const { readFile } = await import("node:fs/promises");
  const { default: ts } = await import("typescript");
  const source = await readFile(new URL("./ai-chat-gateway.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const calls = [];
  const modules = {
    "./stores/settings": { useSettings: { getState: () => ({ aiChat: {} }) } },
    "./completion-log": {},
    "./fast-mode": { gatewayTier },
    "./chat-client": { aiChatGatewayKey: async () => "fake" },
    ai: {
      createGateway: () => model => model,
      streamText: options => {
        calls.push(options);
        if (options.reasoning) throw new Error("unsupported reasoning effort");
        return {
          fullStream: [{ type: "text-delta", text: "ok" }],
          providerMetadata: Promise.resolve({ gateway: { routing: calls.length === 2 ? { speed: "fast" } : {} } }),
        };
      },
    },
  };
  const api = {};
  new Function("require", "exports", outputText)(id => modules[id], api);
  const prepared = { model: "anthropic/claude-opus-5", fast: true, thinking: "high", messages: [{ role: "user", text: "test" }] };
  const tiers = [];
  const handlers = { onText() {}, onServiceTier: tier => tiers.push(tier) };
  const signal = new AbortController().signal;
  assert.equal(await api.streamGatewayReply(prepared, signal, handlers, "fast"), "ok");
  assert.equal(calls.length, 2);
  assert.equal(calls[1].reasoning, undefined);
  for (const options of calls) {
    assert.equal(options.model, prepared.model);
    assert.deepEqual(options.providerOptions.gateway, { speed: "fast" });
  }
  await api.streamGatewayReply({ ...prepared, thinking: "" }, signal, handlers, "fast");
  assert.deepEqual(tiers, ["fast", "default"]);
  await api.streamGatewayReply({ ...prepared, thinking: "", fast: false }, signal, handlers, "fast");
  assert.equal(calls.at(-1).providerOptions, undefined);
});

test("Agent tool calls reach review through the AI SDK without leaking grants or writing files", async () => {
  const ai = await import("ai");
  const { MockLanguageModelV4, convertArrayToReadableStream } = await import("ai/test");
  const { parseChatFileEdits } = await import("./chat-file-edits.ts");
  const requests = [];
  const text = 'print("Hello, World!")\n';
  const model = new MockLanguageModelV4({
    doStream: async options => {
      requests.push(options);
      return { stream: convertArrayToReadableStream([
        { type: "stream-start", warnings: [] },
        ...(options.tools?.length ? [{ type: "tool-call", toolCallId: "one", toolName: "propose_edit", input: JSON.stringify({ text }) }] : []),
        { type: "finish", finishReason: { unified: options.tools?.length ? "tool-calls" : "stop" },
          usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } } },
      ]) };
    },
  });
  const api = await isolatedModule("./ai-chat-gateway.ts", {
    "./fast-mode": { gatewayTier }, "./chat-client": { aiChatGatewayKey: async () => "fake" },
    ai: { ...ai, createGateway: () => () => model },
  });
  const file = { path: "files/test.py", original: "", grant: "native-only" };
  const prepared = { model: "test", messages: [{ role: "system", text: "Edit attached files." },
    { role: "user", text: "Make it say hello world to console" }], editableFiles: [file] };
  const calls = [];
  const handlers = { onText() {}, onEdit: input => calls.push(input) };
  const signal = new AbortController().signal;
  const reply = await api.streamGatewayReply(prepared, signal, handlers);
  assert.deepEqual(parseChatFileEdits(reply, [file], calls).edits, [{ ...file, text }]);
  assert.equal(requests[0].tools[0].name, "propose_edit");
  assert.deepEqual(requests[0].tools[0].inputSchema.required, ["text"]);
  assert.ok(!JSON.stringify(requests[0]).includes(file.grant));
  await api.streamGatewayReply({ ...prepared, editableFiles: [] }, signal, handlers);
  assert.ok(!requests[1].tools?.length);
  assert.equal(calls.length, 1);
});

test("worktree names use only bounded draft text and reject unsafe or incomplete output", async () => {
  const calls = [];
  let text = "Fix-Chat-Focus";
  let finishReason = "stop";
  let failure;
  const logs = await import("./completion-log.ts");
  const rows = logs.worktreeNameLog.useEntries.getState;
  const api = await isolatedModule("./ai-chat-gateway.ts", {
    "./completion-log": logs,
    "./chat-client": { aiChatGatewayKey: async () => "mock-gateway-key" },
    ai: {
      createGateway: () => model => model,
      generateText: async request => {
        calls.push(request);
        if (failure) throw failure;
        return { text, finishReason };
      },
    },
  });
  const controller = new AbortController();
  const suggest = draft => api.generateWorktreeNames("test/model", draft, controller.signal);
  assert.equal(await suggest("  "), null);
  assert.equal(await api.generateWorktreeNames("", "task", controller.signal), null);
  const missing = await isolatedModule("./ai-chat-gateway.ts", {
    "./completion-log": logs,
    "./chat-client": { aiChatGatewayKey: async () => "" },
  });
  await assert.rejects(missing.generateWorktreeNames("test/model", "task", controller.signal), /AI Chat settings/);
  assert.equal(calls.length, 0);
  assert.deepEqual(await suggest("x".repeat(4100)), { branch: "fix-chat-focus", folder: "worktree-fix-chat-focus" });
  assert.equal(calls[0].prompt, "x".repeat(4000));
  assert.equal(calls[0].model, "test/model");
  for (text of ["../outside", "-flag", "bad name", "fix-" + "a".repeat(60)]) {
    await assert.rejects(suggest("fix"), /Invalid worktree name/);
    assert.match(rows().at(-1).exchange.outcome, /^Rejected: /);
    assert.equal(JSON.parse(rows().at(-1).exchange.response).text, text);
  }
  text = "";
  finishReason = "length";
  await assert.rejects(suggest("fix"), /256-token output limit/);
  failure = Object.assign(new Error("Denied for Bearer abcdefgh12345678"), {
    statusCode: 403, cause: { responseBody: '{"error":"no access","api_key":"vck_abcdefgh12345678"}' },
  });
  await assert.rejects(suggest("use sk-abcdefgh12345678 and password=hunter2"), /Denied/);
  const { exchange } = rows().at(-1);
  assert.match(exchange.response, /HTTP 403[\s\S]*no access/);
  assert.match(calls.at(-1).prompt, /hunter2/, "redaction only affects the log");
  assert.doesNotMatch(JSON.stringify(rows()), /abcdefgh12345678|hunter2|mock-gateway-key/);
  controller.abort();
  await assert.rejects(suggest("fix"), { name: "AbortError" });
  assert.equal(rows().at(-1).exchange.outcome, "Cancelled");
  assert.equal(calls.length, 7);
});

async function isolatedModule(path, modules) {
  if (path === "./ai-chat-gateway.ts") modules["./stores/settings"] ??= { useSettings: { getState: () => ({ aiChat: {} }) } };
  const { readFile } = await import("node:fs/promises");
  const { default: ts } = await import("typescript");
  const source = await readFile(new URL(path, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source.replaceAll("import.meta.env.DEV", "false"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const api = {};
  new Function("require", "exports", "window", outputText)(id => modules[id] ?? {}, api, new EventTarget());
  return api;
}

test("preset and composer pickers share visible modes, including custom modes", async () => {
  const saved = [{ id: "my-review", label: "My review" }, { id: "cheap", hidden: true }];
  const modes = await isolatedModule("./agent-modes.ts", {});
  modes.setModeCatalogReader(() => saved);
  const catalog = await isolatedModule("./agent-work-modes.ts", { "./agent-modes": modes });
  const nodes = new Map();
  const jsx = (_, props) => nodes.set(props.id, props);
  let menu, selected;
  const { WorkModePicker } = await isolatedModule("../components/Agent/WorkModePicker.tsx", {
    react: { useMemo: fn => fn(), useRef: () => ({}), useState: () => [menu, next => { menu = next; }] },
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "../../lib/agent-work-modes": catalog,
    "../../lib/stores/settings": { useSettings: read => read({ agents: { workModes: saved } }) },
    "../../lib/cn": { cn: () => "" }, "./WorkModeIcon": { workModeColor: () => "" },
  });
  function open(optional) {
    nodes.clear();
    menu = null;
    const render = () => WorkModePicker({ id: "mode", optional, value: "ask", onEdit: () => {}, onDismiss: () => {}, onChange: id => { selected = id; } });
    render();
    nodes.get("mode").onClick({ currentTarget: { getBoundingClientRect: () => ({ left: 0, top: 0, right: 10 }) } });
    render();
    return [...nodes.values()].filter(item => item.labelClassName !== undefined).map(item => item.label);
  }
  const composer = open(false);
  assert.ok(nodes.has("mode-edit"));
  assert.deepEqual(open(true), composer);
  assert.ok(composer.includes("My review"));
  assert.ok(!nodes.has("mode-cheap"));
  assert.ok(!nodes.has("mode-plan"));
  nodes.get("mode-my-review").onClick();
  assert.equal(selected, "my-review");
  open(true);
  nodes.get("mode-keep-current").onClick();
  assert.equal(selected, undefined);
});

test("the preset editor resets dependent fields and saves only a complete selection", async () => {
  const nodes = new Map();
  const jsx = (_, props) => nodes.set(props.id, props);
  let edit;
  const value = { presets: [], defaultAgent: "pi", models: {}, hiddenModels: {} };
  const catalog = { probing: [], catalog: {}, advertised: [
    { agent: "pi", models: [{ id: "one", name: "One", efforts: ["high"] }] },
    { agent: "claude", models: [{ id: "two", name: "Two", efforts: ["low"] }] },
  ] };
  const colors = await isolatedModule("../components/ThinkingLevelIcon.tsx", {});
  const { AgentPresets } = await isolatedModule("../components/Settings/AgentPresets.tsx", {
    react: { useMemo: fn => fn(), useState: () => [edit, next => { edit = next; }] },
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "../../lib/agent-models": await import("./agent-models.ts"),
    "../ThinkingLevelIcon": colors,
    "../../lib/agent-modes": await import("./agent-modes.ts"),
    "../../lib/stores/agent-catalog": { useAgentCatalog: read => read(catalog) },
  });
  const field = id => {
    nodes.clear();
    AgentPresets({ value, providers: ["pi", "claude"], labelFor: name => name, onChange: patch => Object.assign(value, patch) });
    return nodes.get("agent-preset-" + id);
  };
  let focused = 0;
  const event = { currentTarget: { focus: () => { focused++; } } };
  field("add").onClick(event);
  field("name").onChange({ target: { value: " Review " } });
  assert.equal(field("mode").value, undefined);
  field("mode").onChange("ask");
  assert.equal(field("save").disabled, true);
  field("model").onChange("one");
  field("thinking").onChange("high");
  assert.equal(field("provider").label, "Harness");
  field("provider").onChange("claude");
  assert.equal(field("model").value, "");
  assert.equal(field("thinking").value, "");
  assert.deepEqual(field("model").models.map(row => row.id), ["two"]);
  field("model").onChange("two");
  assert.deepEqual(field("thinking").offered, ["low"]);
  field("thinking").onChange("low");
  assert.equal(field("save").disabled, false);
  field("form").onSubmit({ preventDefault() {} });
  assert.deepEqual(value.presets, [{ name: "Review", provider: "claude", model: "two", thinking: "low", mode: "ask" }]);
  assert.equal(field("0-brand").agent, "claude");
  assert.equal(field("0-thinking").children, "Low");
  assert.equal(field("0-thinking").className, colors.thinkingLevelColor("low"));
  field("0-edit").onClick(event);
  field("name").onChange({ target: { value: "Edited" } });
  field("cancel").onClick();
  assert.equal(focused, 2);
  assert.equal(value.presets[0].name, "Review");
  field("0-edit").onClick(event);
  assert.equal(field("mode").value, "ask");
  field("mode").onChange(undefined);
  field("form").onSubmit({ preventDefault() {} });
  assert.equal(value.presets[0].mode, undefined);
  field("0-remove").onClick();
  assert.deepEqual(value.presets, []);
});

test("discarding a Fast draft leaves the saved default intact and saving preserves false", async () => {
  const identity = value => value;
  const api = await isolatedModule("../components/Settings/AgentSettings.tsx", {
    react: { lazy: identity, memo: identity },
    "../../lib/agent-alerts": { normalizeAgentAlerts: identity },
    "../../lib/agent-models": { isThinkingLevel: value => value === "high" },
    "../../lib/agent-security": { normalizePermissionMode: identity, normalizeAlwaysAsk: identity },
  });
  const old = { defaultAgent: "codex", models: {}, customAgents: [], policyJson: "", timeoutSecs: 300 };
  assert.deepEqual(api.agentDraftFrom(old).modelFast, {});
  assert.equal(api.agentDraftFrom(old).modelIgnore, "");
  const rules = "openai/*\n*preview*";
  const agentDraft = api.agentDraftFrom({ ...old, modelIgnore: rules });
  assert.equal(api.agentSettingsFromDraft(agentDraft, ["codex"], []).settings.modelIgnore, rules);
  assert.deepEqual(api.agentDraftFrom(old).presets, []);
  const presets = [{ name: "Review", provider: "codex", model: "a", thinking: "high" }];
  const workModes = [{ id: "my-review", label: "My review" }];
  const presetDraft = api.agentDraftFrom({ ...old, presets, workModes });
  assert.deepEqual(api.agentSettingsFromDraft(presetDraft, ["codex"], []).settings.workModes, workModes);
  assert.deepEqual(api.agentSettingsFromDraft(presetDraft, ["codex"], []).settings.presets, presets);
  presetDraft.presets[0].name = "Draft";
  assert.equal(presets[0].name, "Review");
  const retired = api.agentDraftFrom({ ...old, runtime: "retired" });
  const migrated = api.agentSettingsFromDraft(retired, ["codex"], []).settings;
  assert.equal("runtime" in migrated, false);
  assert.equal(migrated.defaultAgent, "codex");
  assert.equal(migrated.suggestWorktreeNames, false);
  assert.equal(migrated.autoContinue, false);
  assert.equal(api.agentSettingsFromDraft(api.agentDraftFrom({ ...old, autoContinue: true }), ["codex"], []).settings.autoContinue, true);
  const naming = api.agentDraftFrom({ ...old, suggestWorktreeNames: true, worktreeNameModel: "test/model" });
  const settings = api.agentSettingsFromDraft(naming, ["codex"], []).settings;
  assert.equal(settings.suggestWorktreeNames, true);
  assert.equal(settings.worktreeNameModel, "test/model");
  assert.equal(settings.parallelChats, "share");
  assert.equal(api.agentSettingsFromDraft(api.agentDraftFrom({ ...old, parallelChats: "wait" }), ["codex"], []).settings.parallelChats, "wait");
  const saved = { ...old, modelFast: { codex: { a: true, b: true } } };
  const draft = api.agentDraftFrom(saved);
  draft.modelFast.codex.a = false;
  assert.equal(api.agentDraftFrom(saved).modelFast.codex.a, true);
  const result = api.agentSettingsFromDraft(draft, ["codex"], []);
  assert.deepEqual(result.settings.modelFast.codex, { a: false, b: true });
});

test("AI Chat releases late subscriptions and ignores a previous project's catalog", async () => {
  const pending = [];
  const listen = () => new Promise(resolve => pending.push(resolve));
  const catalog = Promise.withResolvers();
  const api = await isolatedModule("./stores/ai-chat.ts", {
    zustand: await import("zustand"),
    "../chat-client": { listenAiChatEvents: listen,
      aiChatLoad: async id => ({ id }) },
    "../ai-chat-gateway": { listGatewayModels: () => catalog.promise },
    "../use-online": { subscribeOnline: () => () => {}, isOnline: () => true },
    "../workspace-state": { writeState() {} },
    "./settings": { useSettings: { getState: () => ({}) } },
  });
  const store = api.useAiChat;
  let refreshes = 0;
  store.setState({ refresh: async () => { refreshes++; }, project: "first" });
  const dispose = api.startAiChatPump();
  dispose();
  let released = 0;
  for (const resolve of pending) resolve(() => released++);
  await Promise.resolve();
  assert.equal(released, 1);
  assert.equal(refreshes, 0, "the event pump must not open sidebar history");
  const reload = store.getState().reloadModels();
  store.getState().setProject("second");
  catalog.resolve([{ id: "openai/gpt-5.4" }]);
  await reload;
  assert.deepEqual(store.getState().models, []);
  store.setState({ conversation: { id: "a" }, attachments: [{ path: "a.txt" }] });
  await store.getState().openConversation("b");
  assert.deepEqual(store.getState().attachments, []);
});

test("Agent chat overrides survive store recreation without crossing projects or chats", async () => {
  const { readFile } = await import("node:fs/promises");
  const { default: ts } = await import("typescript");
  const source = await readFile(new URL("./stores/agents.ts", import.meta.url), "utf8");
  // Exercise the store's actual persistence functions without launching agent event pumps.
  const options = source.slice(source.indexOf("function chatOptionsKey("), source.indexOf("function combinedChanged("));
  const js = ts.transpileModule(options, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const storage = new Map();
  const restart = () => new Function("readState", "writeState", "projectKey", "useSettings",
    js + "\nreturn { saveChatOptions, savedChatOptions }")(
    key => JSON.parse(storage.get(key) ?? "null"),
    (key, value) => storage.set(key, JSON.stringify(value)),
    path => path,
    { getState: () => ({ agents: { models: {} } }) },
  );
  const { saveChatOptions } = restart();
  const chat = { agent: "codex", model: "a", name: "shared", thinking: null, changed: {} };
  saveChatOptions("first", { ...chat, fast: false });
  saveChatOptions("second", { ...chat, fast: true });
  saveChatOptions("first", { ...chat, name: "other", fast: true });
  const { savedChatOptions } = restart();
  assert.equal(savedChatOptions("first", "codex", "shared").fast, false);
  assert.equal(savedChatOptions("second", "codex", "shared").fast, true);
  assert.equal(savedChatOptions("first", "codex", "other").fast, true);
  assert.equal(savedChatOptions("first", "codex", "new").fast, null);
});
