import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { watch, watchFile, unwatchFile } from "node:fs";
import { copyFile, mkdir, readFile, stat, utimes } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { startRelay } from "./connect-fixture.mjs";
import { checkouts } from "./dev-pair-checkouts.mjs";
import { pairRuntime } from "./dev-pair-runtime.mjs";
import { checkReconnect, daemonOf, localOrigin, options, pairDesktops, roles } from "./dev-pair-connect.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const native = join(root, "desktop", "src-tauri"), target = join(native, "target");
const folder = join(target, "dev-pair"), frontend = join(root, "desktop", "frontend");
const filename = process.platform === "win32" ? "ce-ade.exe" : "ce-ade";
const binary = join(target, "debug", filename);
const config = options(process.argv.slice(2), process.env.CE_ADE_PAIR_ORIGIN);
const children = new Map(), watchers = [], projects = {};
// Keep the profile paths in sync with dev_pair::profile so saved pairings survive.
const profiles = { pilot: "ce-ade-dev-controller", host: "ce-ade-dev-agent" };
const desktops = Object.fromEntries(roles.map(role => [role, daemonOf(join(process.platform === "win32"
  ? join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), profiles[role])
  : join(homedir(), "." + profiles[role]), "state-dev", "daemon"))]));
const environment = role => ({ ...process.env, CE_ADE_DEV_HIDDEN: "0", CE_ADE_DEV_PAIR: role, CE_ADE_PAIR_PROJECT: projects[role].project });
let relay, vite, cargo, stopping = false, debounce, program;
let pending = Promise.resolve();

/** What a debug window last published, or nothing while it is not running. */
async function published(name, port, pid) {
  try {
    const endpoint = JSON.parse(await readFile(join(target, name + ".json"), "utf8"));
    if (endpoint.port !== port || !endpoint.token || (pid && endpoint.pid !== pid)) return false;
    const response = await fetch(`http://127.0.0.1:${port}/feedback`, {
      headers: { Authorization: "Bearer " + endpoint.token }, redirect: "error", signal: AbortSignal.timeout(3000),
    });
    return response.ok && { body: await response.json() };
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
  if (child.exitCode === null && child.signalCode === null) {
    const exited = once(child, "exit");
    child.kill();
    await exited;
  }
}

async function shutdown(code) {
  if (stopping) return;
  stopping = true;
  clearTimeout(debounce);
  unwatchFile(binary);
  for (const watcher of watchers) watcher.close();
  cargo?.kill();
  await Promise.all(roles.map(stop));
  // Without a relay nobody can reach the Host, so its daemon ends as the Pilot's does.
  if (relay) await desktops.host.request({ action: "configure", hosting: false }).catch(() => {});
  for (const desktop of Object.values(desktops)) desktop.close();
  relay?.close();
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
  const child = spawn(program, ["--", projects[role].project], {
    cwd: native, stdio: ["ignore", "inherit", "inherit"], env: environment(role),
  });
  children.set(role, child);
  child.on("error", fail);
  console.log("Starting dev", role, child.pid, projects[role].project);
  child.on("exit", code => {
    if (children.get(role) !== child) return;
    children.delete(role);
    console.log("Closed", role, code);
    if (!children.size) void shutdown(code || 0);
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
  // The command line starts each daemon the way a window does. The windows then find them paired.
  await Promise.all(roles.map(role => promisify(execFile)(program, ["daemon", "status"], {
    cwd: folder, env: environment(role), windowsHide: true, timeout: 60_000,
  })));
  // After a rebuild that replaced both daemons.
  for (const desktop of Object.values(desktops)) desktop.close();
  const outcome = await pairDesktops(desktops, { ...config, allow: relay?.allow, project: projects.host.project });
  for (const role of roles) launch(role);
  const end = Date.now() + 90_000;
  // A window can be open while its page is still loading.
  while (!(await Promise.all([["pilot", 1424], ["host", 1423]].map(async ([role, port]) =>
    (await published(profiles[role], port, children.get(role)?.pid))?.body?.workspace))).every(Boolean)) {
    if (stopping) return;
    if (children.size < roles.length) throw Error("A test desktop closed while it was starting.");
    if (Date.now() > end) throw Error("Both desktops must finish loading within 90 seconds.");
    await delay(500);
  }
  console.log("Dev pair ready (" + (config.local ? "local" : "hosted") + " relay)");
  console.log({ paired: "Paired the Pilot with the Host.", saved: "Reused the saved pairing.",
    manual: "Pair them in Connect. Choose Pair a device in the Host window." }[outcome]);
  if (!config.scenario) return;
  await checkReconnect(desktops, relay.drop);
  console.log("Scenario passed: both desktops returned to the relay and the Host's project.");
  await shutdown(0);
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
  if (config.local) relay = await startRelay(Number(new URL(localOrigin).port));
  await mkdir(folder, { recursive: true });
  const fixtures = process.env.CE_ADE_PAIR_ROOT || join(folder, "workspaces");
  Object.assign(projects, await checkouts(resolve(fixtures)));
  vite = await pairRuntime({
    connected: async () => {
      if (stopping) return true;
      return !!await published("ce-ade-dev", 1422);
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
  await reload();
}
start().catch(fail);
