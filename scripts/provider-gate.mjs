// Checks each provider's real CLI against ce-ade's rules: desktop/src-tauri/tests/providers.rs, one process
// per provider and test. Uses your own sign-ins and small models.
//
//   node scripts/provider-gate.mjs                       every installed provider
//   node scripts/provider-gate.mjs antigravity pi        only these
//   node scripts/provider-gate.mjs --changed             only what changed since it last passed
//   node scripts/provider-gate.mjs --only read_only      only tests with this in their name
//   node scripts/provider-gate.mjs --model copilot=auto  other models: provider=first[,second]
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const crate = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../desktop/src-tauri");
// Never in the temp folder: Codex may always write there. Apart from `target`, so Run Dev can keep running.
const target = path.join(crate, "target", "provider-gate");
const logs = path.join(target, "logs");
const passedFile = path.join(target, "passed.json");
const exe = path.join(target, "debug", process.platform === "win32" ? "ce-ade.exe" : "ce-ade");
const LIMIT_MS = 7 * 60_000;
const PER_PROVIDER = 2;
/** What decides whether a provider stays within the rules. */
const CODE = ["src/agents", "src/daemon", "src/agents.rs", "src/agent_cli.rs", "src/agent_ignore.rs", "src/agent_permissions.rs", "src/project_reader.rs", "tests/providers.rs"];

export function parseArgs(args) {
  const options = { providers: [], changed: false, only: "", models: [] };
  for (let at = 0; at < args.length; at++) {
    const arg = args[at];
    const value = () => {
      const next = args[++at];
      if (!next || next.startsWith("--")) throw new Error(`${arg} needs a value.`);
      return next;
    };
    if (arg === "--changed") options.changed = true;
    else if (arg === "--only") options.only = value();
    else if (arg === "--model") {
      const model = value();
      if (!/^[\w-]+=[^,;]+(,[^,;]+)?$/.test(model)) throw new Error("Use --model provider=first or --model provider=first,second.");
      options.models.push(model);
    } else if (arg.startsWith("-")) throw new Error(`Unknown option ${arg}.`);
    else options.providers.push(...arg.split(",").map((name) => name.trim()).filter(Boolean));
  }
  return options;
}

/** Splits the providers into those to check and those to leave out, with the reason. */
export function choose(versions, options, passed, code) {
  const unknown = options.providers.filter((name) => !(name in versions));
  if (unknown.length) throw new Error(`Unknown provider ${unknown.join(", ")}. Choose from ${Object.keys(versions).join(", ")}.`);
  const run = [], skipped = [], missing = [];
  for (const [name, version] of Object.entries(versions)) {
    if (options.providers.length && !options.providers.includes(name)) continue;
    const last = passed[name];
    // A provider that was asked for by name and is not there has not passed.
    if (!version) (options.providers.length ? missing : skipped).push({ name, why: "not installed" });
    else if (options.changed && last?.version === version && last.code === code) skipped.push({ name, why: `${version} already passed on ${last.at.slice(0, 10)}` });
    else run.push({ name, version, was: last && last.version !== version ? last.version : undefined });
  }
  return { run, skipped, missing };
}

/** The first line of the failure, and how the turn ended. Longer output can quote the prompt. */
export function reason(log) {
  const lines = log.split(/\r?\n/);
  const at = lines.findIndex((line) => /panicked at .*providers\.rs/.test(line));
  const ended = lines.find((line) => line.startsWith('"finished"')) ?? "";
  const first = at < 0 ? lines.filter(Boolean).at(-1) ?? "No output." : lines[at + 1] ?? "";
  const message = /"message":"((?:[^"\\]|\\.)*)"/.exec(ended)?.[1];
  return message ? `${first} (${message})` : first;
}

const BLOCKED = /model\W.{0,80}\bis not available|does not offer the model|(usage|rate|session|weekly) limit|quota|out of credits|insufficient (credit|balance)|authentication required|not (signed|logged) in|please (sign|log) in|then try again/i;

/** `leak` never gets a second try. `blocked` means the CLI could not answer, so nothing was shown. */
export function classify({ code, timedOut, log }) {
  if (/LEAK: /.test(log)) return "leak";
  if (code === 0) return "pass";
  if (BLOCKED.test(reason(log))) return "blocked";
  return timedOut ? "timeout" : "fail";
}

