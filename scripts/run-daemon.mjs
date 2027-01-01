import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const crate = path.join(root, "desktop", "src-tauri");
const START_WAIT_MS = 20_000;

function daemonHome() {
  if (process.platform === "win32") {
    const base = process.env.LOCALAPPDATA || path.join(homedir(), "AppData", "Local");
    return path.join(base, "ce-ade-dev", "state-dev", "daemon");
  }
  return path.join(homedir(), ".ce-ade-dev", "state-dev", "daemon");
}

function debugExe() {
  const name = process.platform === "win32" ? "ce-ade.exe" : "ce-ade";
  const target = process.env.CARGO_TARGET_DIR
    ? path.resolve(crate, process.env.CARGO_TARGET_DIR)
    : path.join(crate, "target");
  return path.join(target, "debug", name);
}

function packageVersion() {
  const text = readFileSync(path.join(crate, "Cargo.toml"), "utf8");
  const match = text.match(/^version\s*=\s*"([^"]+)"/m);
  if (!match) throw new Error("Could not read the crate version from desktop/src-tauri/Cargo.toml.");
  return match[1];
}

// Match desktop/src-tauri/src/daemon/launch.rs so the debug window treats this as the same build.
function buildId(exe) {
  const meta = statSync(exe);
  const changed = Number.isFinite(meta.mtimeMs) ? Math.trunc(meta.mtimeMs) : 0;
  return `${packageVersion()}-${meta.size.toString(16)}-${changed.toString(16)}`;
}

function install(home, exe, build) {
  const folder = path.join(home, "bin", build);
  const target = path.join(folder, path.basename(exe));
  if (!existsSync(target)) {
    mkdirSync(folder, { recursive: true });
    const temp = path.join(folder, `${randomUUID()}.tmp`);
    copyFileSync(exe, temp);
    try {
      renameSync(temp, target);
    } catch (error) {
      try { unlinkSync(temp); } catch {}
      if (!existsSync(target)) throw error;
    }
  }
  return target;
}

function readHello(home) {
  try {
    return JSON.parse(readFileSync(path.join(home, "daemon.json"), "utf8"));
  } catch {
    return null;
  }
}

function alive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function daemonError(home) {
  try {
    return readFileSync(path.join(home, "daemon-error.txt"), "utf8").trim();
  } catch {
    return "";
  }
}

async function waitUntilReady(home, pid, child) {
  const end = Date.now() + START_WAIT_MS;
  while (Date.now() < end) {
    const hello = readHello(home);
    if (hello?.pid === pid && alive(pid)) return hello;
    if (child.exitCode !== null) {
      const existing = readHello(home);
      if (existing && alive(existing.pid)) return existing;
      throw new Error(daemonError(home) || `The daemon exited before it was ready (code ${child.exitCode}).`);
    }
    await sleep(50);
  }
  throw new Error("The daemon did not become ready.");
}

function waitForPid(pid) {
  return new Promise((resolve) => {
    const timer = setInterval(() => {
      if (!alive(pid)) {
        clearInterval(timer);
        resolve(0);
      }
    }, 250);
  });
}

const home = path.resolve(daemonHome());
mkdirSync(home, { recursive: true });

const built = spawnSync("cargo", ["build"], {
  cwd: crate,
  stdio: "inherit",
});
if (built.error) throw built.error;
if (built.status !== 0) process.exit(built.status ?? 1);

const exe = debugExe();
if (!existsSync(exe)) throw new Error(`Could not find ${exe}.`);

const existing = readHello(home);
if (existing && alive(existing.pid)) {
  console.log(`Daemon ready pid=${existing.pid} home=${home}`);
  process.exit(await waitForPid(existing.pid));
}

const program = install(home, exe, buildId(exe));
const child = spawn(program, ["--daemon", "--daemon-home", home], {
  cwd: home,
  stdio: "inherit",
  windowsHide: true,
});
if (!child.pid) throw new Error("Could not start the daemon.");

const stop = () => {
  if (child.exitCode === null) child.kill();
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

const hello = await waitUntilReady(home, child.pid, child);
console.log(`Daemon ready pid=${hello.pid} home=${home}`);

if (hello.pid !== child.pid) {
  process.exit(await waitForPid(hello.pid));
}

const code = await new Promise((resolve) => {
  if (child.exitCode !== null) resolve(child.exitCode);
  else child.on("exit", (exitCode) => resolve(exitCode ?? 1));
});
process.exit(code ?? 1);
