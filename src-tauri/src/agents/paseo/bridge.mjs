// Runs one private Paseo daemon for ce-ade and turns its events into the ACP messages
// the chat screen already reads. Rust starts this file and owns every decision:
// approvals and questions go to Rust and wait for its answer.
//
//   node bridge.mjs --sdk <folder with @getpaseo/cli installed> --home <daemon folder> [--providers <json>]
//
// One JSON object per line. In: {id, op, ...}. Out: {id, event} while an operation runs,
// then {id, result} or {id, error}. Closing stdin stops the daemon.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

const START_MS = 60_000;
const CANCEL_MS = 5_000;
// An open chat keeps its agent and tool servers running. Close them once the chat sits unused.
const IDLE_MS = 15 * 60_000;
const OUTPUT_LIMIT = 64 * 1024;

const clip = (text) => text.length > OUTPUT_LIMIT ? text.slice(0, OUTPUT_LIMIT) + "\n…" : text;
// A tool result that holds only text is shown as that text.
const plain = (value) => Array.isArray(value.content) && value.content.length && value.content.every((block) => block?.type === "text") ? value.content.map((block) => block.text).join("\n") : null;
const text = (value) => value == null ? "" : typeof value === "string" ? value : plain(value) ?? JSON.stringify(value, null, 2);
const defined = (object) => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined && value !== null));

// ---------- What each access mode means to a provider ----------

// Claude skips approval for anything its own settings allow. An `ask` rule outranks those.
const CLAUDE_ASK = ["Bash", "PowerShell", "Edit", "Write", "NotebookEdit", "WebFetch"];
const CLAUDE_WRITES = ["Edit", "Write", "NotebookEdit"];
const SECRETS = [".env", ".env.*", "*.env", "*.pem", "*.key", "*.p12", "*.pfx", ".npmrc", ".netrc", ".git-credentials",
  "credentials", "credentials.json", "auth.json", "id_rsa", "id_ed25519", "id_ecdsa",
  ".ssh/**", ".aws/**", ".azure/**", ".gnupg/**", ".docker/**", ".kube/**"].map((name) => `Read(**/${name})`);

// The mode in which each ACP agent asks before it edits a file or runs something.
const ACP_MODES = {
  copilot: "https://agentclientprotocol.com/protocol/session-modes#agent",
  "grok-build": "default",
  antigravity: "default",
};
// Current Antigravity CLIs list `gemini-helium` in config options and keep
// `gemini-helium-high` in the legacy availableModels list that Paseo catalogs.
const ANTIGRAVITY_EFFORT = /^(.*)-(xhigh|high|medium|low|minimal)$/;

export function antigravityLegacyModel(id) {
  const match = ANTIGRAVITY_EFFORT.exec(id ?? "");
  return match ? { id: match[1], thinking: match[2] } : null;
}

/** True when Paseo's catalog can run `model`, including Antigravity's two ID styles. */
export function modelOffered(provider, known, model) {
  if (!known.length || !model) return true;
  if (known.some((row) => row.id === model)) return true;
  if (provider !== "antigravity") return false;
  const legacy = antigravityLegacyModel(model);
  if (legacy && known.some((row) => row.id === legacy.id)) return true;
  return known.some((row) => antigravityLegacyModel(row.id)?.id === model);
}

/** Prefer the catalog ID Paseo already knows. Map a retired suffix onto the current base ID. */
export function paseoModelChoice(provider, model, known) {
  if (provider !== "antigravity" || !model || !known.length) return { model, thinking: null };
  if (known.some((row) => row.id === model)) return { model, thinking: null };
  const legacy = antigravityLegacyModel(model);
  if (legacy && known.some((row) => row.id === legacy.id)) return { model: legacy.id, thinking: legacy.thinking };
  return { model, thinking: null };
}
// The daemon would run a client terminal's commands without asking anyone.
const ACP_OPTIONS = { auto_accept: false, clientCapabilities: { terminal: false, fs: { readTextFile: false, writeTextFile: false } } };

// OpenCode has tools that never ask. They move the session to another folder, create worktrees and
// schedule prompts. After a move, a path outside the project looks like one inside it. So a tool that
// is not listed here does not exist, and every other one asks. These rules are the same in every
// access mode, because a resumed session keeps the rules it started with.
const MCP_PREFIX = "mcp-";
const OPENCODE_RULES = [
  ["*", "deny"],
  ...["read", "edit", "glob", "grep", "list", "shell", "subagent", "skill", "external_directory", "webfetch", "websearch", `${MCP_PREFIX}*`].map((action) => [action, "ask"]),
  ["question", "allow"],
].map(([action, effect]) => ({ action, resource: "*", effect }));
// The last matching rule wins, and a list goes after the rules of the user and the project.
const OPENCODE_CONFIG = {
  permissions: OPENCODE_RULES,
  agents: Object.fromEntries(["build", "general", "explore"].map((name) => [name, { permissions: OPENCODE_RULES }])),
};

