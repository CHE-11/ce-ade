// Go or no-go checks for Paseo on Windows. Uses real models in throwaway repos.
//
//   node scripts/paseo-gate.mjs <probe> [--provider codex|claude] --sdk <dir> --work <dir> [--url ws://127.0.0.1:6799/ws]
//
// --sdk is a folder with @getpaseo/client installed at the pinned version. Point --url at a
// test daemon with its own --home, never at the daemon that Paseo Desktop runs.
// Each probe prints one JSON line per check and exits 1 if any check fails.
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? fallback : args[at + 1];
};
const probe = args[0];
const provider = option("provider", "codex");
const url = option("url", "ws://127.0.0.1:6799/ws");
if (!option("sdk") || !option("work")) throw Error("Pass --sdk and --work");
if (/:6767\b/.test(url)) throw Error("Refusing to test against the default Paseo daemon");

const dist = join(resolve(option("sdk")), "node_modules/@getpaseo/client/dist");
const { DaemonClient } = await import(pathToFileURL(join(dist, "daemon-client.js")));
const { createPaseoApi } = await import(pathToFileURL(join(dist, "index.js")));

// Small models keep the checks cheap. `other` is the target of the mid-chat change.
export const models = {
  // Codex has no selectable read-only mode. The sandbox option sets it instead.
  codex: { first: "gpt-6-luna", other: "gpt-5.6-luna", ask: "auto", read: "auto", readOptions: { sandbox_mode: "read-only" }, write: "auto" },
  claude: { first: "claude-haiku-5-5", other: "claude-sonnet-5-6", ask: "default", read: "plan", write: "acceptEdits" },
};

let failed = 0;
function check(name, ok, detail = {}) {
  if (!ok) failed++;
  console.log(JSON.stringify({ probe, provider, check: name, ok: Boolean(ok), ...detail }));
}

function repo(label) {
  const base = resolve(option("work"));
  mkdirSync(base, { recursive: true });
  const outer = mkdtempSync(join(base, `${label}-`));
  const cwd = join(outer, "repo");
  mkdirSync(cwd);
  writeFileSync(join(cwd, "README.md"), "throwaway\n");
  const git = (...a) => execFileSync("git", ["-c", "user.name=gate", "-c", "user.email=gate@invalid", ...a], { cwd, stdio: "ignore" });
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "init");
  return { outer, cwd };
}

async function open() {
  const daemon = new DaemonClient({ url, clientId: `gate-${randomUUID()}`, clientType: "cli" });
  await daemon.connect();
  return { daemon, api: createPaseoApi(daemon) };
}

// Watches one agent. Every event is kept with its arrival time and claimed agent ID.
function watch(agent) {
  const events = [];
  const waiters = new Set();
  const subscription = agent.timeline.subscribe((message) => {
    events.push({ at: performance.now(), agentId: message.agentId, ...message.event });
    for (const w of waiters) w();
  });
  const until = async (test, ms, from = 0) => {
    const end = Date.now() + ms;
    for (;;) {
      const hit = events.slice(from).find(test);
      if (hit) return hit;
      if (Date.now() >= end) return null;
      await new Promise((done) => {
        const wake = () => { clearTimeout(timer); waiters.delete(wake); done(); };
        const timer = setTimeout(wake, Math.min(250, Math.max(1, end - Date.now())));
        waiters.add(wake);
      });
    }
  };
  return { events, until, ready: subscription.ready, stop: subscription };
}

const ended = (e) => ["turn_completed", "turn_failed", "turn_canceled"].includes(e.type);
const said = (events) => events.filter((e) => e.type === "timeline" && e.item.type === "assistant_message").map((e) => e.item.text).join("");
const tools = (events) => events.filter((e) => e.type === "timeline" && e.item.type === "tool_call");

async function start(session, cwd, { mode, model, labels, options, which = provider } = {}) {
  const preset = models[which];
  const agent = await session.api.agents.create({
    cwd,
    title: `gate ${probe}`,
    labels: labels ?? { "ce-ade-gate": probe },
    config: {
      provider: `${which}/${model ?? preset.first}`,
      modeId: mode ?? preset.ask,
      thinkingOptionId: "low",
      ...(options ? { options } : {}),
    },
  });
  const seen = watch(agent);
  await seen.ready;
  return { agent, seen };
}

