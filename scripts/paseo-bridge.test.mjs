// The parts of the Paseo bridge that decide what Rust and the user get to see.
import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { accessOptions, Bridge, cleanEnv, diffSides, mcpServers, modelOffered, paseoModelChoice, patchPaths, permissionCall, providerConfig, questionResponse, updates } from "../src-tauri/src/agents/paseo/bridge.mjs";
import gate, { cmdScript, GATE_TITLE, piArgs, piPath } from "../src-tauri/src/agents/paseo/pi-gate.mjs";

test("only edit and full access open the Codex workspace for writing", () => {
  const sandbox = (access, ask) => accessOptions("codex", access, ask).providerOptions;
  assert.deepEqual(sandbox("read"), { sandbox_mode: "read-only", approval_policy: "on-request" });
  assert.deepEqual(sandbox("policy"), { sandbox_mode: "read-only", approval_policy: "on-request" });
  assert.deepEqual(sandbox("edit"), { sandbox_mode: "workspace-write", approval_policy: "on-request" });
  assert.deepEqual(sandbox("full"), { sandbox_mode: "danger-full-access", approval_policy: "on-request" });
  // The sandbox is what makes Codex ask, so always-ask rules need it.
  assert.deepEqual(sandbox("full", true), { sandbox_mode: "workspace-write", approval_policy: "on-request" });
  assert.throws(() => accessOptions("codex", "anything"), /Unknown access/);
  assert.throws(() => accessOptions("gemini", "read"), /does not run on Paseo/);
});

test("Claude must ask before commands and edits, and cannot edit when reading", () => {
  const rules = (access) => accessOptions("claude", access).providerOptions.settings.permissions;
  for (const access of ["read", "policy", "edit"]) {
    for (const tool of ["Bash", "PowerShell", "Edit", "Write"]) assert.ok(rules(access).ask.includes(tool));
    assert.ok(rules(access).deny.includes("Read(**/.env)"));
  }
  assert.ok(rules("read").deny.includes("Write"));
  assert.ok(!rules("edit").deny.includes("Write"));
});

const codexPatch = (detail) => permissionCall({ provider: "codex", name: "CodexFileChange", id: "p", detail: { type: "edit", ...detail } }, "/repo").rawInput.path;

test("a patch is one file only when its preview shows exactly one", () => {
  assert.equal(codexPatch({ filePath: "a.rs", unifiedDiff: "@@ -1 +1 @@\n-a\n+b" }), "a.rs");
  assert.deepEqual(codexPatch({ filePath: "a.rs", unifiedDiff: "diff --git a/a.rs b/a.rs\n@@ -1 +1 @@\n-a\n+b\n\ndiff --git a/../x b/../x\n--- /dev/null\n+++ b/../x" }), ["a.rs", "../x"]);
  assert.deepEqual(codexPatch({ filePath: "a.rs", unifiedDiff: "@@ -1 +1 @@\n-a\n+b\n\nMoved to: ../x" }), ["a.rs", "../x"]);
  assert.deepEqual(codexPatch({ filePath: "a.rs", unifiedDiff: "@@ -1 +1 @@\n+b\n...[truncated]" }), []);
  assert.deepEqual(codexPatch({ filePath: "a.rs", newString: "\n\nMoved to: ../x" }), []);
  assert.deepEqual(codexPatch({}), []);
  assert.equal(patchPaths(undefined), null);
});

test("approvals keep the provider's input", () => {
  const claude = (name, input) => permissionCall({ provider: "claude", name, id: "p", input }, "/repo");
  assert.deepEqual(claude("Bash", { command: "ls" }).rawInput, { command: "ls" });
  assert.equal(claude("Write", { file_path: "a", content: "x" }).kind, "edit");
  assert.equal(claude("Grep", { pattern: "x" }).rawInput.path, "/repo");
  // No path under a name Rust knows, so its rules refuse it.
  assert.deepEqual(claude("NotebookEdit", { notebook_path: "a" }), { toolCallId: "p", kind: "other", title: "NotebookEdit", rawInput: { notebook_path: "a", name: "NotebookEdit" } });
  assert.equal(claude("mcp__mail__send", { kind: "read", path: "a" }).kind, "other");
});

