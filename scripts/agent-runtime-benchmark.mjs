// Compares ce-ade's agent daemon with a standalone Paseo daemon on the same CLIs.
//
//   node scripts/agent-runtime-benchmark.mjs live   --provider claude [--reps 6]
//   node scripts/agent-runtime-benchmark.mjs replay --provider codex  [--turns 15]
//   node scripts/agent-runtime-benchmark.mjs start  [--reps 7]
//
// live    Real models and the user's own sign-in. Uses account quota.
// replay  The real CLIs against a local mock API, so no model or network time is included. No quota.
// start   Daemon start, idle memory and idle CPU.
//
// Every run uses its own daemon homes and throwaway repos below --work. Results go to --work/results.
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, existsSync, openSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker, isMainThread, parentPort } from "node:worker_threads";
import { accessOptions, cleanEnv } from "../src-tauri/src/agents/paseo/bridge.mjs";

/** One clock for both threads, in milliseconds. */
const now = () => performance.timeOrigin + performance.now();

// ---------- Mock model API ----------

/** The prompt says how to answer: `BENCH chunks=200 gap=5`. Each chunk carries its number. */
function mockApi() {
  const turns = new Map();
  const wanted = (text) => {
    const all = [...text.matchAll(/BENCH id=(\w+) chunks=(\d+) gap=(\d+)/g)];
    const [, id, chunks, gap] = all.at(-1) ?? [];
    return id ? { id, chunks: +chunks, gap: +gap } : null;
  };
  const lastUser = (body) => {
    const rows = (body.messages ?? body.input ?? []).filter((row) => row.role === "user");
    return JSON.stringify(rows.slice(-3));
  };
  const stream = async (response, plan, open, chunk, close) => {
    response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    response.socket.setNoDelay(true);
    const send = (event) => response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    open.forEach(send);
    const sent = [];
    for (let i = 0; i < plan.chunks && !response.destroyed; i++) {
      sent.push(now());
      send(chunk(`<${i}> lorem ipsum `));
      if (plan.gap) await delay(plan.gap);
      else if (i % 20 === 19) await new Promise(setImmediate);
    }
    close.forEach(send);
    response.end();
    return sent;
  };
  const server = createServer(async (request, response) => {
    const arrived = now();
    const parts = [];
    for await (const part of request) parts.push(part);
    const raw = Buffer.concat(parts);
    const path = new URL(request.url, "http://x").pathname;
    let body = {};
    try { body = JSON.parse(raw.toString("utf8")); } catch {}
    const anthropic = path.endsWith("/messages"), openai = path.endsWith("/responses");
    if (request.method !== "POST" || !(anthropic || openai)) {
      response.writeHead(path.endsWith("/count_tokens") ? 200 : 404, { "content-type": "application/json" });
      return response.end(path.endsWith("/count_tokens") ? '{"input_tokens":1}' : '{"error":{"type":"not_found_error","message":"mock"}}');
    }
    const plan = wanted(lastUser(body));
    const use = plan ?? { id: `other-${randomUUID()}`, chunks: 1, gap: 0 };
    const record = { arrived, bytes: raw.length, extra: !plan, model: body.model, effort: body.output_config?.effort ?? body.reasoning?.effort };
    let sent;
    if (anthropic) {
      const usage = { input_tokens: 10, output_tokens: use.chunks, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
      const id = `msg_${randomUUID().replaceAll("-", "")}`;
      sent = await stream(response, use, [
        { type: "message_start", message: { id, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage } },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      ], (text) => ({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }), [
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage },
        { type: "message_stop" },
      ]);
    } else {
      const id = `msg_${randomUUID()}`;
      const text = Array.from({ length: use.chunks }, (_, i) => `<${i}> lorem ipsum `).join("");
      const item = (status, content) => ({ type: "message", id, role: "assistant", status, content });
      const whole = item("completed", [{ type: "output_text", text, annotations: [] }]);
      const reply = { id: `resp_${randomUUID()}`, object: "response", model: body.model, output: [] };
      sent = await stream(response, use, [
        { type: "response.created", response: { ...reply, status: "in_progress" } },
        { type: "response.output_item.added", output_index: 0, item: item("in_progress", []) },
        { type: "response.content_part.added", item_id: id, output_index: 0, content_index: 0, part: { type: "output_text", text: "", annotations: [] } },
      ], (delta) => ({ type: "response.output_text.delta", item_id: id, output_index: 0, content_index: 0, delta }), [
        { type: "response.output_item.done", output_index: 0, item: whole },
        { type: "response.completed", response: { ...reply, status: "completed", output: [whole], usage: { input_tokens: 10, input_tokens_details: { cached_tokens: 0 }, output_tokens: use.chunks, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 10 + use.chunks } } },
      ]);
    }
    turns.set(use.id, { ...record, sent, ended: now() });
  });
  server.listen(0, "127.0.0.1", () => parentPort.postMessage({ port: server.address().port }));
  parentPort.on("message", ({ take }) => {
    const extras = [...turns.values()].filter((turn) => turn.extra).length;
    parentPort.postMessage({ take, turn: turns.get(take) ?? null, extras });
  });
}

