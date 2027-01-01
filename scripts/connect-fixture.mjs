// Real daemons in disposable profiles, connected through the production relay on this computer.
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { connect as dial } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { pairing } from "../companion/server/pairing.mjs";

const windows = process.platform === "win32";
export const target = fileURLToPath(new URL("../src-tauri/target/", import.meta.url));
export const exe = join(target, "debug", windows ? "ce-ade.exe" : "ce-ade");
export const relayKey = "test-only-enrollment-key-with-enough-characters";

export async function until(probe, wait = 15_000) {
  const end = Date.now() + wait;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > end) throw Error("Timed out waiting for " + probe);
    await sleep(40);
  }
}

export async function startRelay(port = 0) {
  const hub = pairing([], relayKey);
  const server = createServer();
  server.on("upgrade", (request, socket, head) => hub.handleUpgrade(request, socket, head, client => hub.emit("connection", client, request)));
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  return {
    origin, port: server.address().port,
    /** Cuts every connection, as a restarted relay would. */
    drop() { for (const socket of hub.clients) socket.terminate(); },
    close() {
      for (const socket of hub.clients) socket.terminate();
      hub.close();
      server.close();
    },
  };
}

/** The development profile below `root`, as the native `state_folder` finds it. */
export function profile(root) {
  const env = { ...process.env, HOME: root, USERPROFILE: root, LOCALAPPDATA: root, CE_ADE_REMOTE_TEST: "1", CE_ADE_HEADLESS: "1" };
  delete env.CE_ADE_DEV_PAIR;
  delete env.CE_ADE_DAEMON_FAKE;
  const state = join(root, windows ? "ce-ade-dev" : ".ce-ade-dev", "state-dev");
  return { env, state, home: join(state, "daemon") };
}

/** The same local connection that a window uses. */
export async function control(home) {
  const id = createHash("sha256").update(home.toLowerCase()).digest("hex").slice(0, 24);
  const socket = dial(windows ? "\\\\.\\pipe\\ce-ade-control-" + id : join(home, "control.sock"));
  await once(socket, "connect");
  const calls = new Map();
  const lost = () => {
    for (const { reject } of calls.values()) reject(Error("The daemon stopped."));
    calls.clear();
  };
  socket.on("close", lost).on("error", lost);
  createInterface({ input: socket }).on("line", line => {
    const { id, error, result } = JSON.parse(line);
    const call = calls.get(id);
    calls.delete(id);
    if (error) call?.reject(Error(error));
    else call?.resolve(result);
  });
  const call = message => new Promise((resolve, reject) => {
    if (socket.destroyed) return reject(Error("The daemon stopped."));
    const id = randomUUID().slice(0, 8);
    const key = Number.parseInt(id, 16);
    calls.set(key, { resolve, reject });
    socket.write(JSON.stringify({ ...message, id: key }) + "\n");
  });
  await call({ op: "hello", protocol: 1 });
  return { call, close: () => socket.destroy(), request: request => call({ op: "connect", request }) };
}

export async function startDaemon(root) {
  const { env, home, state } = profile(root);
  mkdirSync(home, { recursive: true });
  const child = spawn(exe, ["--daemon", "--daemon-home", home], { env, windowsHide: true, stdio: "ignore" });
  const ended = once(child, "exit");
  const window = await until(async () => {
    if (child.exitCode !== null) throw Error("The daemon did not start. Build src-tauri first.");
    return control(home).catch(() => null);
  }, 25_000);
  const view = () => window.request({ action: "state" });
  return {
    ...window, view, home, state, env,
    async configure(values) {
      await window.request({ action: "configure", ...values });
      return until(async () => {
        const now = await view();
        return !["connecting", "offline"].includes(now.status) && now;
      });
    },
    async invite(access = "edit") {
      await window.request({ action: "pair", access });
      return until(async () => (await view()).invite);
    },
    async stop() {
      await window.call({ op: "shutdown", force: true }).catch(() => {});
      window.close();
      await Promise.race([ended, sleep(10_000).then(() => child.kill())]);
    },
  };
}
