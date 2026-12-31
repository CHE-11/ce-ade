import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { watch, watchFile, unwatchFile } from "node:fs";
import { copyFile, mkdir, readFile, stat, utimes } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkouts } from "./dev-pair-checkouts.mjs";
import { pairRuntime } from "./dev-pair-runtime.mjs";
import { options, roles, startPairServer } from "./dev-pair-server.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const native = join(root, "src-tauri"), target = join(native, "target");
const folder = join(target, "dev-pair"), frontend = join(root, "frontend");
const filename = process.platform === "win32" ? "ce-ade.exe" : "ce-ade";
const binary = join(target, "debug", filename);
const config = options(process.argv.slice(2), process.env.CE_ADE_PAIR_ORIGIN);
const keys = {}, children = new Map(), watchers = [];
const projects = {};
let hub, vite, cargo, stopping = false, debounce, deadline, scenarioDeadline, program;
let pending = Promise.resolve();

async function usingDev() {
  try {
    const endpoint = JSON.parse(await readFile(join(target, "ce-ade-dev.json"), "utf8"));
    if (endpoint.port !== 1422 || !endpoint.token) return false;
    const response = await fetch("http://127.0.0.1:1422/feedback", {
      headers: { Authorization: "Bearer " + endpoint.token }, redirect: "error", signal: AbortSignal.timeout(3000),
    });
    await response.body?.cancel();
    return response.ok;
  } catch (error) {
    if (error.code === "ENOENT" || ["ECONNREFUSED", "ECONNRESET"].includes(error.cause?.code)
        || error.name === "TimeoutError" || error instanceof SyntaxError) return false;
    throw error;
  }
}

async function stop(role) {
  const child = children.get(role);
  if (!child) return;
  children.delete(role);
  delete keys[role];
  if (child.exitCode === null && child.signalCode === null) {
    const exited = once(child, "exit");
    child.kill();
    await exited;
  }
}

async function shutdown(code) {
  if (stopping) return;
  stopping = true;
  clearTimeout(deadline);
  clearTimeout(scenarioDeadline);
  clearTimeout(debounce);
  unwatchFile(binary);
  for (const watcher of watchers) watcher.close();
  cargo?.kill();
  hub?.close();
  await Promise.all(roles.map(stop));
  await vite?.close();
  process.exitCode = code;
}
function fail(error) {
  console.error("Run Dev Pair:", error.code === "EADDRINUSE"
    ? "A required port is in use. Run only one pair at a time and check the existing dev task."
    : error.message);
  void shutdown(1);
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => void shutdown(0));

function launch(role) {
  if (stopping) return;
  keys[role] = randomBytes(32).toString("hex");
  const child = spawn(program, ["--", projects[role].project], {
    cwd: native, stdio: ["pipe", "inherit", "inherit"],
    env: { ...process.env, CE_ADE_DEV_HIDDEN: "0", CE_ADE_DEV_PAIR: role, CE_ADE_PAIR_PIPE: "1" },
  });
  children.set(role, child);
  child.on("error", fail);
  child.stdin.on("error", fail);
  child.stdin.end(keys[role]);
  console.log("Starting dev", role, child.pid, projects[role].project);
  child.on("exit", code => {
    if (children.get(role) !== child) return;
    children.delete(role);
    delete keys[role];
    console.log("Closed", role, code);
    if (!children.size || deadline) void shutdown(code || (deadline ? 1 : 0));
  });
}

async function build() {
  cargo = spawn("cargo", ["build", "--bin", "ce-ade"], { cwd: native, stdio: "inherit", windowsHide: true });
  const [code] = await once(cargo, "exit");
  cargo = undefined;
  if (code !== 0) throw Error("Native build failed. Check Cargo output.");
}

async function reload() {
  if (stopping) return;
  // The Tauri CLI owns rebuilds when sharing Run Dev. Keep Windows from locking
  // Cargo's output by running both children from one separate copy.
  const source = await stat(binary);
  const copy = join(folder, filename);
  await Promise.all(roles.map(stop));
  if (stopping) return;
  await copyFile(binary, copy);
  await utimes(copy, source.atime, source.mtime);
  program = copy;
  clearTimeout(deadline);
  deadline = setTimeout(() => fail(Error("Both native desktops must register within 90 seconds.")), 90000);
  for (const role of roles) launch(role);
}

function schedule(rebuild) {
  clearTimeout(debounce);
  debounce = setTimeout(() => {
    pending = pending.then(async () => {
      if (stopping) return;
      if (rebuild) {
        try { await build(); } catch (error) { console.error(error.message); return; }
      }
      await reload();
    }).catch(fail);
  }, 600);
}

async function start() {
  hub = await startPairServer({
    config, keys, folders: projects,
    restart(role) {
      pending = pending.then(async () => { await stop(role); launch(role); }).catch(fail);
    },
    ready(event) {
      if (event === "windows") {
        clearTimeout(deadline);
        deadline = undefined;
        console.log("Dev pair ready (" + (config.local ? "local" : "hosted") + " relay)");
      } else if (event === "paired") console.log("Both desktops confirmed the encrypted link.");
      else if (event === "scenario") {
        console.log("Scenario passed: disconnected and reconnected both desktops.");
        void shutdown(0);
      }
    },
  });
  await mkdir(folder, { recursive: true });
  const fixtures = process.env.CE_ADE_PAIR_ROOT || join(folder, "workspaces");
  Object.assign(projects, await checkouts(resolve(fixtures)));
  vite = await pairRuntime({
    connected: async () => {
      if (stopping) return true;
      return usingDev();
    },
    create: async () => {
      const require = createRequire(join(frontend, "package.json"));
      const { createServer } = await import(pathToFileURL(require.resolve("vite")).href);
      return createServer({ root: frontend, configFile: join(frontend, "vite.config.ts") });
    },
    onWait: () => console.log("Waiting for the existing native debug app to finish rebuilding…"),
  });
  if (stopping) { await vite?.close(); return; }
  if (!vite) {
    console.log("Sharing Vite and native rebuilds with the existing debug run.");
    watchFile(binary, { interval: 750 }, (next, prev) => {
      if (next.size && next.mtimeMs !== prev.mtimeMs) schedule(false);
    });
  } else {
    await build();
    watchers.push(watch(join(native, "src"), { recursive: true }, (_, name) => {
      if (name?.endsWith(".rs")) schedule(true);
    }));
    for (const file of ["Cargo.toml", "Cargo.lock", "build.rs", "tauri.conf.json"]) {
      watchers.push(watch(join(native, file), () => schedule(true)));
    }
  }
  if (config.scenario) {
    scenarioDeadline = setTimeout(() => fail(Error("Reconnect test timed out. Check saved pairing and device permissions.")), 120000);
  }
  await reload();
}
start().catch(fail);