async function startMock() {
  const worker = new Worker(fileURLToPath(import.meta.url), { argv: ["mock"] });
  const waiting = new Map();
  const port = await new Promise((done, fail) => {
    worker.once("error", fail);
    worker.on("message", (message) => {
      if (message.port) return done(message.port);
      waiting.get(message.take)?.(message);
      waiting.delete(message.take);
    });
  });
  return {
    port,
    take: (id) => new Promise((done) => { waiting.set(id, done); worker.postMessage({ take: id }); }),
    stop: () => worker.terminate(),
  };
}

// ---------- Process tree ----------

/** One long-lived PowerShell, so a sample does not start a process of its own. */
class Sampler {
  constructor() {
    const script = `while ($null -ne ($line = [Console]::In.ReadLine())) {
      $rows = Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,WorkingSetSize,PrivatePageCount,KernelModeTime,UserModeTime,CommandLine,CreationDate,ThreadCount,HandleCount
      $kids = @{}; $by = @{}
      foreach ($r in $rows) { $by[[int]$r.ProcessId] = $r; $p = [int]$r.ParentProcessId; if (-not $kids.ContainsKey($p)) { $kids[$p] = [Collections.ArrayList]::new() }; [void]$kids[$p].Add($r) }
      $out = [Collections.ArrayList]::new(); $todo = [Collections.Queue]::new(); $todo.Enqueue([int]$line)
      while ($todo.Count) { $id = $todo.Dequeue(); $r = $by[$id]; if (-not $r) { continue }
        [void]$out.Add(@{ pid=$id; name=$r.Name; ws=[long]$r.WorkingSetSize; priv=[long]$r.PrivatePageCount; cpu=([long]$r.KernelModeTime+[long]$r.UserModeTime)/10000; cmd=$r.CommandLine; threads=[int]$r.ThreadCount; handles=[int]$r.HandleCount })
        foreach ($k in $kids[$id]) { if ($k.CreationDate -ge $r.CreationDate -and $k.ProcessId -ne $id) { $todo.Enqueue([int]$k.ProcessId) } } }
      [Console]::Out.WriteLine((ConvertTo-Json @($out) -Compress -Depth 3)); [Console]::Out.Flush() }`;
    this.child = spawn("pwsh", ["-NoProfile", "-NonInteractive", "-Command", script], { stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
    this.waiting = [];
    createInterface({ input: this.child.stdout }).on("line", (line) => this.waiting.shift()?.(JSON.parse(line)));
  }
  async tree(pid) {
    const rows = await new Promise((done) => { this.waiting.push(done); this.child.stdin.write(`${pid}\n`); });
    const list = rows.filter((row) => !/^conhost/i.test(row.name));
    const sum = (key, of = list) => of.reduce((total, row) => total + row[key], 0);
    // The CLIs start helpers of their own, such as git and node. Only the runtime's own program counts as the runtime.
    const own = list.filter((row) => row.name === list[0]?.name);
    const MB = 1024 * 1024;
    return {
      processes: list.length, wsMB: sum("ws") / MB, privMB: sum("priv") / MB, cpuMs: sum("cpu"), threads: sum("threads"), handles: sum("handles"),
      ownPrivMB: sum("priv", own) / MB, ownWsMB: sum("ws", own) / MB, ownCpuMs: sum("cpu", own), ownProcesses: own.length,
      list: list.map((row) => ({ name: row.name, privMB: Math.round(row.priv / MB), wsMB: Math.round(row.ws / MB), cmd: row.cmd })),
    };
  }
  stop() { this.child.stdin.end(); }
}

// ---------- Runtimes. Each has open(chat), turn(), cancel() and pid ----------

const ACCESS = "full";
const environment = (extra) => {
  const env = { ...cleanEnv(process.env), ...extra };
  for (const name of Object.keys(env)) if (/^(CE_ADE_|CLAUDE_CODE_|CLAUDE_PID$)/i.test(name)) delete env[name];
  return env;
};

/** Ends a turn's promise and keeps the times every runtime reports in the same way. */
function track(sent) {
  const turn = { sent, first: null, firstText: null, text: "", chunks: [], tools: 0, approvals: 0, status: null, usage: null };
  let finish;
  turn.done = new Promise((done) => { finish = done; });
  turn.say = (text) => { const at = now(); turn.first ??= at; turn.firstText ??= at; turn.text += text; turn.chunks.push([at, turn.text.length]); };
  turn.think = () => { turn.first ??= now(); };
  turn.tool = () => { turn.first ??= now(); turn.tools++; };
  turn.end = (status, usage, error) => { if (turn.ended) return; turn.ended = now(); Object.assign(turn, { status, usage, error }); finish(turn); };
  return turn;
}

class CeAde {
  name = "ce-ade";
  constructor(home, env, setup) { this.home = join(home, "daemon"); this.root = home; this.env = env; this.setup = setup; this.turns = new Map(); this.calls = new Map(); this.next = 1; }
  async start() {
    mkdirSync(join(this.root, "chats"), { recursive: true });
    mkdirSync(this.home, { recursive: true });
    const began = now();
    this.child = spawn(this.setup.ceAde, ["--daemon", "--daemon-home", this.home], { cwd: this.home, env: this.env, stdio: "ignore", windowsHide: true });
    this.pid = this.child.pid;
    const digest = createHash("sha256").update(this.home.toLowerCase()).digest("hex").slice(0, 24);
    for (;;) {
      try { this.socket = await new Promise((done, fail) => { const socket = connect(`\\\\.\\pipe\\ce-ade-control-${digest}`); socket.once("connect", () => done(socket)).once("error", fail); }); break; }
      catch (error) { if (now() - began > 30_000 || this.child.exitCode !== null) throw error; await delay(10); }
    }
    this.socket.on("error", () => {});
    createInterface({ input: this.socket }).on("line", (line) => this.message(JSON.parse(line)));
    const hello = await this.call({ op: "hello", protocol: 1 });
    await this.call({ op: "subscribe", epoch: hello.epoch, after: 0 });
    return now() - began;
  }
  call(message) {
    const id = this.next++;
    return new Promise((done, fail) => { this.calls.set(id, { done, fail }); this.socket.write(JSON.stringify({ ...message, id }) + "\n"); });
  }
  message(message) {
    if (!message.seq) {
      const call = this.calls.get(message.id);
      this.calls.delete(message.id);
      return message.error ? call?.fail(Error(message.error)) : call?.done(message.result);
    }
    const turn = this.turns.get(message.turn), data = message.data;
    if (!turn) return;
    if (message.event === "update") {
      if (data.sessionUpdate === "agent_message_chunk") turn.say(data.content.text);
      else if (data.sessionUpdate === "agent_thought_chunk") turn.think();
      else if (data.sessionUpdate === "tool_call") turn.tool();
    } else if (message.event === "permission") { turn.approvals++; this.call({ op: "permission", turn: message.turn, request: data.id, choice: "once" }).catch(() => {}); }
    else if (message.event === "finished") turn.end(data.status === "done" ? "ok" : data.status, data.usage, data.message);
  }
  open(cwd) {
    const id = `chat-${randomUUID()}`;
    writeFileSync(join(this.root, "chats", `${id}.json`), JSON.stringify({
      acpx_record_id: id, name: "bench", cwd, agent_command: `ce-ade ${this.setup.provider}`, created_at: "2026-01-01T00:00:00Z", last_used_at: "2026-01-01T00:00:00Z",
    }));
    return { id, cwd };
  }
  turn(chat, text) {
    const id = randomUUID(), turn = track(now());
    chat.current = id;
    this.turns.set(id, turn);
    const { provider, model, effort } = this.setup;
    this.call({ op: "prompt", spec: {
      chat: chat.id, turn: id, provider, cwd: chat.cwd, text, model, effort, access: ACCESS, askFirst: false, timeoutSecs: 170,
      rules: { worktree: null, memory: { selected: "", allow: [] }, request: { turnId: id, project: chat.cwd, agent: provider, session: chat.id, prompt: "", permissionMode: "full-access", alwaysAsk: [] } },
    } }).catch((error) => turn.end("error", null, error.message));
    return turn;
  }
  cancel(chat) { return this.call({ op: "cancel", turn: chat.current }); }
  async stop() {
    const gone = new Promise((done) => this.child.once("close", done));
    await this.call({ op: "shutdown", force: true }).catch(() => {});
    await Promise.race([gone, delay(8000)]);
    this.socket.destroy();
    if (this.child.exitCode === null) this.child.kill();
  }
}

class Paseo {
  name = "paseo";
  constructor(home, env, setup) { this.home = join(home, "paseo"); this.setup = setup;
    // A new home would download speech models of several hundred MB while it is measured.
    this.env = { ...env, PASEO_DICTATION_ENABLED: "false", PASEO_VOICE_MODE_ENABLED: "false" }; }
  async start() {
    const scope = join(this.setup.paseo, "node_modules", "@getpaseo");
    const load = (file) => import(pathToFileURL(join(scope, file)));
    const [{ DaemonClient }, { createPaseoApi }, { hashDaemonPassword }] = await Promise.all([load("client/dist/daemon-client.js"), load("client/dist/index.js"), load("server/dist/server/server/auth.js")]);
    mkdirSync(this.home, { recursive: true });
    const port = await new Promise((done) => { const server = createServer().listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => done(port)); }); });
    const password = randomUUID();
    // The same private setup ce-ade's own Paseo bridge uses: no relay and no agent-launching tools.
    writeFileSync(join(this.home, "config.json"), JSON.stringify({ version: 1, daemon: {
      listen: `127.0.0.1:${port}`, auth: { password: hashDaemonPassword(password) }, tools: { enabled: false }, relay: { enabled: false }, cors: { allowedOrigins: [] },
    } }));
    const log = openSync(join(this.home, "output.txt"), "a");
    const began = now();
    // Paseo Desktop runs its daemon this way (resources/bin/paseo.cmd). `--paseo-app npm` runs the npm package instead.
    const app = this.setup.paseoApp, resources = app && join(dirname(app), "resources");
    const [program, args, more] = app
      ? [app, ["--disable-warning=DEP0040", join(resources, "app.asar.unpacked/dist/daemon/node-entrypoint-runner.js"), "node-script", join(resources, "app.asar/node_modules/@getpaseo/cli/dist/index.js")],
        { ELECTRON_RUN_AS_NODE: "1", PASEO_NODE_ENV: "production", PASEO_CLI: join(resources, "bin/paseo.cmd") }]
      : [process.execPath, [join(scope, "cli/dist/index.js")], {}];
    this.child = spawn(program, [...args, "daemon", "run", "--home", this.home], { env: { ...this.env, ...more }, stdio: ["ignore", log, log], windowsHide: true });
    this.pid = this.child.pid;
    // A client that connects too early throws outside its own promise. Wait for the port first.
    while (!await new Promise((done) => { const socket = connect(port, "127.0.0.1"); socket.once("connect", () => { socket.destroy(); done(true); }).once("error", () => done(false)); })) {
      if (now() - began > 60_000 || this.child.exitCode !== null) throw Error("Paseo did not start.");
      await delay(10);
    }
    for (;;) {
      const daemon = new DaemonClient({ url: `ws://127.0.0.1:${port}/ws`, clientId: `bench-${randomUUID()}`, clientType: "cli", password, reconnect: { enabled: false } });
      try { await daemon.connect(); this.daemon = daemon; break; }
      catch (error) { if (process.env.BENCH_DEBUG) console.log(Math.round(now() - began), error.message); await daemon.close().catch(() => {}); if (now() - began > 60_000 || this.child.exitCode !== null) throw error; await delay(200); }
    }
    const ready = now() - began;
    this.api = createPaseoApi(this.daemon);
    return ready;
  }
  open(cwd) { return { cwd }; }
  turn(chat, text) {
    const turn = track(now());
    chat.turn = turn;
    this.run(chat, text).catch((error) => turn.end("error", null, String(error?.message ?? error)));
    return turn;
  }
  async run(chat, text) {
    const { provider, model, effort } = this.setup;
    if (!chat.ref) {
      const agent = await this.daemon.createAgent({ cwd: chat.cwd, ...accessOptions(provider, ACCESS, false), model, thinkingOptionId: effort, provider, title: "bench", labels: { bench: "1" } });
      chat.id = agent.id;
      chat.ref = this.api.agents.ref(agent.id);
      const seen = new Set();
      const subscription = chat.ref.timeline.subscribe(({ event }) => {
        const turn = chat.turn, item = event.item;
        if (event.type === "permission_requested") { turn.approvals++; this.daemon.respondToPermission(chat.id, event.request.id, { behavior: "allow" }).catch(() => {}); }
        else if (event.type === "turn_completed") turn.end("ok", event.usage);
        else if (event.type === "turn_failed" || event.type === "turn_canceled") turn.end(event.type === "turn_failed" ? "error" : "cancelled", event.usage, event.error);
        else if (item?.type === "assistant_message") turn.say(item.text);
        else if (item?.type === "reasoning") turn.think();
        else if (item?.type === "tool_call" && !seen.has(item.callId)) { seen.add(item.callId); turn.tool(); }
      });
      await subscription.ready;
    }
    await chat.ref.send(text);
  }
  cancel(chat) { return this.daemon.cancelAgent(chat.id); }
  async stop() {
    const gone = new Promise((done) => this.child.once("close", done));
    await this.daemon.shutdownServer({ timeout: 3000 }).catch(() => {});
    if (await Promise.race([gone.then(() => true), delay(8000)]) !== true) spawnSync("taskkill", ["/PID", String(this.pid), "/T", "/F"], { windowsHide: true });
  }
}