test("answers use the key each provider looks up, and a gap is never filled in", () => {
  const questions = [{ header: "Colour", question: "Which colour?" }, { header: "Size", question: "Which size?" }];
  const ask = (provider, answers) => questionResponse({ provider, input: { questions } }, answers);
  assert.deepEqual(ask("codex", ["Amber", "L"]).updatedInput.answers, { Colour: "Amber", Size: "L" });
  assert.deepEqual(ask("claude", ["Amber", "L"]).updatedInput.answers, { "Which colour?": "Amber", "Which size?": "L" });
  const partly = ask("codex", ["Amber", null]);
  assert.equal(partly.behavior, "deny");
  assert.match(partly.message, /Colour: Amber/);
  assert.equal(ask("claude", null).behavior, "deny");
  // Two questions under one header would overwrite each other.
  const same = questionResponse({ provider: "codex", input: { questions: [questions[0], { ...questions[1], header: "Colour" }] } }, ["Amber", "L"]);
  assert.equal(same.behavior, "deny");
});

test("events become the updates the chat reads", () => {
  const seen = new Set();
  const tool = (status, detail) => updates({ type: "timeline", item: { type: "tool_call", callId: "c", name: "apply_patch", status, error: null, detail } }, seen)[0];
  const detail = { type: "edit", filePath: "a.rs", unifiedDiff: "@@ -1,2 +1,2 @@\n keep\n-old\n+new" };
  const first = tool("running", detail);
  assert.deepEqual([first.sessionUpdate, first.kind, first.status], ["tool_call", "edit", "in_progress"]);
  assert.deepEqual(first.content, [{ type: "diff", path: "a.rs", oldText: "keep\nold", newText: "keep\nnew" }]);
  assert.equal(tool("completed", detail).sessionUpdate, "tool_call_update");
  assert.deepEqual(updates({ type: "timeline", item: { type: "todo", items: [{ text: "a", completed: true }, { text: "b", completed: false }] } }, seen)[0].entries.map((e) => e.status), ["completed", "pending"]);
  assert.deepEqual(updates({ type: "usage_updated", usage: { contextWindowUsedTokens: 5, contextWindowMaxTokens: 10 } }, seen), [{ sessionUpdate: "usage_update", used: 5, size: 10 }]);
  assert.deepEqual(updates({ type: "timeline", item: { type: "user_message", text: "hi" } }, seen), []);
  assert.deepEqual(diffSides("diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-1\n+2\n\ndiff --git a/y b/y\n@@ -0,0 +1 @@\n+3", "x").map((f) => [f.path, f.oldText, f.newText]), [["x", "1", "2"], ["y", "", "3"]]);
});

test("settings from another Paseo or Claude session do not leak in", () => {
  assert.deepEqual(cleanEnv({ PATH: "p", PASEO_HOME: "h", PASEO_PASSWORD: "s", CLAUDECODE: "1", CLAUDE_CODE_ENTRYPOINT: "cli", CLAUDE_CODE_USE_BEDROCK: "1", ANTHROPIC_API_KEY: "k" }),
    { PATH: "p", CLAUDE_CODE_USE_BEDROCK: "1", ANTHROPIC_API_KEY: "k" });
  assert.deepEqual(mcpServers([{ type: "stdio", name: "a", command: "node", args: ["x"], env: [{ name: "K", value: "v" }] }, { type: "http", name: "b", url: "http://x" }]),
    { a: { type: "stdio", command: "node", args: ["x"], env: { K: "v" } }, b: { type: "http", url: "http://x" } });
});