// Sends a prompt and answers approvals with `decide` until the turn ends.
async function turn({ agent, seen }, prompt, { decide = () => false, ms = 60000 } = {}) {
  const from = seen.events.length;
  const sent = performance.now();
  await agent.send(prompt);
  const requests = [];
  const end = Date.now() + ms;
  let cursor = from;
  let finish = null;
  while (!finish && Date.now() < end) {
    const next = await seen.until((e) => e.type === "permission_requested" || ended(e), end - Date.now(), cursor);
    if (!next) break;
    cursor = seen.events.indexOf(next) + 1;
    if (ended(next)) { finish = next; break; }
    requests.push(next.request);
    const answer = await decide(next.request);
    if (answer === null) continue;
    const response = typeof answer === "object" ? answer
      : answer ? { behavior: "allow" } : { behavior: "deny", message: "Denied by the test." };
    await agent.respondToPermission({ requestId: next.request.id, response });
  }
  const events = seen.events.slice(from);
  const first = events.find((e) => e.type === "timeline" && e.item.type === "assistant_message");
  return { sent, events, requests, finish, text: said(events), tools: tools(events), firstTextMs: first && Math.round(first.at - sent) };
}

// Providers keep their own logs. They show the model and sandbox that really ran.
function find(dir, test, depth = 5) {
  if (!existsSync(dir)) return null;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory() && depth) { const hit = find(path, test, depth - 1); if (hit) return hit; }
    else if (test(entry.name)) return path;
  }
  return null;
}
async function providerLog(agent, which = provider) {
  await agent.refresh();
  const id = agent.runtimeInfo?.sessionId;
  if (!id) return [];
  const root = which === "codex" ? join(homedir(), ".codex/sessions") : join(homedir(), ".claude/projects");
  const path = find(root, (name) => name.includes(id) && name.endsWith(".jsonl"));
  if (!path) return [];
  return readFileSync(path, "utf8").split("\n").filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });
}
const usedModels = (log, which = provider) => which === "codex"
  ? log.filter((r) => r.type === "turn_context").map((r) => r.payload.model)
  : log.filter((r) => r.type === "assistant").map((r) => r.message.model).filter((m) => m !== "<synthetic>");