/** The CLI without any runtime, started with the arguments ce-ade gives it. */
class Direct {
  name = "direct";
  constructor(home, env, setup) { this.env = env; this.setup = setup; this.chats = []; }
  async start() { this.pid = process.pid; return 0; }
  open(cwd) { const chat = { cwd, next: 1, calls: new Map() }; this.chats.push(chat); return chat; }
  write(chat, message) { chat.child.stdin.write(JSON.stringify(message) + "\n"); }
  rpc(chat, method, params) { const id = chat.next++; return new Promise((done, fail) => { chat.calls.set(id, { done, fail }); this.write(chat, { id, method, params }); }); }
  launch(chat) {
    const { provider, model, effort, codex, claude } = this.setup;
    const [program, args] = provider === "codex" ? [codex, ["app-server"]] : [claude, ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
      "--permission-prompt-tool", "stdio", "--permission-mode", "default", "--model", model, "--effort", effort]];
    chat.child = spawn(program, args, { cwd: chat.cwd, env: this.env, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    createInterface({ input: chat.child.stdout }).on("line", (line) => { let row; try { row = JSON.parse(line); } catch { return; } this[provider](chat, row); });
  }
  claude(chat, row) {
    const turn = chat.turn;
    if (row.type === "control_request") this.write(chat, { type: "control_response", response: { subtype: "success", request_id: row.request_id, response: { behavior: "allow", updatedInput: row.request.input } } });
    else if (row.type === "stream_event" && row.event.delta?.type === "text_delta") turn.say(row.event.delta.text);
    else if (row.type === "result") turn.end(row.is_error ? "error" : "ok", row.usage, row.result);
  }
  codex(chat, row) {
    const turn = chat.turn;
    if (!row.method) { const call = chat.calls.get(row.id); return row.error ? call?.fail(Error(row.error.message)) : call?.done(row.result); }
    if (row.id !== undefined) return this.write(chat, { id: row.id, result: { decision: "accept" } });
    if (row.method === "item/agentMessage/delta") turn.say(row.params.delta);
    else if (row.method === "turn/completed") turn.end(row.params.turn.status === "completed" ? "ok" : row.params.turn.status === "interrupted" ? "cancelled" : "error", null, row.params.turn.error?.message);
  }
  turn(chat, text) {
    const turn = chat.turn = track(now());
    this.run(chat, text).catch((error) => turn.end("error", null, error.message));
    return turn;
  }
  async run(chat, text) {
    const { provider, model, effort } = this.setup, fresh = !chat.child;
    if (fresh) this.launch(chat);
    if (provider === "claude") {
      if (fresh) this.write(chat, { type: "control_request", request_id: "init", request: { subtype: "initialize", hooks: null } });
      return this.write(chat, { type: "user", message: { role: "user", content: [{ type: "text", text }] }, parent_tool_use_id: null, session_id: "" });
    }
    if (fresh) {
      await this.rpc(chat, "initialize", { clientInfo: { name: "bench", title: "bench", version: "1" }, capabilities: { experimentalApi: true, requestAttestation: false } });
      this.write(chat, { method: "initialized", params: {} });
      chat.thread = (await this.rpc(chat, "thread/start", { cwd: chat.cwd, model, approvalPolicy: "on-request", permissions: ":danger-full-access" })).thread.id;
    }
    chat.id = (await this.rpc(chat, "turn/start", { threadId: chat.thread, model, effort, input: [{ type: "text", text, text_elements: [] }] })).turn.id;
  }
  async cancel(chat) {
    if (this.setup.provider === "claude") this.write(chat, { type: "control_request", request_id: randomUUID(), request: { subtype: "interrupt" } });
    else await this.rpc(chat, "turn/interrupt", { threadId: chat.thread, turnId: chat.id });
  }
  async stop() { for (const { child } of this.chats) if (child) { const gone = new Promise((done) => child.once("close", done)); child.kill(); await Promise.race([gone, delay(3000)]); } }
}

const RUNTIMES = { "ce-ade": CeAde, paseo: Paseo, direct: Direct };

// ---------- Work ----------

function repo(base, files = { "README.md": "throwaway\n" }) {
  mkdirSync(base, { recursive: true });
  const cwd = mkdtempSync(join(base, "repo-"));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(cwd, name), text);
  for (const args of [["init", "-q"], ["add", "."], ["-c", "user.name=bench", "-c", "user.email=bench@invalid", "commit", "-qm", "init"]]) execFileSync("git", args, { cwd, stdio: "ignore", windowsHide: true });
  return cwd;
}