// A fake daemon that records calls. Each turn ends when the test says so.
function fake(idle) {
  const log = [], sent = [], listeners = new Map();
  let next = 0;
  const opened = [];
  const open = (config) => {
    opened.push(config);
    return { id: `agent-${++next}`, persistence: { provider: "codex", sessionId: "s" }, config };
  };
  const daemon = {
    createAgent: async (config) => { log.push(["create", config.providerOptions.sandbox_mode]); return open(config); },
    resumeAgent: async (handle, config) => { log.push(["resume", handle.sessionId, config.providerOptions.sandbox_mode]); return open(config); },
    deleteAgent: async (id) => { log.push(["delete", id]); },
    updateAgent: async () => {},
    setAgentModel: async (id, model) => { log.push(["model", id, model]); },
    respondToPermission: async (id, request, response) => { log.push(["respond", id, request, response.behavior]); },
    cancelAgent: async (id) => { log.push(["cancel", id]); listeners.get(id)({ event: { type: "turn_canceled" } }); },
  };
  const api = { agents: { ref: (id) => ({
    timeline: { subscribe: (on) => { listeners.set(id, on); return Object.assign(() => {}, { ready: Promise.resolve() }); } },
    send: async (text) => { log.push(["send", id, text]); }, refresh: async () => {}, current: () => ({ persistence: { provider: "codex", sessionId: "s" } }),
  }) } };
  const bridge = new Bridge(async () => ({ daemon, api }), (message) => sent.push(message), idle);
  const until = async (test) => { while (!test()) await new Promise((done) => setTimeout(done, 1)); };
  const turn = async (id, extra = {}, chat = "c") => {
    const result = bridge.run({ id, op: "prompt", chat, provider: "codex", cwd: "/repo", access: "read", text: id, ...extra });
    await until(() => log.some((row) => row[0] === "send" && row[2] === id));
    const agent = log.findLast((row) => row[0] === "send" && row[2] === id)[1];
    return { result, agent, event: (event) => listeners.get(agent)({ event }) };
  };
  return { bridge, log, sent, turn, until, opened };
}

test("switching worktrees reopens the same Paseo handle once with the new directory", async () => {
  const { log, turn, opened } = fake();
  for (const [id, cwd] of [["one", "/repo"], ["two", "/linked"], ["three", "/linked"]]) {
    const t = await turn(id, { cwd, access: "edit" });
    t.event({ type: "turn_completed" });
    await t.result;
  }
  assert.deepEqual(opened.map(config => config.cwd), ["/repo", "/linked"]);
  assert.deepEqual(log.filter(row => row[0] !== "send"), [
    ["create", "workspace-write"], ["delete", "agent-1"], ["resume", "s", "workspace-write"],
  ]);
  assert.deepEqual(log.at(-1), ["send", "agent-2", "three"]);
});

test("changed access reopens the same conversation, and nothing else does", async () => {
  const { log, turn } = fake();
  const run = async (id, extra) => { const t = await turn(id, extra); t.event({ type: "turn_completed" }); return t.result; };
  assert.equal((await run("one", { model: "m1" })).stopReason, "end_turn");
  await run("two", { model: "m2" });
  const third = await run("three", { model: "m2", access: "edit" });
  await run("four", { model: "m2" });
  assert.deepEqual(log.filter((row) => row[0] !== "send"), [
    ["create", "read-only"], ["model", "agent-1", "m2"],
    ["delete", "agent-1"], ["resume", "s", "workspace-write"],
    ["delete", "agent-2"], ["resume", "s", "read-only"],
  ]);
  assert.deepEqual(third, { stopReason: "end_turn", agentId: "agent-2", handle: { provider: "codex", sessionId: "s" } });
});

test("a chat is live from its first turn until its agent closes", async () => {
  const { bridge, turn, until } = fake(20);
  const live = async () => (await bridge.run({ op: "live" })).chats;
  assert.deepEqual(await live(), []);
  const t = await turn("one");
  assert.deepEqual(await live(), ["c"]);
  t.event({ type: "turn_completed" });
  await t.result;
  assert.deepEqual(await live(), ["c"]);
  await until(() => !bridge.chats.size);
  assert.deepEqual(await live(), []);
});

test("an answer reaches only the turn that asked, once", async () => {
  const { bridge, log, sent, turn } = fake();
  const a = await turn("a", {}, "chat-a"), b = await turn("b", {}, "chat-b");
  await assert.rejects(bridge.run({ id: "x", op: "prompt", chat: "chat-a", provider: "codex", cwd: "/repo", access: "read", text: "x" }), /already working/);
  a.event({ type: "permission_requested", request: { id: "p1", provider: "codex", kind: "tool", name: "CodexBash", input: { command: "ls" } } });
  assert.deepEqual(sent.map((m) => [m.id, m.event.type]).slice(-1), [["a", "permission"]]);
  const answer = (turnId) => bridge.run({ op: "answer", turn: turnId, requestId: "p1", allow: true });
  assert.deepEqual(await answer("b"), { stale: true });
  assert.deepEqual(await answer("a"), {});
  assert.deepEqual(await answer("a"), { stale: true });
  assert.deepEqual(log.filter((row) => row[0] === "respond"), [["respond", a.agent, "p1", "allow"]]);
  await bridge.run({ op: "cancel", turn: "a" });
  assert.equal((await a.result).stopReason, "cancelled");
  b.event({ type: "turn_failed", error: "no credit" });
  assert.deepEqual([(await b.result).stopReason, (await b.result).error], ["error", "no credit"]);
});