/** `commands` maps a provider to its launch command. Codex, Claude and Copilot are found on PATH. */
export function providerConfig(commands = {}) {
  return Object.fromEntries(Object.entries(commands).map(([id, command]) => [id, id === "opencode"
    // With an environment of its own, OpenCode never joins a server the user already runs.
    ? { command, env: { OPENCODE_CONFIG_CONTENT: JSON.stringify(OPENCODE_CONFIG) } }
    // Paseo has a Pi provider of its own. The command starts Pi through pi-gate.mjs.
    : id === "pi" ? { command }
    : { extends: "acp", label: id, command }]));
}

/** `access` is `read`, `policy`, `edit` or `full`. No mode ever leaves the provider's approvals off. */
export function accessOptions(provider, access, askFirst) {
  if (!["read", "policy", "edit", "full"].includes(access)) throw Error(`Unknown access: ${access}`);
  if (provider === "codex") {
    // Codex asks only when a command needs more than its sandbox. With always-ask rules, Full Access
    // keeps the sandbox, so those requests still reach ce-ade. Codex 0.178 dropped `untrusted`.
    const sandbox = { edit: "workspace-write", full: askFirst ? "workspace-write" : "danger-full-access" }[access] ?? "read-only";
    return { modeId: "auto", providerOptions: { sandbox_mode: sandbox, approval_policy: "on-request" } };
  }
  if (provider === "opencode") return { modeId: "build", providerOptions: { auto_accept: false } };
  // Pi has no modes. pi-gate.mjs asks about every tool in all of them.
  if (provider === "pi") return { providerOptions: {} };
  if (ACP_MODES[provider]) return { modeId: ACP_MODES[provider], providerOptions: ACP_OPTIONS };
  if (provider !== "claude") throw Error(`${provider} does not run on Paseo yet.`);
  if (access === "full" && !askFirst) return { modeId: "default", providerOptions: {} };
  const permissions = {
    ask: CLAUDE_ASK,
    deny: access === "full" ? [] : [...SECRETS, ...(access === "read" ? CLAUDE_WRITES : [])],
  };
  return { modeId: "default", providerOptions: { settings: { permissions } } };
}

export function mcpServers(list = [], provider) {
  const prefix = provider === "opencode" ? MCP_PREFIX : "";
  const pairs = (rows) => rows?.length ? Object.fromEntries(rows.map((row) => [row.name, row.value])) : undefined;
  return Object.fromEntries(list.map((server) => [prefix + server.name, defined(server.type === "stdio"
    ? { type: "stdio", command: server.command, args: server.args, env: pairs(server.env) }
    : { type: server.type, url: server.url, headers: pairs(server.headers) })]));
}

// ---------- Paseo events to ACP updates ----------

/** The two sides of each file in a unified diff. */
export function diffSides(diff, fallback) {
  const files = [];
  let file = null, hunk = false;
  const open = (path) => files.push(file = { path, oldLines: [], newLines: [] });
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith("diff --git ")) {
      open(line.match(/ b\/(.+)$/)?.[1] ?? fallback);
      hunk = false;
    } else if (line.startsWith("@@")) {
      if (!file) open(fallback);
      // Unchanged lines between two hunks are not in the diff.
      if (file.oldLines.length || file.newLines.length) { file.oldLines.push("…"); file.newLines.push("…"); }
      hunk = true;
    } else if (hunk && line[0] === "-") file.oldLines.push(line.slice(1));
    else if (hunk && line[0] === "+") file.newLines.push(line.slice(1));
    else if (hunk && line[0] === " ") { file.oldLines.push(line.slice(1)); file.newLines.push(line.slice(1)); }
  }
  return files.filter((f) => f.path).map((f) => ({ path: f.path, oldText: f.oldLines.join("\n"), newText: f.newLines.join("\n") }));
}

const diffBlock = (path, oldText, newText) => ({ type: "diff", path, oldText: oldText ?? "", newText: newText ?? "" });
const textBlock = (value) => ({ type: "content", content: { type: "text", text: clip(value) } });