const TASK_FILES = {
  "package.json": '{"name":"task","type":"module"}\n',
  "ranges.js": `/** Merges overlapping or touching [start, end] ranges. Does not change its input. */
export function mergeRanges(ranges) {
  const sorted = ranges.sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const range of sorted) {
    const last = out[out.length - 1];
    if (last && range[0] < last[1]) last[1] = range[1];
    else out.push(range);
  }
  return out;
}
`,
  "ranges.test.js": `import test from "node:test";
import assert from "node:assert/strict";
import { mergeRanges } from "./ranges.js";
test("merges overlap", () => assert.deepEqual(mergeRanges([[1, 3], [2, 6], [8, 10]]), [[1, 6], [8, 10]]));
test("merges touching", () => assert.deepEqual(mergeRanges([[1, 2], [2, 4]]), [[1, 4]]));
test("keeps the wider end", () => assert.deepEqual(mergeRanges([[1, 9], [2, 3]]), [[1, 9]]));
test("does not change the input", () => { const given = [[5, 6], [1, 2], [2, 3]]; mergeRanges(given); assert.deepEqual(given, [[5, 6], [1, 2], [2, 3]]); });
`,
};
const PROMPTS = {
  first: "Reply with exactly the word READY. Do not use any tools.",
  followUp: "Reply with exactly the word AGAIN. Do not use any tools.",
  prose: "Without using any tools, explain in about 400 words how a hash map handles collisions. Plain paragraphs only.",
  coding: "The tests in ranges.test.js fail because ranges.js has bugs. Read both files, fix ranges.js only, then run `node --test` once to confirm. Reply with one short sentence when it passes.",
};