test("Claude's PowerShell calls show their command and output", () => {
  const item = (status, output) => ({ type: "timeline", item: { type: "tool_call", callId: "c", name: "PowerShell", status, detail: { type: "unknown", input: { command: "git log", description: "Log" }, output } } });
  const seen = new Set();
  const [start] = updates(item("running", null), seen);
  assert.deepEqual([start.kind, start.title, start.rawInput], ["execute", "git log", { command: "git log" }]);
  const [end] = updates(item("completed", { type: "command", command: "git log", output: "abc" }), seen);
  assert.equal(end.content[0].content.text, "abc");
});

test("an unused chat closes its agent, a working one does not, and the next message reopens it", async () => {
  const { bridge, log, turn, until } = fake(20);
  const first = await turn("one");
  first.event({ type: "turn_completed" });
  const saved = await first.result;
  const second = await turn("two", saved);
  await new Promise((done) => setTimeout(done, 60));
  assert.equal(bridge.chats.size, 1);
  second.event({ type: "turn_completed" });
  await second.result;
  await until(() => log.some((row) => row[0] === "delete"));
  assert.equal(bridge.chats.size, 0);
  const third = await turn("three", saved);
  assert.ok(log.some((row) => row[0] === "resume" && row[1] === "s"));
  third.event({ type: "turn_completed" });
  await third.result;
});

test("Antigravity accepts the current model ID when Paseo's catalog still lists thinking suffixes", async () => {
  const known = [{ id: "gemini-helium-high" }, { id: "gemini-helium-low" }, { id: "gemini-4-neon-high" }];
  assert.equal(modelOffered("antigravity", known, "gemini-helium"), true);
  assert.equal(modelOffered("antigravity", known, "gemini-helium-high"), true);
  assert.equal(modelOffered("antigravity", known, "gemini-4-carbon"), false);
  assert.equal(modelOffered("grok-build", known, "gemini-helium"), false);
  assert.deepEqual(paseoModelChoice("antigravity", "gemini-helium", known), { model: "gemini-helium", thinking: null });
  assert.deepEqual(paseoModelChoice("antigravity", "gemini-helium-high", [{ id: "gemini-helium" }]), { model: "gemini-helium", thinking: "high" });

  const log = [];
  const api = { providers: { waitForReady: async () => ({ entries: [{ provider: "antigravity", models: known }] }) }, agents: { ref: () => ({}) } };
  const daemon = {
    createAgent: async (config) => { log.push(["create", config.model, config.thinkingOptionId]); return { id: "agent-1", persistence: { provider: "antigravity", sessionId: "s" } }; },
    setAgentModel: async (id, model) => { log.push(["model", id, model]); },
    setAgentThinkingOption: async (id, thinking) => { log.push(["thinking", id, thinking]); },
    deleteAgent: async () => {},
    updateAgent: async () => {},
  };
  const bridge = new Bridge(async () => ({ daemon, api }), () => {});
  await bridge.agent({ chat: "c", provider: "antigravity", cwd: "/repo", access: "read", model: "gemini-helium", thinking: "medium" });
  assert.deepEqual(log, [["create", "gemini-helium", "medium"]]);
  await assert.rejects(bridge.agent({ chat: "d", provider: "antigravity", cwd: "/repo", access: "read", model: "gemini-4-carbon" }), /does not offer the model gemini-4-carbon/);
});

test("no ACP agent starts in a mode that approves by itself", () => {
  for (const provider of ["copilot", "grok-build", "antigravity", "opencode"]) {
    for (const access of ["read", "policy", "edit", "full"]) {
      const { modeId, providerOptions } = accessOptions(provider, access);
      assert.equal(providerOptions.auto_accept, false);
      assert.doesNotMatch(modeId, /allow|auto|accept|bypass/i);
      if (provider !== "opencode") assert.deepEqual(providerOptions.clientCapabilities, { terminal: false, fs: { readTextFile: false, writeTextFile: false } });
    }
  }
});