function describe(name, given = {}) {
  // Antigravity writes Windows paths as `/C:/folder`.
  const detail = given.filePath ? { ...given, filePath: given.filePath.replace(/^\/(?=[a-z]:)/i, "") } : given;
  switch (detail.type) {
    case "shell": return { kind: "execute", title: detail.command, rawInput: defined({ command: detail.command, cwd: detail.cwd }), output: detail.output };
    case "read": return { kind: "read", title: `Read ${detail.filePath}`.trim(), rawInput: defined({ path: detail.filePath, offset: detail.offset, limit: detail.limit }), path: detail.filePath, output: detail.content };
    case "edit": return {
      kind: "edit", title: `Edit ${detail.filePath}`.trim(), rawInput: { path: detail.filePath }, path: detail.filePath,
      diffs: detail.unifiedDiff ? diffSides(detail.unifiedDiff, detail.filePath).map((d) => diffBlock(d.path, d.oldText, d.newText))
        : detail.newString !== undefined ? [diffBlock(detail.filePath, detail.oldString, detail.newString)] : [],
    };
    case "write": return { kind: "edit", title: `Write ${detail.filePath}`.trim(), rawInput: { path: detail.filePath }, path: detail.filePath, diffs: detail.content !== undefined ? [diffBlock(detail.filePath, "", detail.content)] : [] };
    case "search": return {
      kind: detail.toolName === "web_search" ? "fetch" : "search", title: `Search ${detail.query}`, rawInput: { query: detail.query },
      output: detail.content ?? detail.filePaths?.join("\n") ?? detail.webResults?.map((r) => `${r.title} ${r.url}`).join("\n"),
    };
    case "fetch": return { kind: "fetch", title: `Fetch ${detail.url}`, rawInput: { url: detail.url }, output: detail.result };
    case "sub_agent": return { kind: "think", title: detail.description || detail.subAgentType || "Subagent", rawInput: defined({ subagent: detail.subAgentType }), output: detail.log };
    case "plain_text": return { kind: "other", title: detail.label || name, output: detail.text };
    case "plan": return { kind: "think", title: "Plan", output: detail.text };
    default: {
      const input = detail.input && typeof detail.input === "object" ? detail.input : undefined;
      // Paseo does not know Claude's PowerShell tool.
      if (CLAUDE_TOOLS[name] === "execute" && input?.command) {
        return { kind: "execute", title: input.command, rawInput: { command: input.command }, output: text(detail.output?.output ?? detail.output) };
      }
      return { kind: "other", title: name, rawInput: input, output: text(detail.output) };
    }
  }
}

const STATUS = { running: "in_progress", completed: "completed", failed: "failed", canceled: "failed" };

/** ACP updates for one Paseo event. `seen` holds the tool calls this turn has already announced. */
export function updates(event, seen) {
  if (event.type === "usage_updated") {
    const { contextWindowUsedTokens: used, contextWindowMaxTokens: size } = event.usage ?? {};
    return used && size ? [{ sessionUpdate: "usage_update", used, size }] : [];
  }
  if (event.type !== "timeline") return [];
  const item = event.item;
  const say = (sessionUpdate, value) => value ? [{ sessionUpdate, content: { type: "text", text: value } }] : [];
  switch (item.type) {
    case "assistant_message": return say("agent_message_chunk", item.text);
    case "reasoning": return say("agent_thought_chunk", item.text);
    case "error": return say("agent_thought_chunk", `${item.message}\n`);
    case "compaction": return item.status === "completed" ? say("agent_thought_chunk", "Older messages were summarized to free up space.\n") : [];
    case "todo": return [{
      sessionUpdate: "plan",
      entries: item.items.map((row) => ({ content: row.text, priority: "medium", status: row.status ?? (row.completed ? "completed" : "pending") })),
    }];
    case "tool_call": {
      const { output, diffs = [], path, ...tool } = describe(item.name, item.detail);
      const shown = clip(text(item.error?.message ?? (item.error || output)));
      const first = !seen.has(item.callId);
      seen.add(item.callId);
      return [defined({
        sessionUpdate: first ? "tool_call" : "tool_call_update",
        toolCallId: item.callId, ...tool, status: STATUS[item.status] ?? "in_progress",
        locations: path ? [{ path }] : undefined,
        content: diffs.length || shown ? [...diffs, ...(shown ? [textBlock(shown)] : [])] : undefined,
      })];
    }
    default: return [];
  }
}

// ---------- Approvals ----------