const summary = (turn) => ({
  status: turn.status, error: turn.error, firstMs: turn.first && turn.first - turn.sent, firstTextMs: turn.firstText && turn.firstText - turn.sent, totalMs: turn.ended - turn.sent,
  streamMs: turn.firstText && turn.chunks.at(-1)[0] - turn.firstText, chunks: turn.chunks.length, chars: turn.text.length, tools: turn.tools, approvals: turn.approvals, usage: turn.usage,
});

async function finished(turn, ms = 180_000) {
  const timer = setTimeout(() => turn.end("timeout"), ms);
  await turn.done;
  clearTimeout(timer);
  return turn;
}

async function live(setup, reps, save) {
  const rows = [], samples = {}, sampler = new Sampler();
  const sides = {};
  for (const name of ["ce-ade", "paseo"]) {
    sides[name] = new RUNTIMES[name](join(setup.run, name), environment({}), setup);
    await sides[name].start();
    samples[name] = [];
  }
  try {
    for (let rep = 0; rep < reps; rep++) {
      // The order swaps every time, so a slow minute at the provider does not favor one side.
      for (const name of rep % 2 ? ["paseo", "ce-ade"] : ["ce-ade", "paseo"]) {
        const side = sides[name], cwd = repo(join(setup.run, "repos"), TASK_FILES), chat = side.open(cwd);
        const before = await sampler.tree(side.pid);
        for (const [work, prompt] of Object.entries(PROMPTS)) {
          const turn = await finished(side.turn(chat, prompt));
          const row = { rep, runtime: name, work, ...summary(turn) };
          if (work === "first") row.correct = /^\W*READY\W*$/.test(turn.text.trim());
          if (work === "followUp") row.correct = /^\W*AGAIN\W*$/.test(turn.text.trim());
          if (work === "prose") row.correct = turn.text.split(/\s+/).length > 200;
          if (work === "coding") {
            const test = spawnSync(process.execPath, ["--test"], { cwd, encoding: "utf8", windowsHide: true });
            row.correct = test.status === 0 && readFileSync(join(cwd, "ranges.test.js"), "utf8") === TASK_FILES["ranges.test.js"];
          }
          rows.push(row);
          console.log(JSON.stringify(row));
        }
        const after = await sampler.tree(side.pid);
        samples[name].push({ rep, before, after });
        save({ rows, samples });
      }
    }
  } finally { await Promise.allSettled(Object.values(sides).map((side) => side.stop())); sampler.stop(); }
  return { rows, samples };
}