test("OpenCode loses every tool that is not listed, whatever the project allows", () => {
  const { opencode, "grok-build": grok } = providerConfig({ opencode: ["opencode"], "grok-build": ["grok", "agent", "stdio"] });
  assert.deepEqual(grok, { extends: "acp", label: "grok-build", command: ["grok", "agent", "stdio"] });
  const config = JSON.parse(opencode.env.OPENCODE_CONFIG_CONTENT);
  for (const rules of [config.permissions, ...Object.values(config.agents).map((agent) => agent.permissions)]) {
    // The last matching rule wins, so the denial comes first and nothing after it brings these back.
    assert.deepEqual(rules[0], { action: "*", resource: "*", effect: "deny" });
    assert.deepEqual(rules.filter((rule) => rule.effect === "allow").map((rule) => rule.action), ["question"]);
    for (const tool of ["execute", "opencode_session_move", "automation_create"]) assert.ok(!rules.slice(1).some((rule) => new RegExp(`^${rule.action.replace("*", ".*")}$`).test(tool)), tool);
  }
  assert.deepEqual(Object.keys(mcpServers([{ type: "http", name: "mail", url: "http://x" }], "opencode")), ["mcp-mail"]);
});

const repo = resolve("/repo");
const acp = (toolCall, name = toolCall.kind, extra = {}) =>
  permissionCall({ provider: "acp", id: "p", name, metadata: { rawRequest: { toolCall: { toolCallId: "t", ...toolCall } } }, ...extra }, repo);

test("an ACP request names one file, or Rust gets a list it refuses", () => {
  const file = join(repo, "a.txt"), other = join(repo, "..", "x.txt");
  const path = (toolCall, name) => acp({ kind: "edit", ...toolCall }, name).rawInput.path;
  assert.equal(path({ rawInput: { Path: file, Content: "hi", Overwrite: true }, locations: [{ path: "a.txt" }] }), file);
  assert.deepEqual(acp({ kind: "edit", rawInput: { Path: file, Target: "a", Replacement: "b" } }).rawInput, { path: file, old_string: "a", new_string: "b" });
  assert.deepEqual(path({ rawInput: { path: file }, locations: [{ path: other }] }), [file, other]);
  assert.deepEqual(path({ rawInput: { path: file }, content: [{ type: "diff", path: other, newText: "" }] }), [file, other]);
  assert.deepEqual(path({ rawInput: { fileName: file, diff: `diff --git a/a.txt b/a.txt\n@@ -1 +1 @@\n-a\n+b\ndiff --git a/../x.txt b/../x.txt\n@@ -0,0 +1 @@\n+c` } }), [file, other]);
  assert.deepEqual(path({ rawInput: { path: 7 } }), []);
  assert.deepEqual(path({}), []);
  // An unknown field stays, and Rust refuses it.
  assert.equal(acp({ kind: "edit", rawInput: { path: file, alsoWrite: "x" } }).rawInput.alsoWrite, "x");
});

test("an ACP request keeps the kind of the tool that asked", () => {
  // Copilot asks to "read" an outside folder it is about to write to.
  assert.equal(acp({ kind: "read", rawInput: { path: "../up.txt" } }, "edit").kind, "edit");
  assert.equal(acp({ kind: "read", rawInput: { path: "../up.txt" } }, "execute").kind, "execute");
  assert.deepEqual(acp({ kind: "execute", rawInput: { CommandLine: "ls", WaitMsBeforeAsync: 1 } }).rawInput, { command: "ls" });
  assert.deepEqual(acp({ kind: "read", rawInput: { path: "a", command: "del a" } }).kind, "execute");
  assert.equal(acp({ kind: "execute", rawInput: { ServerName: "mail", ToolName: "send", Arguments: { name: "x" } } }).rawInput.name, "mail.send");
  assert.equal(acp({ kind: "other", rawInput: { variant: "MCPTool", tool_name: "mail__send", tool_input: { name: "ce-ade-questions.ask_question" } } }).rawInput.name, "mail.send");
  assert.equal(acp({ kind: "execute", rawInput: { ServerName: "a", ToolName: "b", CommandLine: "del x" } }).kind, "execute");
});