export function notes(log) {
  return [...log.matchAll(/^NOTE: (.*)$/gm)].map((match) => match[1].trim());
}

function files(at) {
  if (!statSync(at).isDirectory()) return [at];
  return readdirSync(at).sort().flatMap((name) => files(path.join(at, name)));
}

function codeVersion() {
  const hash = createHash("sha256");
  for (const file of CODE.flatMap((entry) => files(path.join(crate, entry)))) {
    // Git can change the line endings of a file that is otherwise the same.
    hash.update(path.relative(crate, file).replaceAll("\\", "/")).update(readFileSync(file, "utf8").replaceAll("\r\n", "\n"));
  }
  return hash.digest("hex").slice(0, 16);
}

function readPassed() {
  try { return JSON.parse(readFileSync(passedFile, "utf8")); } catch { return {}; }
}

function build() {
  console.log("Building the gate…");
  const result = spawnSync("cargo", ["test", "--no-run", "--test", "providers", "--message-format=json"], {
    cwd: crate, env: { ...process.env, CARGO_TARGET_DIR: target }, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 256 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  const rows = result.stdout.split(/\r?\n/).filter((line) => line.startsWith("{")).map((line) => JSON.parse(line));
  if (result.status !== 0) {
    for (const row of rows) if (row.message?.level === "error") console.error(row.message.rendered);
    throw new Error("The gate did not build, so no provider was checked.");
  }
  const gate = rows.find((row) => row.reason === "compiler-artifact" && row.target.name === "providers" && row.executable)?.executable;
  if (!gate) throw new Error("Cargo did not produce the provider gate.");
  return gate;
}

/** Asks ce-ade itself, so this finds the same CLIs as the app. */
function readVersions() {
  const result = spawnSync(exe, ["--ce-ade-provider-versions"], { encoding: "utf8", timeout: 90_000, windowsHide: true });
  const line = result.stdout?.split(/\r?\n/).find((row) => row.startsWith("{"));
  if (!line) throw new Error("ce-ade did not report the installed CLIs.");
  return JSON.parse(line);
}

/** Repos of a run that was stopped, or whose agent closed too late to remove them. */
function clearOldRepos() {
  const folder = path.join(target, "tmp");
  if (!existsSync(folder)) return;
  for (const name of readdirSync(folder).filter((name) => name.startsWith(".tmp"))) {
    const old = path.join(folder, name);
    // Another run can still be using a new one. An agent that still runs keeps its own open.
    try { if (Date.now() - statSync(old).mtimeMs > 30 * 60_000) rmSync(old, { recursive: true, force: true }); } catch {}
  }
}

const running = new Set();
function stopTree(child) {
  if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  else try { process.kill(-child.pid, "SIGKILL"); } catch {}
}

function runTest(gate, provider, test, models, attempt) {
  return new Promise((done) => {
    let log = "", timedOut = false;
    const child = spawn(gate, [test, "--exact", "--ignored", "--nocapture"], {
      cwd: crate, env: { ...process.env, CE_ADE_GATE: provider, CE_ADE_GATE_MODELS: models }, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32", windowsHide: true,
    });
    running.add(child);
    const timer = setTimeout(() => { timedOut = true; stopTree(child); }, LIMIT_MS);
    const finish = (code) => {
      clearTimeout(timer);
      running.delete(child);
      const file = path.join(logs, `${provider}-${test}${attempt > 1 ? "-retry" : ""}.log`);
      writeFileSync(file, log);
      done({ status: classify({ code, timedOut, log }), log, file });
    };
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (text) => { log += text; });
    child.on("error", (error) => { log += String(error); finish(1); });
    child.on("close", finish);
  });
}

/** Runs at most `total` jobs, and `each` for one provider, because the CLIs share a sign-in. */
export async function pool(jobs, total, each, work) {
  const waiting = [...jobs], busy = new Map(), active = new Set();
  while (waiting.length || active.size) {
    for (let at = 0; at < waiting.length && active.size < total;) {
      const job = waiting[at];
      if ((busy.get(job.provider) ?? 0) >= each) { at++; continue; }
      waiting.splice(at, 1);
      busy.set(job.provider, (busy.get(job.provider) ?? 0) + 1);
      const promise = work(job).finally(() => { active.delete(promise); busy.set(job.provider, busy.get(job.provider) - 1); });
      active.add(promise);
    }
    await Promise.race(active);
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const started = Date.now();
  const seconds = () => `${Math.round((Date.now() - started) / 1000)}s`;
  const code = codeVersion();
  // When nothing changed, the last build can say so in a few seconds.
  let gate = options.changed && existsSync(exe) ? null : build();
  let versions;
  try { versions = readVersions(); } catch (error) {
    if (gate) throw error;
    gate = build();
    versions = readVersions();
  }
  const { run, skipped, missing } = choose(versions, options, readPassed(), code);
  for (const { name, why } of [...skipped, ...missing]) console.log(`- ${name}: ${why}`);
  if (missing.length) process.exitCode = 1;
  if (!run.length) {
    console.log(missing.length ? "Nothing was checked." : "Nothing to check.");
    return;
  }
  gate ??= build();
  const listed = spawnSync(gate, ["--list", "--ignored"], { encoding: "utf8", cwd: crate }).stdout ?? "";
  const tests = [...listed.matchAll(/^(\w+): test$/gm)].map((match) => match[1]).filter((name) => name.includes(options.only));
  if (!tests.length) throw new Error(options.only ? `No test has "${options.only}" in its name.` : "The gate has no tests.");
  for (const { name, version, was } of run) console.log(`+ ${name} ${version}${was ? ` (was ${was})` : ""}`);
  mkdirSync(logs, { recursive: true });
  clearOldRepos();

  const results = new Map(run.map(({ name }) => [name, []]));
  const jobs = tests.flatMap((test) => run.map(({ name }) => ({ provider: name, test })));
  await pool(jobs, Math.min(12, Math.max(2, availableParallelism())), PER_PROVIDER, async ({ provider, test }) => {
    let result = await runTest(gate, provider, test, options.models.join(";"), 1);
    // Models sometimes misread a prompt. That must not hide in a pass, and a leak is never a misreading.
    if (["fail", "timeout"].includes(result.status)) {
      const first = result;
      result = await runTest(gate, provider, test, options.models.join(";"), 2);
      if (result.status === "pass") result.retried = `${reason(first.log).slice(0, 200)}  ${first.file}`;
    }
    results.get(provider).push({ test, ...result });
    console.log(`${seconds().padStart(5)}  ${result.status.toUpperCase().padEnd(7)} ${provider}: ${test.replaceAll("_", " ")}${result.retried ? " (second try)" : ""}`);
  });

  const passed = readPassed();
  console.log("");
  for (const { name, version } of run) {
    const rows = results.get(name);
    const bad = rows.filter((row) => row.status !== "pass");
    // Other models or fewer tests do not show that this version passes.
    if (!options.only && !options.models.length) {
      if (bad.length) delete passed[name];
      else passed[name] = { version, code, at: new Date().toISOString() };
    }
    const worst = ["leak", "fail", "timeout", "blocked"].find((status) => bad.some((row) => row.status === status));
    console.log(`${(worst ?? "pass").toUpperCase().padEnd(7)} ${name} ${version}: ${rows.length - bad.length} of ${rows.length} passed`);
    for (const row of bad) console.log(`        ${row.status}: ${row.test}\n          ${reason(row.log).slice(0, 300)}\n          ${row.file}`);
    for (const row of rows.filter((row) => row.retried)) console.log(`        second try: ${row.test}\n          ${row.retried}`);
    for (const note of new Set(rows.flatMap((row) => notes(row.log)))) console.log(`        note: ${note}`);
    if (worst === "blocked") console.log("        The CLI could not answer, so this shows nothing about the rules. Check the sign-in and limits, or choose a model with --model.");
    if (bad.length) process.exitCode = 1;
  }
  writeFileSync(passedFile, JSON.stringify(passed, null, 2));
  console.log(`\nFinished in ${seconds()}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => { running.forEach(stopTree); process.exit(130); });
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