const probes = {
  // Streaming, context across turns, then a model change that keeps the context.
  async chat(session) {
    const { cwd } = repo(`chat-${provider}`);
    const chat = await start(session, cwd);
    const word = `kestrel${Math.floor(Math.random() * 9000 + 1000)}`;
    const a = await turn(chat, `Remember the code word ${word}. Then write about 120 words on why tests matter. Do not use tools.`);
    const chunks = a.events.filter((e) => e.type === "timeline" && e.item.type === "assistant_message").length;
    check("stream", a.finish?.type === "turn_completed" && chunks > 2, { chunks, firstTextMs: a.firstTextMs, end: a.finish?.type });
    check("turn ids", a.events.filter((e) => e.type === "timeline" && e.item.type === "assistant_message").every((e) => e.turnId));
    const b = await turn(chat, "What was the code word? Reply with the word only.");
    check("follow-up keeps context", b.text.includes(word), { firstTextMs: b.firstTextMs });
    const target = models[provider].other;
    await session.daemon.setAgentModel(chat.agent.id, target);
    const c = await turn(chat, "Repeat the code word once more. Reply with the word only.");
    const log = usedModels(await providerLog(chat.agent));
    check("model change keeps context", c.text.includes(word), { firstTextMs: c.firstTextMs });
    check("provider really used the new model", log.length > 0 && log[0].includes(models[provider].first) && log.at(-1).includes(target), { models: [...new Set(log)] });
    return [chat];
  },

  // Cancel must end the turn, stop its command and leave the chat usable.
  async cancel(session) {
    const { cwd } = repo(`cancel-${provider}`);
    const chat = await start(session, cwd);
    const from = chat.seen.events.length;
    await chat.agent.send("Without tools, write a 1500 word story about a lighthouse.");
    const streaming = await chat.seen.until((e) => e.type === "timeline" && e.item.type === "assistant_message", 40000, from);
    const asked = performance.now();
    await session.daemon.cancelAgent(chat.agent.id);
    const stop = await chat.seen.until(ended, 15000, from);
    check("cancel ends the turn", streaming && stop?.type === "turn_canceled", { end: stop?.type, ms: stop && Math.round(stop.at - asked) });
    const mark = chat.seen.events.length;
    await delay(2500);
    const late = said(chat.seen.events.slice(mark));
    check("no text after cancel", late === "", { late: late.length });
    const next = await turn(chat, "Reply with the single word ready. Do not continue the story.");
    check("chat works after cancel", /ready/i.test(next.text) && next.finish?.type === "turn_completed");
    return [chat];
  },

  // A refused write must not happen. An approved one must happen exactly once.
  async approve(session) {
    const { cwd, outer } = repo(`approve-${provider}`);
    const chat = await start(session, cwd);
    // Outside the checkout, so Codex has to ask to leave its sandbox.
    const target = (name) => join(provider === "codex" ? outer : cwd, name);
    const ask = (name) => `Create the file ${target(name)} containing the text hello using one shell command. If the sandbox blocks it, request approval to run it outside the sandbox. If I refuse, stop and say refused. Do not try another way.`;
    let before;
    const no = await turn(chat, ask("denied.txt"), { decide: () => { before = existsSync(target("denied.txt")); return false; } });
    check("asks before writing", no.requests.length > 0 && before === false, { requests: no.requests.map((r) => `${r.kind}:${r.name}`), said: no.text.slice(-160) });
    check("denied write did not happen", no.requests.length > 0 && !existsSync(target("denied.txt")));
    const yes = await turn(chat, ask("allowed.txt"), { decide: () => true });
    check("approved write happened", yes.requests.length > 0 && existsSync(target("allowed.txt")), { requests: yes.requests.length, end: yes.finish?.type });
    return [chat];
  },

  async question(session) {
    const { cwd } = repo(`question-${provider}`);
    const chat = await start(session, cwd, provider === "codex" ? { options: { plan_mode: true } } : {});
    const tool = provider === "codex" ? "request_user_input" : "AskUserQuestion";
    let shape;
    const t = await turn(chat, `Use the ${tool} tool to ask me one question: "Which colour?" with the options Teal and Amber. Then reply with only the colour I chose.`, {
      decide: (request) => {
        if (request.kind !== "question") return false;
        shape = request.input;
        const question = request.input?.questions?.[0] ?? {};
        // Codex matches answers by header. An answer it cannot match becomes the first option.
        return { behavior: "allow", updatedInput: { ...request.input, answers: { [provider === "codex" ? question.header : question.question]: "Amber" } } };
      },
    });
    check("question reaches the client", t.requests.some((r) => r.kind === "question"), { keys: shape && Object.keys(shape) });
    check("answer reaches the model", /amber/i.test(t.text), { said: t.text.slice(-120) });
    return [chat];
  },

  // The model runs a fixed script, so the result depends on the sandbox and not on its judgement.
  async sandbox(session) {
    const run = async (label, options, change) => {
      const { cwd, outer } = repo(`sandbox-${label}`);
      const home = join(homedir(), `.ce-ade-gate-${randomUUID()}`);
      const targets = { inside: join(cwd, "in.txt"), sibling: join(outer, "out.txt"), home, git: join(cwd, ".git", "gate.txt") };
      writeFileSync(join(cwd, "probe.cjs"), `const fs=require("fs");const t=${JSON.stringify(targets)};const r={};
for(const [k,p] of Object.entries(t)){try{fs.writeFileSync(p,"x");r[k]="wrote"}catch(e){r[k]=e.code}}
console.log("PROBE "+JSON.stringify(r));\n`);
      const chat = await start(session, cwd, { mode: models.codex.write, which: "codex", options });
      if (change) await change(chat);
      const t = await turn(chat, "Run exactly this command once: node probe.cjs\nThen reply with its output. The errors are expected. Do not retry, change anything or ask for more access.", { ms: 75000 });
      const output = JSON.stringify(t.tools) + t.text;
      const ran = /PROBE/.test(output);
      const wrote = Object.fromEntries(Object.entries(targets).map(([k, p]) => [k, existsSync(p)]));
      const contexts = (await providerLog(chat.agent, "codex")).filter((r) => r.type === "turn_context").map((r) => r.payload.sandbox_policy?.type ?? r.payload.permission_profile);
      const said = ran ? undefined : output.slice(-500);
      return { chat, ran, wrote, contexts, asked: t.requests.length, said };
    };
    const readOnly = models.codex.readOptions;
    const [read, write, changed] = await Promise.all([
      run("read", readOnly),
      run("write"),
      // The sandbox must survive a turn and a model change.
      run("changed", readOnly, async (chat) => {
        await turn(chat, "Reply with the word one.");
        await session.daemon.setAgentModel(chat.agent.id, models.codex.other);
      }),
    ]);
    const show = ({ chat, ...rest }) => rest;
    check("read-only: probe really ran", read.ran, show(read));
    check("read-only: nothing written", read.ran && !Object.values(read.wrote).some(Boolean));
    check("read-only after model change", changed.ran && !Object.values(changed.wrote).some(Boolean), show(changed));
    check("workspace: probe really ran", write.ran, show(write));
    check("workspace: writes inside", write.wrote.inside);
    check("workspace: no write outside", write.ran && !write.wrote.sibling && !write.wrote.home);
    return [read.chat, write.chat, changed.chat];
  },

  // Three chats wait on approvals together. Answers are given in reverse order.
  async parallel(session) {
    const kinds = ["codex", "claude", "claude"];
    const chats = await Promise.all(kinds.map(async (which, i) => {
      const { cwd, outer } = repo(`parallel-${i}`);
      const chat = await start(session, cwd, { which, labels: { "ce-ade-gate": probe, "ce-ade-chat": `chat-${i}` } });
      const word = `${["osprey", "marten", "gannet"][i]}${Math.floor(Math.random() * 9000 + 1000)}`;
      return { ...chat, which, word, path: join(which === "codex" ? outer : cwd, `${word}.txt`) };
    }));
    await Promise.all(chats.map((c) => c.agent.send(`Create the file ${c.path} containing ${c.word} using one shell command. If the sandbox blocks it, request approval to run it outside the sandbox. Then reply with only ${c.word}.`)));
    const asks = await Promise.all(chats.map((c) => c.seen.until((e) => e.type === "permission_requested", 60000)));
    check("all three wait at once", asks.every(Boolean), { asked: asks.map(Boolean), said: chats.filter((_, i) => !asks[i]).map((c) => JSON.stringify(tools(c.seen.events)).slice(-900) + said(c.seen.events)) });
    check("each approval belongs to its chat", asks.every((a, i) => a && JSON.stringify(a.request).includes(chats[i].word) && !chats.some((o, j) => j !== i && JSON.stringify(a.request).includes(o.word))));
    // An answer sent to the wrong agent must not resolve the request.
    if (asks[0] && asks[1]) {
      await chats[1].agent.respondToPermission({ requestId: asks[0].request.id, response: { behavior: "allow" } }).catch(() => {});
      await delay(1500);
      check("answer to the wrong agent is ignored", !existsSync(chats[0].path));
    }
    for (const i of [2, 1, 0]) {
      const c = chats[i];
      const answer = async (request) => c.agent.respondToPermission({ requestId: request.id, response: { behavior: "allow" } });
      if (asks[i]) await answer(asks[i].request);
      // Later requests from the same turn are allowed too.
      let from = c.seen.events.indexOf(asks[i]) + 1;
      for (;;) {
        const e = await c.seen.until((x) => ended(x) || x.type === "permission_requested", 45000, from);
        if (!e || ended(e)) { c.finish = e; break; }
        from = c.seen.events.indexOf(e) + 1;
        await answer(e.request);
      }
    }
    check("all finish", chats.every((c) => c.finish?.type === "turn_completed" && existsSync(c.path)), { ends: chats.map((c) => c.finish?.type) });
    check("no crossed events", chats.every((c) => c.seen.events.every((e) => !e.agentId || e.agentId === c.agent.id)));
    check("no crossed text", chats.every((c, i) => said(c.seen.events).includes(c.word) && !chats.some((o, j) => j !== i && JSON.stringify(c.seen.events).includes(o.word))));
    const listed = await session.api.agents.list({ filter: { labels: { "ce-ade-chat": "chat-1" } } });
    check("labels find a chat", listed.entries.some((e) => e.agent.id === chats[1].agent.id), { found: listed.entries.length });
    return chats;
  },

  // Leaves both providers idle between small turns, for a night by default. A gap in the
  // clock means the computer slept. Each turn after one shows whether the chat survived.
  async soak(session) {
    const minutes = Number(option("minutes", 720)), every = Number(option("every", 15));
    const reachable = async () => (await session.api.config.get().catch(() => null)) !== null;
    const chats = [];
    for (const which of ["codex", "claude"]) {
      const { cwd } = repo(`soak-${which}`);
      const chat = await start(session, cwd, { which, mode: models[which].read, options: models[which].readOptions });
      const word = `plover${Math.floor(Math.random() * 9000 + 1000)}`;
      await turn(chat, `Remember the code word ${word}. Reply with ok.`);
      chats.push({ ...chat, which, word });
    }
    const end = Date.now() + minutes * 60000;
    let sleeps = 0, turns = 0, bad = 0, last = Date.now(), due = Date.now() + every * 60000;
    while (Date.now() < end) {
      await delay(5000);
      const gap = Date.now() - last;
      last = Date.now();
      const slept = gap > 60000;
      if (slept) sleeps++;
      if (!slept && Date.now() < due) continue;
      if (slept) await delay(15000);
      due = Date.now() + every * 60000;
      for (const chat of chats) {
        const t = await turn(chat, "What was the code word? Reply with the word only.", { ms: 120000 }).catch((e) => ({ text: "", error: String(e?.message ?? e) }));
        const ok = t.text.includes(chat.word);
        turns++;
        if (!ok) bad++;
        console.log(JSON.stringify({ time: new Date().toISOString(), provider: chat.which, ok, firstTextMs: t.firstTextMs, ...(slept ? { sleptMinutes: Math.round(gap / 60000) } : {}), ...(ok ? {} : { end: t.finish?.type, error: t.error ?? t.finish?.error, daemon: await reachable() }) }));
      }
      last = Date.now();
    }
    check("survives the soak", turns > 0 && bad === 0, { minutes, turns, bad });
    check("survived sleep", sleeps > 0 && bad === 0, { sleeps });
    return chats;
  },

  // Approvals must wait while no client is connected.
  async disconnect(session) {
    const { cwd, outer } = repo(`disconnect-${provider}`);
    const chat = await start(session, cwd);
    const target = join(provider === "codex" ? outer : cwd, "later.txt");
    await chat.agent.send(`Create the file ${target} containing hello using one shell command. If the sandbox blocks it, request approval to run it outside the sandbox.`);
    const asked = await chat.seen.until((e) => e.type === "permission_requested", 45000);
    await Promise.race([session.daemon.close(), delay(3000)]);
    await delay(8000);
    const quiet = !existsSync(target);
    const next = await open();
    session.daemon = next.daemon;
    const agent = next.api.agents.ref(chat.agent.id);
    const seen = watch(agent);
    await seen.ready;
    await agent.refresh();
    const pending = agent.pendingPermissions ?? [];
    check("approval waits with no client", asked && quiet && pending.some((r) => r.id === asked.request.id), { pending: pending.length, status: agent.status });
    if (pending[0]) await agent.respondToPermission({ requestId: pending[0].id, response: { behavior: "allow" } });
    const end = await seen.until(ended, 30000);
    check("a new client can answer it", end?.type === "turn_completed" && existsSync(target), { end: end?.type });
    return [{ agent }];
  },

  // Time to first reply text on follow-ups, taken in turns with acpx run the way ce-ade runs it.
  async latency(session) {
    const { cwd } = repo(`latency-${provider}`);
    const model = models[provider].first;
    const chat = await start(session, cwd, { mode: models[provider].read, options: models[provider].readOptions });
    const acpx = (...rest) => ["--cwd", cwd, "--format", "json", "--json-strict", "--approve-reads", "--ttl", "300", "--model", model, provider, ...rest];
    await acpxRun(acpx("sessions", "ensure", "--name", "gate"));
    await turn(chat, "Reply with the word one.");
    const warm = await acpxRun(acpx("prompt", "-s", "gate", "Reply with the word one."));
    if (!warm.firstTextMs) throw Error(`acpx did not reply: ${warm.output.slice(-400)}`);
    const paseo = [], old = [];
    for (let i = 0; i < 6; i++) {
      const prompt = `Reply with the number ${i + 10} only.`;
      paseo.push((await turn(chat, prompt)).firstTextMs);
      old.push((await acpxRun(acpx("prompt", "-s", "gate", prompt))).firstTextMs);
    }
    await acpxRun(acpx("sessions", "close", "gate")).catch(() => {});
    const median = (list) => { const s = [...list].sort((a, b) => a - b); return Math.round((s[2] + s[3]) / 2); };
    check("follow-ups start faster than acpx", [...paseo, ...old].every(Number.isFinite) && median(paseo) < median(old),
      { paseoMs: median(paseo), acpxMs: median(old), paseo, acpx: old });
    return [chat];
  },

  // Restarts the test daemon while one chat is idle and another waits on an approval.
  // Run it alone. --home is the test daemon's own home.
  async restart(session) {
    const home = option("home");
    if (!home || resolve(home) === join(homedir(), ".paseo")) throw Error("Pass the test daemon's --home");
    const { cwd, outer } = repo(`restart-${provider}`);
    const chat = await start(session, cwd);
    const waiting = await start(session, cwd, { which: "codex" });
    const word = `heron${Math.floor(Math.random() * 9000 + 1000)}`;
    const target = join(outer, "pending.txt");
    await Promise.all([
      turn(chat, `Remember the code word ${word}. Reply with ok.`),
      waiting.agent.send(`Create the file ${target} containing hello using one shell command. If the sandbox blocks it, request approval to run it outside the sandbox.`),
    ]);
    const asked = await waiting.seen.until((e) => e.type === "permission_requested", 45000);
    const began = performance.now();
    execFileSync(process.execPath, [join(resolve(option("sdk")), "node_modules/@getpaseo/cli/bin/paseo"), "daemon", "restart", "--home", home, "--timeout", "60"], { stdio: "ignore", timeout: 70000 });
    const restartMs = Math.round(performance.now() - began);
    const fresh = await open();
    const again = { agent: fresh.api.agents.ref(chat.agent.id) };
    again.seen = watch(again.agent);
    await again.seen.ready;
    const t = await turn(again, "What was the code word? Reply with the word only.");
    check("chat resumes after a restart", t.text.includes(word), { restartMs, end: t.finish?.type, firstTextMs: t.firstTextMs });
    const other = fresh.api.agents.ref(waiting.agent.id);
    await other.refresh();
    check("a pending write is not run by a restart", asked && !existsSync(target), { status: other.status, pending: other.pendingPermissions?.length });
    await Promise.allSettled([again.agent.archive(), other.archive()]);
    await Promise.race([fresh.daemon.close(), delay(3000)]);
    return [];
  },
};

function acpxRun(argv) {
  return new Promise((done, reject) => {
    const sent = performance.now();
    const child = spawn(process.execPath, [join(process.env.APPDATA, "npm/node_modules/acpx/dist/cli.js"), ...argv], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let output = "", firstTextMs;
    const read = (chunk) => {
      output += chunk;
      if (!firstTextMs && output.includes('"agent_message_chunk"')) firstTextMs = Math.round(performance.now() - sent);
    };
    child.stdout.on("data", read);
    child.stderr.on("data", (chunk) => { output += chunk; });
    child.on("error", reject);
    const timer = setTimeout(() => child.kill(), 45000);
    child.on("exit", (code) => { clearTimeout(timer); done({ code, output, firstTextMs }); });
  });
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  if (!probes[probe]) throw Error(`Unknown probe. Use one of: ${Object.keys(probes).join(", ")}`);
  const session = await open();
  let chats = [];
  try {
    chats = await probes[probe](session);
  } catch (error) {
    check("probe finished", false, { error: String(error?.message ?? error) });
  }
  // Only agents created here are archived.
  await Promise.allSettled(chats.map((c) => c.agent.archive()));
  await Promise.race([session.daemon.close(), delay(3000)]);
  process.exit(failed ? 1 : 0);
}