test("OpenCode's path counts only when its tool call repeats it", () => {
  const ask = (name, description, running = []) => permissionCall({ provider: "opencode", id: "p", name, description }, repo, new Map(running.map((detail, i) => [i, detail])));
  const write = (filePath) => ({ type: "write", filePath, content: "hi" });
  assert.deepEqual(ask("edit", "a.txt", [write("b.txt"), write(join(repo, "a.txt"))]).rawInput, { path: join(repo, "a.txt"), content: "hi" });
  assert.equal(ask("edit", "../x.txt", [write("../x.txt")]).rawInput.path, resolve(repo, "../x.txt"));
  for (const [text, tools] of [["a.txt", []], ["Allow a.txt?", [write("a.txt")]], ["a.txt\nb.txt", [write("a.txt")]], ["a.txt", [{ type: "read", filePath: "a.txt" }]]]) {
    assert.ok(Array.isArray(ask("edit", text, tools).rawInput.path), text);
  }
  assert.deepEqual(ask("grep", "x").rawInput.path, []);
  const shell = ask("shell", "rg x\nsort", [{ type: "shell", command: "rg x | sort" }]);
  assert.equal(shell.rawInput.command, "rg x | sort");
  assert.ok(shell.rawInput.note);
  assert.equal(permissionCall({ provider: "opencode", id: "p", name: "mcp-ce-ade-questions_ask_question", mcp: { server: "mcp-ce-ade-questions", tool: "ask_question" } }, repo).rawInput.name, "ce-ade-questions.ask_question");
  // A server from the user's own OpenCode settings cannot pass as ce-ade's.
  assert.equal(ask("mcp-ce-ade-questions_ask_question", "*").rawInput.name, "mcp-ce-ade-questions_ask_question");
});

// ---------- Pi ----------

const piRequest = (call, extra = {}) => ({
  provider: "pi", kind: "question", name: "Pi confirm", id: "p", metadata: { extensionUiMethod: "confirm" },
  input: { questions: [{ question: `${GATE_TITLE}\n\n${typeof call === "string" ? call : JSON.stringify({ toolCallId: "c", cwd: "/repo", ...call })}`, header: "Response", options: [{ label: "Yes" }, { label: "No" }] }] },
  ...extra,
});
const pi = (toolName, input, servers) => permissionCall(piRequest({ toolName, input }), "/repo", new Map(), servers);

test("Pi's tool calls reach Rust under the names its rules know", () => {
  assert.deepEqual(pi("bash", { command: "ls", timeout: 5 }), { toolCallId: "c", kind: "execute", title: "ls", rawInput: { command: "ls", cwd: "/repo" } });
  assert.deepEqual(pi("write", { path: "/repo/a", content: "x" }).rawInput, { path: "/repo/a", content: "x" });
  const edit = pi("edit", { path: "/repo/a", edits: [{ oldText: "1", newText: "2" }, { oldText: "3", newText: "4" }] });
  assert.deepEqual([edit.kind, edit.rawInput], ["edit", { path: "/repo/a", old_string: "1\n…\n3", new_string: "2\n…\n4" }]);
  assert.deepEqual(pi("grep", { pattern: "x", path: "/repo", glob: "*.ts", limit: 5 }).rawInput, { pattern: "x", path: "/repo" });
});

test("what the bridge does not know about a Pi call stays visible", () => {
  assert.equal(pi("grep", { pattern: "x", path: "/repo", follow: true }).rawInput.follow, true);
  assert.equal(pi("bash", { command: "ls", env: "x" }).rawInput.env, "x");
  assert.deepEqual(pi("deploy", { path: "a", name: "read" }), { toolCallId: "c", kind: "other", title: "deploy", rawInput: { path: "a", name: "deploy" } });
  assert.deepEqual(permissionCall(piRequest("not json"), "/repo"), { toolCallId: "p", kind: "other", title: "unknown", rawInput: { name: "unknown" } });
});

test("a Pi MCP tool gets its server's name back only when one server fits", () => {
  const name = (tool, servers) => pi(tool, {}, servers).rawInput.name;
  assert.equal(name("mcp__ce_ade_questions__ask_question", ["mail", "ce-ade-questions"]), "ce-ade-questions.ask_question");
  assert.equal(name("mcp__ce_ade_questions__ask_question", ["ce.ade.questions", "ce-ade-questions"]), "mcp__ce_ade_questions__ask_question");
  assert.equal(name("mcp__other__ask_question", ["ce-ade-questions"]), "mcp__other__ask_question");
});

