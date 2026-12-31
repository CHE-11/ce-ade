#!/usr/bin/env node
// A dependency-free Node 24 host for ce-ade's native daemon. Only local CLI
// commands can choose projects, issue invitations or change the trust list.
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { connect, createServer } from "node:net";
import { homedir, hostname } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

// Resolve the same two extensionless imports as the desktop bundler.
const source = new URL("../companion/src/lib/relay.ts", import.meta.url);
const hook = registerHooks({
  resolve(name, context, next) {
    return next(context.parentURL === source.href && ["./web-push", "./protocol"].includes(name) ? name + ".ts" : name, context);
  },
});
export const { relayClient } = await import(source.href);
hook.deregister();

const digest = value => createHash("sha256").update(value).digest("hex");
const secret = () => randomBytes(32).toString("base64url");
const deviceId = key => digest(key).slice(0, 16);
const windows = process.platform === "win32";
const binary = windows ? "ce-ade.exe" : "ce-ade";
const scriptDir = dirname(fileURLToPath(import.meta.url));

function read(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

function save(file, value) {
  const temporary = file + "." + randomUUID();
  writeFileSync(temporary, JSON.stringify(value), { mode: 0o600, flag: "wx" });
  renameSync(temporary, file);
}

function privateDirectory(path) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const info = statSync(path);
  if (!windows && (info.uid !== process.getuid() || (info.mode & 0o077))) {
    throw Error("Use a private state directory owned by this user with mode 0700.");
  }
}

export async function identity(directory) {
  privateDirectory(directory);
  const file = join(directory, "identity.json");
  const { subtle } = crypto;
  const sign = { name: "ECDSA", namedCurve: "P-256" };
  const box = { name: "ECDH", namedCurve: "P-256" };
  if (!existsSync(file)) {
    const signing = await subtle.generateKey(sign, true, ["sign", "verify"]);
    const encryption = await subtle.generateKey(box, true, ["deriveKey"]);
    const pair = {
      sign: await subtle.exportKey("jwk", signing.privateKey),
      box: await subtle.exportKey("jwk", encryption.privateKey),
      publicKey: Buffer.from(await subtle.exportKey("spki", signing.publicKey)).toString("base64"),
      key: Buffer.from(await subtle.exportKey("raw", encryption.publicKey)).toString("base64"),
    };
    writeFileSync(file, JSON.stringify(pair), { mode: 0o600, flag: "wx" });
  }
  const pair = read(file);
  return {
    id: digest(Buffer.from(pair.publicKey, "base64")), publicKey: pair.publicKey, key: pair.key,
    sign: await subtle.importKey("jwk", pair.sign, sign, false, ["sign"]),
    box: await subtle.importKey("jwk", pair.box, box, false, ["deriveKey"]),
  };
}

// A change to the shared roots, profile, relay or edit grant needs a fresh invitation.
export function access(directory, origin, self, scope, now = Date.now) {
  const file = join(directory, "devices.json");
  const grant = digest(JSON.stringify([origin, self.id, scope.home, scope.projects, scope.edit]));
  let devices = existsSync(file) ? read(file) : [];
  let invitation;
  const known = key => devices.some(d => d.key === key && d.grant === grant);
  function replace(next) {
    save(file, next);
    devices = next;
  }
  return {
    known,
    list: () => devices.map(d => ({ id: deviceId(d.key), name: d.name, authorized: known(d.key) })),
    invite() {
      const token = secret();
      invitation = { token, expires: now() + 300_000 };
      return "ce-ade-v1." + Buffer.from(JSON.stringify([origin, self.id, self.key, token])).toString("base64url");
    },
    accept(computer, token) {
      if (!invitation || invitation.expires <= now() || !/^[\w-]{43}$/.test(token)
        || !timingSafeEqual(Buffer.from(token), Buffer.from(invitation.token))) return false;
      invitation = undefined;
      const remaining = devices.filter(d => d.key !== computer.key);
      if (remaining.length >= 24) return false;
      replace([...remaining, { key: computer.key, name: computer.name.replace(/[\x00-\x1f\x7f-\x9f]/g, ""), grant }]);
      return true;
    },
    revoke(id) {
      if (id !== "all" && !devices.some(d => deviceId(d.key) === id)) throw Error("Unknown device ID.");
      invitation = undefined;
      replace(devices.filter(d => id !== "all" && deviceId(d.key) !== id));
    },
  };
}