/** Every path a patch touches. `null` when the preview does not show all of it. */
export function patchPaths(detail) {
  if (typeof detail?.filePath !== "string") return null;
  const diff = detail.unifiedDiff ?? "";
  if (/^\.\.\.\[/m.test(diff) || /^\s*Moved to: /.test(detail.newString ?? "")) return null;
  const paths = new Set([detail.filePath]);
  for (const line of diff.split(/\r?\n/)) {
    const git = line.match(/^diff --git a\/(.+) b\/(.+)$/);
    if (git) { paths.add(git[1]); paths.add(git[2]); continue; }
    const other = line.match(/^(?:rename (?:from|to) |copy (?:from|to) |Moved to: )(.+)$/);
    if (other) paths.add(other[1]);
  }
  return [...paths];
}

const CLAUDE_TOOLS = { Read: "read", Edit: "edit", Write: "edit", Glob: "search", Grep: "search", Bash: "execute", PowerShell: "execute", WebFetch: "fetch", WebSearch: "fetch" };

// What an ACP agent adds to a request that does not change what it does.
const PATH_KEYS = ["path", "Path", "file_path", "filePath", "fileName", "directory", "target_directory"];
const EXTRA_KEYS = ["variant", "diff", "commands", "description", "toolSummary", "WaitMsBeforeAsync", "is_background", "Overwrite", "replace_all"];

/** An ACP agent's request. A key this does not know stays in, and Rust refuses what it does not know. */
function acpCall(request, cwd) {
  const { toolCall } = request.metadata.rawRequest;
  const raw = toolCall.rawInput && typeof toolCall.rawInput === "object" ? toolCall.rawInput : {};
  const call = (kind, rawInput) => ({ toolCallId: toolCall.toolCallId, kind, title: toolCall.title ?? request.title ?? kind, rawInput });
  // Grok and Antigravity describe an MCP call in fields the model cannot set.
  const tool = request.mcp ? `${request.mcp.server}.${request.mcp.tool}`
    : raw.variant === "MCPTool" ? String(raw.tool_name).replace("__", ".")
    : raw.ServerName && raw.ToolName && !raw.CommandLine ? `${raw.ServerName}.${raw.ToolName}` : null;
  if (tool) return call("other", { ...(raw.tool_input ?? raw.Arguments ?? raw), name: tool });
  const rest = Object.fromEntries(Object.entries(raw).filter(([key]) => !EXTRA_KEYS.includes(key)));
  const command = raw.command ?? raw.CommandLine;
  if (command !== undefined) {
    delete rest.CommandLine;
    return call("execute", { ...rest, command });
  }
  // Copilot calls access to a folder a read, also when the tool wants to write there.
  const kind = [undefined, "read", "search"].includes(toolCall.kind) ? request.name ?? toolCall.kind ?? "other" : toolCall.kind;
  if (!["read", "edit", "write", "delete", "move", "search"].includes(kind)) return call(kind, rest);
  const inDiff = typeof raw.diff === "string" ? patchPaths({ filePath: raw.fileName ?? raw.path, unifiedDiff: raw.diff }) ?? [[]] : [];
  const named = [
    ...PATH_KEYS.map((key) => raw[key]).filter((path) => path !== undefined), ...inDiff,
    ...(toolCall.locations ?? []).map((location) => location.path),
    ...(toolCall.content ?? []).filter((block) => block.type === "diff").map((block) => block.path),
  ];
  for (const key of PATH_KEYS) delete rest[key];
  for (const [theirs, ours] of [["Content", "content"], ["Target", "old_string"], ["Replacement", "new_string"]]) {
    if (theirs in rest) { rest[ours] = rest[theirs]; delete rest[theirs]; }
  }
  return call(kind, { ...rest, path: onePath(named, cwd) });
}

/** The one file these names mean. A list, which Rust refuses, when they mean several or none. */
function onePath(named, cwd) {
  if (!named.length || named.some((path) => typeof path !== "string" || !path)) return [];
  const full = named.map((path) => resolve(cwd, path.replace(/^\/(?=[a-z]:)/i, "")));
  const paths = [...new Map(full.map((path) => [process.platform === "win32" ? path.toLowerCase() : path, path])).values()];
  return paths.length === 1 ? paths[0] : paths;
}

/** OpenCode sends only an action and what it applies to. The tool call it belongs to is in `running`. */
function openCodeCall(request, cwd, running, call) {
  const scope = request.description ?? "";
  const details = [...running.values()];
  if (request.mcp) return call("other", request.name, { name: `${request.mcp.server.replace(MCP_PREFIX, "")}.${request.mcp.tool}` });
  switch (request.name) {
    case "shell": {
      const command = details.find((d) => d.type === "shell" && d.command && scope.split("\n").every((part) => d.command.includes(part)))?.command ?? scope;
      // The unknown folder keeps this from passing as a search inside the project.
      return call("execute", command, { command, note: "OpenCode does not say which folder this runs in." });
    }
    case "read": case "edit": {
      const types = request.name === "read" ? ["read"] : ["edit", "write"];
      const path = onePath([scope], cwd);
      const tool = details.find((d) => types.includes(d.type) && d.filePath && onePath([d.filePath], cwd) === path);
      // Only a path the tool call repeats is a path. A plugin can put any text here.
      return call(request.name, `${request.name === "read" ? "Read" : "Edit"} ${scope}`,
        defined({ path: tool ? path : scope.split("\n"), old_string: tool?.oldString, new_string: tool?.newString, content: request.name === "edit" ? tool?.content : undefined }));
    }
    // The folder is not in the request.
    case "glob": case "grep": case "list": return call("search", `Search ${scope}`, { pattern: scope, path: [] });
    case "webfetch": return call("fetch", `Fetch ${scope}`, { url: scope });
    default: return call("other", request.name, { name: request.name, scope });
  }
}

// The title pi-gate.mjs gives its requests.
const PI_GATE = "ce-ade-tool-call\n\n";
const PI_FILTERS = ["glob", "ignoreCase", "literal", "context", "limit"];

/** The tool call pi-gate.mjs asks about. `null` for a question of another Pi extension. */
export function piGateCall(request) {
  const question = request.input?.questions?.[0]?.question;
  if (request.provider !== "pi" || request.metadata?.extensionUiMethod !== "confirm" || !question?.startsWith(PI_GATE)) return null;
  try {
    const call = JSON.parse(question.slice(PI_GATE.length));
    return call && typeof call === "object" ? call : {};
  } catch { return {}; }
}

/** Pi writes every character a name cannot hold as `_`. Two servers that match leave the name as it is. */
function piToolName(name, servers) {
  const found = servers.map((server) => [server, `mcp__${server.replace(/[^A-Za-z0-9_]/g, "_")}__`]).filter(([, prefix]) => name.startsWith(prefix));
  return found.length === 1 ? `${found[0][0]}.${name.slice(found[0][1].length)}` : name;
}

/** A key this does not know stays in, and Rust refuses what it does not know. */
function piCall({ toolCallId, toolName, input, cwd }, request, servers) {
  const name = typeof toolName === "string" ? toolName : "unknown";
  const given = input && typeof input === "object" ? input : {};
  const call = (kind, title, rawInput) => ({ toolCallId: toolCallId ?? request.id, kind, title: title.trim(), rawInput });
  switch (name) {
    case "bash": {
      const { timeout: _, ...rest } = given;
      return call("execute", String(given.command ?? "Run a command"), { ...rest, cwd });
    }
    case "read": return call("read", `Read ${given.path ?? ""}`, given);
    case "write": return call("edit", `Write ${given.path ?? ""}`, given);
    case "edit": {
      const { edits, ...rest } = given;
      if (!Array.isArray(edits)) return call("edit", `Edit ${given.path ?? ""}`, given);
      const side = (key) => edits.map((edit) => edit?.[key] ?? "").join("\n…\n");
      return call("edit", `Edit ${given.path ?? ""}`, { ...rest, old_string: side("oldText"), new_string: side("newText") });
    }
    case "grep": case "find": case "ls": {
      const rest = Object.fromEntries(Object.entries(given).filter(([key]) => !PI_FILTERS.includes(key)));
      return call("search", `${name} ${given.pattern ?? given.path ?? ""}`, rest);
    }
    default: {
      const known = piToolName(name, servers);
      return call("other", known, { ...given, name: known });
    }
  }
}

/**
 * The ACP tool call Rust checks. Its rules refuse whatever they cannot read, so an
 * unclear request must stay unclear here and never look like a smaller one.
 */
export function permissionCall(request, cwd, running = new Map(), servers = []) {
  const gated = piGateCall(request);
  if (gated) return piCall(gated, request, servers);
  if (request.metadata?.rawRequest) return acpCall(request, cwd);
  const input = request.input && typeof request.input === "object" ? request.input : {};
  const call = (kind, title, rawInput) => ({ toolCallId: request.metadata?.itemId ?? request.metadata?.toolUseId ?? request.id, kind, title, rawInput });
  if (request.provider === "opencode") return openCodeCall(request, cwd, running, call);
  if (request.provider === "codex") {
    if (request.name === "CodexBash") return call("execute", input.command ?? "Run a command", defined({ command: input.command ?? "", cwd: input.cwd }));
    if (request.name === "CodexFileChange") {
      const paths = patchPaths(request.detail);
      return call("edit", request.title ?? "Edit files", { path: paths?.length === 1 ? paths[0] : paths ?? [] });
    }
    return call("other", request.title ?? request.name, { ...input, name: request.name });
  }
  const kind = CLAUDE_TOOLS[request.name];
  if (kind === "search") return call(kind, `${request.name} ${input.pattern ?? ""}`.trim(), { pattern: input.pattern, path: input.path ?? cwd });
  if (kind) return call(kind, input.command ?? `${request.name} ${input.file_path ?? input.url ?? ""}`.trim(), input);
  return call("other", request.title ?? request.name, { ...input, name: request.name });
}

/** `answers` holds one string or null per question, in the order they were asked. */
export function questionResponse(request, answers) {
  const questions = request.input?.questions ?? [];
  // Codex and OpenCode look answers up by header, Claude by the question's text.
  const key = (question) => ["codex", "opencode"].includes(request.provider) ? question.header : question.question;
  const given = questions.map((question, i) => [key(question), answers?.[i]]).filter(([, value]) => typeof value === "string" && value.trim());
  // Codex picks the first option for an unanswered question. Refuse, so it knows nobody chose.
  if (given.length !== questions.length || new Set(given.map(([k]) => k)).size !== given.length) {
    const said = given.map(([k, value]) => `${k}: ${value}`).join("\n");
    return { behavior: "deny", message: said ? `The user answered only some questions.\n${said}` : "The user skipped the questions. Use your best judgment." };
  }
  return { behavior: "allow", updatedInput: { ...request.input, answers: Object.fromEntries(given) } };
}

// ---------- Daemon ----------

const freePort = () => new Promise((done, fail) => {
  const server = createServer().once("error", fail).listen(0, "127.0.0.1", () => {
    const { port } = server.address();
    server.close(() => done(port));
  });
});

// Another Paseo or agent may have started ce-ade. Its settings must not reach this daemon.
export const cleanEnv = (env) => Object.fromEntries(Object.entries(env).filter(([name]) =>
  !/^(PASEO_|CLAUDECODE$|CLAUDE_CODE_(ENTRYPOINT|SESSION|SSE|CHILD)|CLAUDE_AGENT_SDK|ELECTRON_RUN_AS_NODE$)/i.test(name)));

async function startDaemon(sdk, home, stopped, providers) {
  const scope = join(sdk, "node_modules", "@getpaseo");
  const cli = join(scope, "cli", "dist", "index.js");
  const load = (file) => import(pathToFileURL(join(scope, file)));
  const [{ DaemonClient }, { createPaseoApi }, { hashDaemonPassword }] = await Promise.all([
    load("client/dist/daemon-client.js"), load("client/dist/index.js"), load("server/dist/server/server/auth.js"),
  ]);
  mkdirSync(home, { recursive: true });
  const env = cleanEnv(process.env);
  // A crash can leave the last daemon running with a password nobody has.
  if (existsSync(join(home, "paseo.pid"))) {
    await new Promise((done) => spawn(process.execPath, [cli, "daemon", "stop", "--home", home], { env, stdio: "ignore", windowsHide: true }).once("close", done).once("error", done));
  }
  const port = await freePort();
  // Agents inherit the daemon's environment, so the password stays out of it.
  const password = randomUUID() + randomUUID();
  writeFileSync(join(home, "config.json"), JSON.stringify({
    version: 1,
    daemon: {
      listen: `127.0.0.1:${port}`,
      auth: { password: hashDaemonPassword(password) },
      tools: { enabled: false }, relay: { enabled: false }, cors: { allowedOrigins: [] },
    },
    agents: { providers },
  }, null, 2));
  let output = "";
  const child = spawn(process.execPath, [cli, "daemon", "run", "--home", home], { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => { output = (output + data).slice(-4000); });
  let gone = false;
  child.once("close", () => { gone = true; stopped(); });
  const end = Date.now() + START_MS;
  for (;;) {
    const daemon = new DaemonClient({ url: `ws://127.0.0.1:${port}/ws`, clientId: `ce-ade-${randomUUID()}`, clientType: "cli", password, reconnect: { enabled: false } });
    try {
      await daemon.connect();
      return { daemon, api: createPaseoApi(daemon), child, providers };
    } catch (error) {
      await daemon.close().catch(() => {});
      if (gone || Date.now() > end) throw Error(`Paseo did not start. ${output.trim() || error.message}`);
      await new Promise((done) => setTimeout(done, 200));
    }
  }
}

// ---------- Turns ----------

export class Bridge {
  /** `open` returns {daemon, api}. `send` writes one line to Rust. */
  constructor(open, send, idle = IDLE_MS) {
    this.idle = idle;
    this.open = open;
    this.send = send;
    this.chats = new Map();
    this.turns = new Map();
  }

  // One daemon for all callers. A failed start is tried again by the next one.
  connect() {
    return this.connecting ??= this.open().catch((error) => { this.connecting = null; throw error; });
  }

  // Finds or opens the chat's agent with exactly the settings this turn asks for.
  async agent(turn) {
    const { daemon, api, providers } = await this.connect();
    const access = accessOptions(turn.provider, turn.access, turn.askFirst);
    const checked = turn.provider === "pi" || turn.provider in ACP_MODES;
    // Pi calls it `off`, and reads a level it does not know as `medium`.
    let thinking = turn.provider === "pi" && turn.thinking === "none" ? "off" : turn.thinking;
    let model = turn.model;
    const separate = ["opencode", "pi"].includes(turn.provider) || turn.provider in ACP_MODES && turn.provider !== "copilot";
    if (providers && separate && !providers[turn.provider]) throw Error(`ce-ade could not find ${turn.provider}. Install it, then restart ce-ade.`);
    if (turn.fast) Object.assign(access.providerOptions, await this.speed(daemon, turn, access));
    if (model && checked) ({ model, thinking } = await this.chooseModel(api, { provider: turn.provider, model, thinking }));
    const settings = { cwd: turn.cwd, ...access, mcpServers: mcpServers(turn.mcpServers, turn.provider) };
    const signature = JSON.stringify(settings);
    let chat = this.chats.get(turn.chat);
    clearTimeout(chat?.timer);
    if (chat && chat.signature === signature) {
      if (model && chat.model !== model) await daemon.setAgentModel(chat.agentId, model);
      if (thinking && chat.thinking !== thinking) await daemon.setAgentThinkingOption(chat.agentId, thinking);
      Object.assign(chat, defined({ model, thinking }));
      return chat;
    }
    // Access, tools and speed are fixed when an agent opens. Reopen the same conversation with the new ones.
    const previous = chat?.agentId ?? turn.agentId;
    const handle = chat?.handle ?? turn.handle;
    this.chats.delete(turn.chat);
    if (previous) await daemon.deleteAgent(previous).catch(() => {});
    const config = { ...settings, ...defined({ model, thinkingOptionId: thinking }) };
    const labels = { "ce-ade-chat": turn.chat };
    const opened = handle
      ? await daemon.resumeAgent(handle, config)
      : await daemon.createAgent({ ...config, provider: turn.provider, title: "ce-ade", labels });
    chat = { agentId: opened.id, handle: opened.persistence ?? handle, signature, model, thinking };
    if (handle) await daemon.updateAgent(opened.id, { labels }).catch(() => {});
    chat.ref = api.agents.ref(opened.id);
    this.chats.set(turn.chat, chat);
    return chat;
  }

  // These agents answer with another model when they do not know the one asked for.
  async chooseModel(api, { provider, model, thinking }) {
    const { entries = [] } = await api.providers.waitForReady({ providers: [provider] }).catch(() => ({}));
    const known = entries.find((entry) => entry.provider === provider)?.models ?? [];
    const choice = paseoModelChoice(provider, model, known);
    if (!modelOffered(provider, known, choice.model)) throw Error(`${provider} does not offer the model ${model}. Choose another one.`);
    return { model: choice.model, thinking: thinking || choice.thinking || thinking };
  }

  async speed(daemon, turn, access) {
    if (turn.provider !== "codex") return {};
    const { features = [] } = await daemon.listProviderFeatures({ provider: turn.provider, cwd: turn.cwd, modeId: access.modeId, ...defined({ model: turn.model }) });
    const tier = features.find((f) => f.id === "service_tier" || f.key === "service_tier");
    const fast = (tier?.options ?? tier?.choices ?? []).find((o) => /fast/i.test(o.label ?? "") || (o.value ?? o.id) === "priority");
    if (!fast) throw Error("Fast mode is not available for this model.");
    return { service_tier: fast.value ?? fast.id };
  }

  async prompt(turn) {
    if ([...this.turns.values()].some((other) => other.chat === turn.chat)) throw Error("This chat is already working.");
    const state = { chat: turn.chat, cancelled: false, requests: new Map(), stop: () => {} };
    this.turns.set(turn.id, state);
    const emit = (event) => this.send({ id: turn.id, event });
    let subscription, chat;
    try {
      chat = await this.agent(turn);
      const seen = new Set(), running = new Map(), files = new Map();
      let finish;
      const ended = new Promise((done) => { finish = done; });
      subscription = chat.ref.timeline.subscribe(({ event }) => {
        if (event.type === "permission_requested") {
          const { request } = event;
          state.requests.set(request.id, request);
          if (request.kind === "question" && !piGateCall(request)) emit({ type: "question", requestId: request.id, title: request.title, questions: request.input?.questions ?? [] });
          else {
            const call = permissionCall(request, turn.cwd, running, (turn.mcpServers ?? []).map((server) => server.name));
            if (typeof call.rawInput.path === "string") files.set(call.toolCallId, call.rawInput.path);
            emit({ type: "permission", requestId: request.id, call, prompt: piGateCall(request) ? "" : request.description ?? "" });
          }
        } else if (event.type === "permission_resolved") {
          state.requests.delete(event.requestId);
          emit({ type: "resolved", requestId: event.requestId });
        } else if (["turn_completed", "turn_failed", "turn_canceled"].includes(event.type)) finish(event);
        else {
          if (event.item?.type === "tool_call") {
            const { callId, detail } = event.item;
            // Copilot names the tool here. The file is only in its request.
            if (detail?.filePath === "apply_patch" && files.has(callId)) event.item.detail = { ...detail, filePath: files.get(callId) };
            if (event.item.status === "running") running.set(event.item.callId, event.item.detail ?? {});
            else running.delete(event.item.callId);
          }
          for (const update of updates(event, seen)) emit({ type: "update", update });
        }
      });
      await subscription.ready;
      if (state.cancelled) return this.done(chat, { stopReason: "cancelled" });
      state.stop = () => {
        chat.ref && this.connect().then(({ daemon }) => daemon.cancelAgent(chat.agentId)).catch(() => {});
        // An agent that ignores the stop is closed. The next turn reopens the conversation.
        const timer = setTimeout(async () => {
          this.chats.delete(turn.chat);
          const { daemon } = await this.connect();
          await daemon.deleteAgent(chat.agentId).catch(() => {});
          finish({ type: "turn_canceled" });
        }, CANCEL_MS);
        ended.then(() => clearTimeout(timer));
      };
      emit({ type: "sent" });
      await chat.ref.send(turn.text, turn.images?.length ? { images: turn.images } : undefined);
      const end = await ended;
      if (end.type === "turn_failed" && !state.cancelled) return this.done(chat, { stopReason: "error", error: end.error || "The agent stopped with an error." });
      return this.done(chat, { stopReason: end.type === "turn_canceled" || state.cancelled ? "cancelled" : "end_turn", usage: end.usage });
    } finally {
      this.turns.delete(turn.id);
      if (chat) this.closeWhenIdle(turn.chat, chat);
      await subscription?.()?.catch?.(() => {});
    }
  }

  // The next message reopens the conversation from its handle.
  closeWhenIdle(id, chat) {
    clearTimeout(chat.timer);
    chat.timer = setTimeout(async () => {
      if (!chat.handle || this.chats.get(id) !== chat) return;
      this.chats.delete(id);
      await (await this.connect()).daemon.deleteAgent(chat.agentId).catch(() => {});
    }, this.idle);
    chat.timer.unref();
  }

  // Codex and Claude can name the conversation only after its first turn.
  async done(chat, result) {
    await chat.ref.refresh().catch(() => {});
    chat.handle = chat.ref.current()?.persistence ?? chat.handle;
    return defined({ ...result, agentId: chat.agentId, handle: chat.handle });
  }

  async run(message) {
    switch (message.op) {
      case "prompt": return this.prompt(message);
      case "answer": {
        const state = this.turns.get(message.turn);
        const request = state?.requests.get(message.requestId);
        if (!request) return { stale: true };
        state.requests.delete(message.requestId);
        const { daemon } = await this.connect();
        const gated = piGateCall(request);
        const response = request.kind === "question" && !gated ? questionResponse(request, message.answers)
          : message.allow ? { behavior: "allow", ...(gated && { selectedActionId: "Yes" }) } : { behavior: "deny", message: message.message || "The user or the access mode refused this." };
        await daemon.respondToPermission(this.chats.get(state.chat).agentId, request.id, response);
        return {};
      }
      case "cancel": {
        const state = this.turns.get(message.turn);
        if (state) { state.cancelled = true; state.stop(); }
        return {};
      }
      case "delete": {
        this.chats.delete(message.chat);
        if (message.agentId) await (await this.connect()).daemon.deleteAgent(message.agentId).catch(() => {});
        return {};
      }
      // Agents stay open for a while after a turn. A turn that is starting has none yet.
      case "live": return { chats: [...new Set([...this.chats.keys(), ...[...this.turns.values()].map((turn) => turn.chat)])] };
      case "status": {
        const { api } = await this.connect();
        const { entries = [] } = await api.providers.waitForReady({ providers: ["codex", "claude"] }).catch((error) => ({ entries: [], error }));
        return { providers: entries.map((e) => defined({ id: e.provider, status: e.status, error: e.error })) };
      }
      default: throw Error(`Unknown operation: ${message.op}`);
    }
  }
}

async function main(args) {
  const option = (name) => args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : undefined;
  const sdk = resolve(option("sdk")), home = resolve(option("home"));
  const providers = providerConfig(JSON.parse(option("providers") ?? "{}"));
  const send = (message) => process.stdout.write(JSON.stringify(message) + "\n");
  let live = null, leaving = false;
  const leave = async () => {
    if (leaving) return;
    leaving = true;
    const force = setTimeout(() => { live?.child.kill(); process.exit(0); }, 4000);
    if (live) {
      const closed = new Promise((done) => live.child.once("close", done));
      await live.daemon.shutdownServer({ timeout: 3000 }).catch(() => live.child.kill());
      await closed;
    }
    clearTimeout(force);
    process.exit(0);
  };
  const bridge = new Bridge(async () => live = await startDaemon(sdk, home, () => {
    // Rust sees the exit, fails the open turns and starts a new bridge for the next one.
    if (live && !leaving) process.exit(1);
  }, providers), send);
  const lines = createInterface({ input: process.stdin });
  lines.on("line", (line) => {
    const message = JSON.parse(line);
    bridge.run(message).then((result) => send({ id: message.id, result }), (error) => send({ id: message.id, error: error?.message ?? String(error) }));
  });
  lines.on("close", leave);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await main(process.argv.slice(2));