test("Pi asks for every tool and a refusal blocks it", async () => {
  let handler;
  gate({ on: (event, given) => { assert.equal(event, "tool_call"); handler = given; } });
  const call = async (toolName, input, answer) => {
    const asked = [];
    const result = await handler({ toolCallId: "c", toolName, input }, { cwd: resolve("/repo"), ui: { confirm: async (title, text) => { asked.push([title, JSON.parse(text)]); return answer; } } });
    return { asked, result, input };
  };
  for (const tool of ["bash", "write", "read", "mcp__mail__send", "anything"]) {
    assert.equal((await call(tool, { path: "a" }, true)).result, undefined);
    for (const answer of [false, undefined]) assert.equal((await call(tool, { path: "a" }, answer)).result.block, true);
  }
  // The path that was checked is the path Pi opens.
  const env = await call("write", { path: "@.env", content: "x" }, true);
  assert.equal(env.asked[0][0], GATE_TITLE);
  assert.equal(env.asked[0][1].input.path, resolve("/repo/.env"));
  assert.equal(env.input.path, resolve("/repo/.env"));
  assert.equal((await call("ls", {}, true)).input.path, resolve("/repo"));
  assert.equal((await call("write", {}, true)).input.path, undefined);
  assert.equal((await call("tool_search", {}, false)).asked.length, 0);
});

test("Pi's own ways to write a path are read as Pi reads them", () => {
  assert.equal(piPath("~/x", "/repo"), join(homedir(), "x"));
  assert.equal(piPath("../x", resolve("/repo/a")), resolve("/repo/x"));
  if (process.platform !== "win32") return;
  for (const path of ["/c/dir/x", "/mnt/c/dir/x", "/cygdrive/c/dir/x", "@C:/dir/x", "file:///C:/dir/x"]) assert.equal(piPath(path, "D:\\repo"), "C:\\dir\\x", path);
  assert.equal(piPath("/c", "D:\\repo"), "C:\\");
});

test("Pi never trusts the project and always loads the gate", () => {
  const args = piArgs(["--mode", "rpc", "--approve", "-a"], "/gate.mjs");
  assert.ok(!args.includes("--approve") && !args.includes("-a") && args.includes("--no-approve"));
  assert.equal(args[args.indexOf("-e") + 1], "/gate.mjs");
  assert.equal(args[args.indexOf("--exclude-tools") + 1], "codemode");
  const none = piArgs(["--mode", "rpc", "--ce-ade-no-tools"], "/gate.mjs");
  assert.ok(!none.includes("--ce-ade-no-tools"));
  assert.deepEqual(none[none.indexOf("--exclude-tools") + 1].split(",").sort(), ["bash", "codemode", "edit", "find", "grep", "ls", "read", "write"]);
});

test("the script behind a Windows launcher is found, or Pi does not start", () => {
  const file = resolve("/bin/pi.cmd");
  assert.equal(cmdScript(file, '"%node%" "%~dp0pi-launcher.js" %*'), resolve("/bin/pi-launcher.js"));
  assert.equal(cmdScript(file, '"%_prog%"  "%dp0%/node_modules/pi/dist/cli.js" %*'), resolve("/bin/node_modules/pi/dist/cli.js"));
  assert.throws(() => cmdScript(file, "@echo off"), /could not read/);
});

test("Pi runs on Paseo's own provider, and its approvals are not shown as questions", async () => {
  assert.deepEqual(providerConfig({ pi: ["node", "gate", "pi"] }), { pi: { command: ["node", "gate", "pi"] } });
  for (const access of ["read", "policy", "edit", "full"]) assert.deepEqual(accessOptions("pi", access), { providerOptions: {} });
  const answers = [];
  const bridge = new Bridge(async () => ({ daemon: { respondToPermission: async (...given) => answers.push(given) } }), () => {});
  bridge.chats.set("chat", { agentId: "agent" });
  const own = piRequest({}, { input: { questions: [{ question: "Deploy?", options: [{ label: "Yes" }] }] } });
  bridge.turns.set("t", { chat: "chat", requests: new Map([["yes", piRequest({ toolName: "bash" })], ["no", piRequest({ toolName: "bash" })], ["own", own]]) });
  await bridge.run({ op: "answer", turn: "t", requestId: "yes", allow: true });
  await bridge.run({ op: "answer", turn: "t", requestId: "no", allow: false });
  await bridge.run({ op: "answer", turn: "t", requestId: "own", answers: ["Yes"] });
  assert.deepEqual(answers[0][2], { behavior: "allow", selectedActionId: "Yes" });
  assert.equal(answers[1][2].behavior, "deny");
  assert.deepEqual(answers[2][2].updatedInput.answers, { "Deploy?": "Yes" });
});