function native({ exe, projects, edit, env = process.env }, changed, lost) {
  const child = spawn(exe, ["--daemon-stdio"], {
    windowsHide: true, stdio: ["pipe", "pipe", "inherit"], env: { ...env, CE_ADE_HEADLESS: "1" },
  });
  const calls = new Map();
  let serial = 0;
  const ready = Promise.withResolvers();
  const timeout = setTimeout(() => {
    ready.reject(Error("No response from --daemon-stdio. Check that --exe points to a current ce-ade build."));
    child.stdin.end();
    child.stdout.destroy();
    child.unref();
  }, 45_000);
  const ended = () => {
    const error = Error("The native daemon disconnected. Check the executable and restart the host.");
    ready.reject(error);
    for (const call of calls.values()) call.reject(error);
    calls.clear();
    lost();
  };
  child.on("error", ended);
  child.on("exit", ended);
  child.stdin.on("error", ended);
  createInterface({ input: child.stdout }).on("line", line => {
    let frame;
    try { frame = JSON.parse(line); } catch { return ended(); }
    if (frame.ready) ready.resolve(frame);
    else if (frame.changed) changed(frame);
    else {
      const call = calls.get(frame.id);
      calls.delete(frame.id);
      if (frame.error) call?.reject(Error(frame.error));
      else call?.resolve(frame.result);
    }
  });
  child.stdin.write(JSON.stringify({ projects, edit }) + "\n");
  return {
    ready: ready.promise.finally(() => clearTimeout(timeout)),
    close: () => child.stdin.end(),
    request(request) {
      if (calls.size >= 32 || child.stdin.destroyed) throw Error("Server busy. Try again.");
      const line = JSON.stringify({ id: ++serial, request });
      if (Buffer.byteLength(line) > 384 * 1024) throw Error("Request too large.");
      const reply = Promise.withResolvers();
      calls.set(serial, reply);
      child.stdin.write(line + "\n");
      return reply.promise;
    },
  };
}

// The admin socket never listens on TCP. A private, random session key is
// required even on Windows, where the pipe name may be visible to other users.
async function admin(directory, command) {
  const key = secret();
  const address = windows ? "\\\\.\\pipe\\ce-ade-" + randomUUID() : join(directory, randomUUID() + ".sock");
  const server = createServer(socket => {
    socket.setTimeout(4000, () => socket.destroy()).on("error", () => socket.destroy());
    let line = "";
    socket.setEncoding("utf8").on("data", data => {
      line += data;
      if (line.length > 300) return socket.destroy();
      if (!line.includes("\n")) return;
      socket.removeAllListeners("data");
      try {
        const [auth, action, id] = JSON.parse(line);
        if (auth !== key) return socket.destroy();
        socket.end(JSON.stringify({ result: command(action, id) }));
      } catch (error) { socket.end(JSON.stringify({ error: error.message })); }
    });
  });
  server.listen(address);
  await once(server, "listening");
  return {
    publish: () => save(join(directory, "session.json"), { address, key }),
    close: () => server.close(),
  };
}

export async function control(directory, action, id) {
  const { address, key } = read(join(directory, "session.json"));
  const socket = connect(address);
  socket.setTimeout(5000, () => socket.destroy(Error("Daemon did not answer.")));
  socket.write(JSON.stringify([key, action, id]) + "\n");
  let data = "";
  socket.setEncoding("utf8");
  for await (const part of socket) data += part;
  const reply = JSON.parse(data);
  if (reply.error) throw Error(reply.error);
  return reply.result;
}