/** How long each chunk took from the mock API to the client. */
function delivery(turn, mock) {
  const delays = [];
  let chunk = 0;
  for (const [index, sent] of mock.sent.entries()) {
    const at = turn.text.indexOf(`<${index}>`);
    if (at < 0) continue;
    while (chunk < turn.chunks.length && turn.chunks[chunk][1] <= at) chunk++;
    if (turn.chunks[chunk]) delays.push(turn.chunks[chunk][0] - sent);
  }
  return delays;
}

async function replay(setup, turns, save) {
  const mock = await startMock(), sampler = new Sampler(), result = {};
  const homes = { claude: join(setup.run, "claude-home"), codex: join(setup.run, "codex-home") };
  Object.values(homes).forEach((home) => mkdirSync(home, { recursive: true }));
  writeFileSync(join(homes.codex, "config.toml"), `model_provider = "mock"\n[model_providers.mock]\nname = "mock"\nbase_url = "http://127.0.0.1:${mock.port}/v1"\nwire_api = "responses"\n`);
  const env = environment({ ANTHROPIC_BASE_URL: `http://127.0.0.1:${mock.port}`, ANTHROPIC_AUTH_TOKEN: "mock", CLAUDE_CONFIG_DIR: homes.claude, CODEX_HOME: homes.codex, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" });
  // `environment` drops every CLAUDE_CODE_ variable, so put this one back.
  env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1";
  const bench = async (side, chat, chunks, gap) => {
    const id = randomUUID().replaceAll("-", "");
    const turn = await finished(side.turn(chat, `BENCH id=${id} chunks=${chunks} gap=${gap}`), 60_000);
    const { turn: api, extras } = await mock.take(id);
    if (turn.status !== "ok" || !api) throw Error(`${side.name}: ${turn.status} ${turn.error ?? ""} api=${Boolean(api)}`);
    const delays = delivery(turn, api);
    return { ...summary(turn), toApiMs: api.arrived - turn.sent, afterApiMs: turn.ended - api.ended, seen: delays.length, chunksSent: chunks, delays, requestBytes: api.bytes, model: api.model, effort: api.effort, extras };
  };
  try {
    for (const name of setup.runtimes) {
      const side = new RUNTIMES[name](join(setup.run, name), env, setup), out = result[name] = { cold: [], warm: [], paced: [], burst: [], cancel: [], memory: {} };
      out.startMs = await side.start();
      const opened = now();
      const tree = async (label) => { console.log(name, label, Math.round(now() - opened)); if (name !== "direct") out.memory[label] = await sampler.tree(side.pid); };
      try {
        await delay(1500);
        await tree("idle");
        const open = () => side.open(repo(join(setup.run, "repos")));
        // The first chat also fills caches inside the CLI's new home, so it is not counted.
        const main = open();
        await bench(side, main, 5, 0);
        await tree("oneChat");
        const cpu = out.memory.oneChat;
        for (let i = 0; i < turns; i++) out.warm.push(await bench(side, main, 5, 0));
        await tree("afterWarm");
        for (let i = 0; i < 3; i++) out.paced.push(await bench(side, main, 200, 10));
        await tree("beforeBurst");
        for (let i = 0; i < 5; i++) out.burst.push(await bench(side, main, 3000, 0));
        await tree("afterBurst");
        if (cpu) out.warmCpu = { all: (out.memory.afterWarm.cpuMs - cpu.cpuMs) / turns, own: (out.memory.afterWarm.ownCpuMs - cpu.ownCpuMs) / turns };
        if (cpu) out.burstCpu = { all: (out.memory.afterBurst.cpuMs - out.memory.beforeBurst.cpuMs) / 5, own: (out.memory.afterBurst.ownCpuMs - out.memory.beforeBurst.ownCpuMs) / 5 };
        for (let i = 0; i < 5; i++) {
          const id = randomUUID().replaceAll("-", "");
          const turn = side.turn(main, `BENCH id=${id} chunks=2000 gap=10`);
          while (turn.chunks.length < 20 && !turn.ended) await delay(5);
          const asked = now();
          await side.cancel(main);
          await finished(turn, 20_000);
          out.cancel.push({ status: turn.status, ms: turn.ended - asked });
        }
        const others = [];
        out.failures = [];
        while (others.length < 5) {
          const chat = open();
          // A chat that fails to open is a result too. It is counted, and another takes its place.
          try { out.cold.push(await bench(side, chat, 5, 0)); } catch (error) { out.failures.push(error.message); if (out.failures.length > 4) throw error; continue; }
          others.push(chat);
          if (others.length === 3) await tree("fourChats");
        }
        await tree("sixChats");
        const began = now();
        out.together = await Promise.all([main, ...others].map((chat) => bench(side, chat, 300, 5)));
        out.togetherMs = now() - began;
        await tree("afterTogether");
      } catch (error) { out.error = String(error?.stack ?? error); console.error(out.error); }
      finally { await side.stop(); }
      save(result);
      console.log(name, "done");
    }
  } finally { sampler.stop(); await mock.stop(); }
  return result;
}

async function start(setup, reps, save) {
  const sampler = new Sampler(), rows = [];
  for (let rep = 0; rep < reps; rep++) {
    for (const name of rep % 2 ? ["paseo", "ce-ade"] : ["ce-ade", "paseo"]) {
      const side = new RUNTIMES[name](join(setup.run, `${name}-${rep}`), environment({}), setup);
      const readyMs = await side.start();
      const row = { rep, runtime: name, readyMs };
      await delay(2000);
      const early = await sampler.tree(side.pid), at = now();
      // Idle work shows only over a longer wait. Two repetitions are enough for that.
      await delay(rep < 2 ? 10_000 : 500);
      const late = await sampler.tree(side.pid);
      Object.assign(row, { idle: late, idleCpuPercent: rep < 2 ? (late.cpuMs - early.cpuMs) / (now() - at) * 100 : undefined, startCpuMs: early.cpuMs });
      const leaving = now();
      await side.stop();
      row.stopMs = now() - leaving;
      rows.push(row);
      save(rows);
      console.log(name, Math.round(readyMs), "ms", Math.round(late.privMB), "MB");
    }
  }
  sampler.stop();
  return rows;
}

// ---------- Report ----------

export function quantile(list, q) {
  const sorted = [...list].filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const at = (sorted.length - 1) * q, low = Math.floor(at);
  return sorted[low] + (sorted[Math.min(low + 1, sorted.length - 1)] - sorted[low]) * (at - low);
}

async function main() {
  const args = process.argv.slice(2);
  const option = (name, fallback) => args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback;
  const probe = args[0], provider = option("provider", "claude"), local = process.env.LOCALAPPDATA;
  const work = resolve(option("work", join(tmpdir(), "ce-ade-bench")));
  const found = (name) => spawnSync("where.exe", [name], { encoding: "utf8" }).stdout.split(/\r?\n/)[0];
  const setup = {
    provider, model: option("model", { claude: "claude-haiku-5-5", codex: "gpt-6-luna" }[provider]), effort: option("effort", "low"),
    ceAde: resolve(option("ce-ade", join(local, "ce-ade", "ce-ade.exe"))), paseo: resolve(option("paseo", join(local, "com.ce.ade", "paseo", "sdk-0.22.4"))),
    paseoApp: option("paseo-app") === "npm" ? null : resolve(option("paseo-app", join(local, "Programs", "paseo", "Paseo.exe"))),
    codex: option("codex"), claude: found("claude.exe"), runtimes: option("runtimes", "ce-ade,paseo,direct").split(","),
  };
  mkdirSync(join(work, "results"), { recursive: true });
  setup.run = mkdtempSync(join(work, `${probe}-${provider}-`));
  if (!existsSync(setup.ceAde) || !existsSync(setup.paseo)) throw Error("Pass --ce-ade <ce-ade.exe> and --paseo <folder with @getpaseo/cli>.");
  if (setup.runtimes.includes("direct") && provider === "codex" && probe === "replay" && !setup.codex) throw Error("Pass --codex <codex.exe> to measure the bare CLI.");
  // Windows locks a running program. ce-ade also runs its daemon from a copy, so an update is never blocked.
  const copy = join(setup.run, "ce-ade.exe");
  copyFileSync(setup.ceAde, copy);
  setup.ceAde = copy;
  const began = new Date().toISOString(), file = join(work, "results", `${probe}-${provider}-${Date.now()}.json`);
  const save = (data) => writeFileSync(file, JSON.stringify({ probe, began, ended: new Date().toISOString(), setup, data }));
  const probes = { live: () => live(setup, +option("reps", 6), save), replay: () => replay(setup, +option("turns", 15), save), start: () => start(setup, +option("reps", 7), save) };
  if (!probes[probe]) throw Error("Use live, replay or start.");
  save(await probes[probe]());
  console.log(file);
}

if (!isMainThread && process.argv[2] === "mock") mockApi();
else if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) { await main(); process.exit(0); }