export async function serve(options, development) {
  const { directory, origin, name } = options;
  // Never put the server's private keys inside an agent's working directory.
  const roots = options.projects.map(path => {
    try { return realpathSync(path); } catch { throw Error("Cannot open shared project: " + path); }
  });
  privateDirectory(directory);
  for (const root of roots) {
    const path = relative(root, realpathSync(directory));
    if (!isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep)) {
      throw Error("Keep --state outside all shared projects.");
    }
  }
  if (existsSync(join(directory, "session.json"))) {
    const active = await control(directory, "devices").catch(error => {
      if (!["ECONNREFUSED", "ENOENT"].includes(error.code)) throw error;
    });
    if (active) throw Error("This host is already running. Use the token command to pair another computer.");
  }
  const self = await identity(directory);
  const links = new Set();
  const pending = new Map();
  let timer, relay, server, stopped = false;
  const done = Promise.withResolvers();
  const send = (link, packet) => link.send(packet, () => links.has(link) && trust.known(link.key))
    .catch(() => link.close());
  function changed(frame) {
    if (!links.size) return;
    const prior = pending.get(frame.changed);
    pending.set(frame.changed, { ...frame, list: frame.list || !!prior?.list, history: frame.history || !!prior?.history });
    timer ??= setTimeout(() => {
      timer = undefined;
      const changes = [...pending.values()];
      pending.clear();
      for (const link of links) void send(link, { changes });
    }, 150);
  }
  function stop(lost = false) {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    relay?.stopRelay();
    server?.close();
    bridge.close();
    done.resolve(lost);
  }
  const bridge = native(options, changed, () => stop(true));
  let trust;
  try {
    const scope = await bridge.ready;
    trust = access(directory, origin, self, scope);
  } catch (error) {
    stop();
    throw error;
  }
  let lastStatus;
  const computers = {
    known: trust.known,
    paired() { throw Error("Use a daemon invitation."); },
    open(link) { links.add(link); },
    closed(link) { links.delete(link); },
    async receive(link, packet) {
      const id = packet?.id;
      if (!links.has(link) || !trust.known(link.key) || !Number.isSafeInteger(id)) return;
      try {
        const result = await bridge.request(packet.request);
        if (packet.request?.op === "create") changed({ changed: result.chat, list: true, history: true });
        await send(link, { id, result });
      } catch (error) { await send(link, { id, error: error.message }); }
    },
  };
  relay = relayClient({
    origin, self, name, phones: [], computers, acceptDaemon: trust.accept, development,
    update() {
      const { status, ready, hostingRejected } = relay.state;
      if (status === lastStatus) return;
      lastStatus = status;
      if (hostingRejected) {
        console.error("Register this host ID in COMPANION_DESKTOP_IDS and rerun serve:", self.id);
        stop(true);
      } else if (ready) {
        // A rejected parallel launch must never replace the live admin connection.
        try { server.publish(); } catch (error) {
          console.error("Cannot save the host session:", error.message);
          return stop(true);
        }
        console.log("Daemon ready. Run the token command in another terminal to pair a computer.");
      } else if (status === "Desktop already connected.") {
        console.error("This host is already connected.");
        stop(true);
      } else console.log(status);
    },
  });
  try {
    server = await admin(directory, (action, id) => {
      if (action === "devices") return trust.list();
      if (action === "revoke") {
        trust.revoke(id);
        for (const link of links) if (!trust.known(link.key)) link.close();
        return "Access revoked.";
      }
      if (action !== "token") throw Error("Unknown command.");
      if (!relay.state.ready) throw Error("Wait for the daemon to connect to the relay.");
      return trust.invite();
    });
    relay.start();
  } catch (error) {
    stop();
    throw error;
  }
  return { stop, done: done.promise, status: () => relay.state };
}

const help = [
  "Usage: ce-ade daemon <command> [options]  (Node.js 24)",
  "  id                                     Print the public relay registration ID",
  "  serve --relay https://HOST --project PATH [--project PATH ...] [--edit] [--exe PATH] [--name LABEL]",
  "  token                                  Print a one-use invitation valid for five minutes",
  "  devices                                List paired computers",
  "  revoke DEVICE_ID|all                   Disconnect and forget devices, cancel pending token",
  "Use --state PATH on every command for a separate host identity. Ctrl+C ends remote access.",
].join("\n");

export async function main(args, executable) {
  const { values, positionals: [action, id, ...rest] } = parseArgs({
    args, allowPositionals: true, options: {
      state: { type: "string" }, relay: { type: "string" }, project: { type: "string", multiple: true },
      exe: { type: "string" }, name: { type: "string" }, edit: { type: "boolean" }, help: { type: "boolean", short: "h" },
    },
  });
  const directory = resolve(values.state || join(homedir(), ".ce-ade-remote"));
  if (values.help || !action || action === "help") return console.log(help);
  if (rest.length || (action === "revoke" ? !id : id)) throw Error(help);
  if (action === "id") return console.log((await identity(directory)).id);
  if (["token", "devices", "revoke"].includes(action)) {
    const result = await control(directory, action, id);
    if (action === "devices") console.table(result);
    else console.log(result);
    return;
  }
  if (action !== "serve" || !values.relay || !values.project?.length) throw Error(help);
  const origin = new URL(values.relay).origin;
  if (!origin.startsWith("https://") || ![origin, origin + "/"].includes(values.relay)) throw Error("Use a dedicated HTTPS relay origin.");
  const exe = values.exe || process.env.CE_ADE_BIN || executable || [
    join(scriptDir, binary), join(scriptDir, "../src-tauri/target/release", binary), join(scriptDir, "../src-tauri/target/debug", binary),
  ].find(existsSync);
  if (!exe || !existsSync(exe)) throw Error("Point --exe at the ce-ade executable on this server.");
  const host = await serve({
    directory, exe: resolve(exe), origin, name: (values.name || hostname()).slice(0, 40),
    projects: values.project.map(path => resolve(path)), edit: !!values.edit,
  });
  process.once("SIGINT", () => host.stop());
  process.once("SIGTERM", () => host.stop());
  if (await host.done) throw Error("The remote host stopped.");
}

export async function runCli(args, executable) {
  try {
    await main(args, executable);
  } catch (error) {
    console.error(["ECONNREFUSED", "ENOENT"].includes(error.code) ? "Start the daemon with serve first. Run ce-ade daemon --help for usage." : error.message);
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runCli(process.argv.slice(2));
}
