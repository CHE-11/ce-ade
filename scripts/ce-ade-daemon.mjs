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
const { validSubscription } = await import("../companion/src/lib/web-push.ts");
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
    pushKey: Buffer.from(pair.publicKey, "base64").subarray(-65).toString("base64url"),
    sign: await subtle.importKey("jwk", pair.sign, sign, false, ["sign"]),
    box: await subtle.importKey("jwk", pair.box, box, false, ["deriveKey"]),
  };
}

// A change to the shared roots, profile, relay or edit grant needs a fresh invitation.
export function access(directory, origin, self, scope, now = Date.now) {
  const file = join(directory, "devices.json");
  // Preserve old, chat-only grants. Extra capabilities always require a new invitation.
  const rights = [origin, self.id, scope.home, scope.projects, scope.edit];
  if (scope.files && scope.files !== "none") rights.push(scope.files);
  if (scope.execution?.terminal || scope.execution?.tasks?.length) rights.push(scope.execution);
  if (scope.git && Object.values(scope.git).some(Boolean)) rights.push(scope.git);
  const grant = digest(JSON.stringify(rights));
  let devices = existsSync(file) ? read(file) : [];
  let invitation;
  // Bind new pairings to their exact permissions. Older hosts only recognize
  // the original digest, so a downgrade cannot turn a narrow grant into full access.
  const binding = policy => digest(JSON.stringify([grant, policy]));
  const device = key => devices.find(d => d.key === key && (d.policy === undefined
    ? d.grant === grant : scope.deviceAccess !== false && d.grant === binding(d.policy)));
  const known = key => !!device(key);
  function replace(next) {
    save(file, next);
    devices = next;
  }
  return {
    known, grant, device,
    subscribe(key, sub) {
      const peer = device(key);
      if (!peer?.policy?.allow.includes("agents")) throw Error("Agent access required for notifications.");
      if (sub !== null && !validSubscription(sub)) throw Error("Invalid notification subscription.");
      const subscription = sub ? { endpoint: sub.endpoint, keys: { auth: sub.keys.auth, p256dh: sub.keys.p256dh } } : undefined;
      if (JSON.stringify(subscription) === JSON.stringify(peer.subscription)) return;
      save(file, devices.map(d => d === peer ? { ...d, subscription } : d));
      peer.subscription = subscription;
    },
    subscribers(frame) {
      return devices.filter(d => d.subscription && d === device(d.key) && d.policy &&
        visibleBatch({ changes: [frame] }, d.policy).changes.length);
    },
    invitationPending: () => !!invitation && invitation.expires > now(),
    cancelInvitation: () => { invitation = undefined; },
    list: () => devices.map(d => ({ id: deviceId(d.key), name: d.name, authorized: known(d.key),
      access: d.policy ? d.policy.allow.join(", ") || "view" : "legacy", projects: d.policy?.projects.length,
      workspaces: d.policy?.workspaces.length })),
    invite(policy = { allow: [], projects: [], workspaces: [] }) {
      const token = secret();
      invitation = { token, expires: now() + 300_000, policy };
      return "ce-ade-v1." + Buffer.from(JSON.stringify([origin, self.id, self.key, token])).toString("base64url");
    },
    accept(computer, token) {
      if (!invitation || invitation.expires <= now() || !/^[\w-]{43}$/.test(token)
        || !timingSafeEqual(Buffer.from(token), Buffer.from(invitation.token))) return false;
      const { policy } = invitation;
      invitation = undefined;
      const remaining = devices.filter(d => d.key !== computer.key);
      if (remaining.length >= 24) return false;
      replace([...remaining, { key: computer.key, name: computer.name.replace(/[\x00-\x1f\x7f-\x9f]/g, ""),
        policy, grant: binding(policy) }]);
      return true;
    },
    revoke(id) {
      if (id !== "all" && !devices.some(d => deviceId(d.key) === id)) throw Error("Unknown device ID.");
      invitation = undefined;
      replace(devices.filter(d => id !== "all" && deviceId(d.key) !== id));
    },
  };
}

// Directory identity follows a rename on the same filesystem. The registry and
// receipts stay in the host profile, never in a portable project or app config.
function registeredProjects(directory, roots) {
  const file = join(directory, "projects.json");
  const registry = existsSync(file) ? read(file) : {};
  const projects = roots.map(path => {
    const info = statSync(path, { bigint: true });
    const key = digest(JSON.stringify([String(info.dev), String(info.ino), String(info.birthtimeNs),
      info.ino ? null : path]));
    return registry[key] ??= { project: randomUUID(), id: randomUUID() };
  });
  save(file, registry);
  return projects;
}

// A slow client may request one piece at a time. Between pieces the encrypted
// link remains available for decisions, chat updates and terminal control.
// This state belongs to a single authenticated link, never the whole device.
export function workspaceReplies() {
  const active = new Map();
  const size = 32 * 1024;
  function take(id, token, offset) {
    const row = active.get(id);
    if (!row || row.token !== token || row.offset !== offset || row.expires < Date.now())
      throw Error("Transfer expired. Refresh the workspace.");
    const text = row.text.slice(offset, offset + size);
    row.offset += text.length;
    const more = row.offset < row.text.length;
    if (!more) active.delete(id);
    return { id, part: { token, offset, text, more } };
  }
  return {
    take,
    start(id, result) {
      const text = JSON.stringify(result);
      if (!text || text.length <= size) return { id, result };
      for (const [key, row] of active) if (row.expires < Date.now()) active.delete(key);
      if (text.length > 1024 * 1024) throw Error("Response too large. Narrow the request.");
      if (active.size >= 4 || active.has(id)) throw Error("Host busy. Retry the file request.");
      const token = randomUUID();
      active.set(id, { token, offset: 0, text, expires: Date.now() + 25000 });
      return take(id, token, 0);
    },
  };
}

// Reserve before dispatch. A crash between the side effect and its receipt
// leaves an explicit unknown result. Never run that operation a second time.
export function operations(directory) {
  const folder = join(directory, "receipts");
  privateDirectory(folder);
  const active = new Map();
  function receiptPath(grant, device, operation) {
    if (typeof operation !== "string" || !/^[a-f0-9-]{36}$/.test(operation)) throw Error("Invalid operation ID.");
    return join(folder, digest(JSON.stringify([grant, device, operation])) + ".json");
  }
  async function run(grant, device, operation, request, execute) {
    const file = receiptPath(grant, device, operation);
    const hash = digest(JSON.stringify(request));
    if (existsSync(file)) {
      const receipt = read(file);
      if (receipt.hash !== hash) throw Error("Operation ID already used for a different request.");
      if (active.has(file)) return active.get(file);
      if (receipt.error) throw Error(receipt.error);
      if (!receipt.done) throw Error("Host interrupted. Outcome unknown. Review the workspace before continuing.");
      return receipt.result;
    }
    writeFileSync(file, JSON.stringify({ hash }), { mode: 0o600, flag: "wx", flush: true });
    const pending = (async () => {
      let result;
      try { result = await execute(); }
      catch (error) {
        // A lost native reply does not establish whether the side effect ran.
        if (!error.interrupted) save(file, { hash, error: error.message });
        throw error;
      }
      save(file, { hash, result, done: true });
      return result;
    })();
    active.set(file, pending);
    try { return await pending; } finally { active.delete(file); }
  }
  run.status = (grant, device, operation) => {
    const file = receiptPath(grant, device, operation);
    if (active.has(file)) return "pending";
    if (!existsSync(file)) return "missing";
    const receipt = read(file);
    if (receipt.done) return "completed";
    return receipt.error ? "rejected" : "interrupted";
  };
  return run;
}

// A pre-versioned bridge may still serve its original capabilities. Never
// advertise missing features or accept authority beyond what the owner chose.
export function checkHostSettings(scope, settings) {
  const grants = ({ execution, git }) => [
    execution?.terminal ?? false, execution?.tasks ?? [],
    git?.commit ?? false, git?.merge ?? false, git?.publish ?? false,
    git?.sync ?? false, git?.discard ?? false,
  ];
  if ((scope.protocol !== undefined && scope.protocol !== 1)
    || (scope.files ?? "none") !== settings.files || scope.edit !== settings.edit
    || !Array.isArray(scope.projects) || scope.projects.length !== settings.projects.length
    || JSON.stringify(grants(scope)) !== JSON.stringify(grants(settings))) {
    throw Error("Workspace protocol or access mismatch. Use matching versions of the CLI and --exe.");
  }
  return scope;
}

function native({ exe, projects, edit, directory, files = "none", execution, git, env = process.env }, changed, lost) {
  const settings = { projects, edit, files, directory, identities: registeredProjects(directory, projects) };
  if (execution?.terminal || execution?.tasks?.length) settings.execution = execution;
  if (git && Object.values(git).some(Boolean)) settings.git = git;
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
    error.interrupted = true;
    ready.reject(Error("The native host stopped during startup. Check the shared folders and use a matching CLI and --exe build."));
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
  child.stdin.write(JSON.stringify(settings) + "\n");
  return {
    ready: ready.promise.then(scope => checkHostSettings(scope, settings)).finally(() => clearTimeout(timeout)),
    close: () => child.stdin.end(),
    request(request, device, policy) {
      if (calls.size >= 32 || child.stdin.destroyed) throw Error("Server busy. Try again.");
      const line = JSON.stringify({ id: ++serial, device, policy, request });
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
    socket.setEncoding("utf8").on("data", async data => {
      line += data;
      if (line.length > 16 * 1024) return socket.destroy();
      if (!line.includes("\n")) return;
      socket.removeAllListeners("data");
      try {
        const [auth, action, id] = JSON.parse(line);
        if (auth !== key) return socket.destroy();
        socket.end(JSON.stringify({ result: await command(action, id) }));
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

function invitePolicy(scope, catalog, roots, options = {}) {
  const { allow = [], projects = [], workspaces = [] } = options;
  if (![allow, projects, workspaces].every(Array.isArray)) throw Error("Invalid device permissions.");
  const available = new Set(["agents", "approve"]);
  if (scope.files === "read" || scope.files === "write") available.add("read");
  if (scope.files === "write") { available.add("write"); available.add("main"); }
  if (scope.execution?.tasks?.length) available.add("tasks");
  if (scope.execution?.terminal) available.add("terminal");
  if (scope.execution?.terminal && available.has("read")) available.add("language");
  for (const key of ["commit", "merge", "publish", "sync", "discard"]) if (scope.git?.[key]) available.add(key);
  const rights = new Set(allow);
  if (rights.has("approve") && !rights.has("agents")) {
    throw Error("Reviewing agent permissions requires both --allow agents and --allow approve.");
  }
  if (["write", "main", "commit", "merge", "publish", "sync", "discard", "language"].some(key => rights.has(key))) rights.add("read");
  for (const key of rights) if (!available.has(key)) throw Error("Permission unavailable on this host: " + key);
  const selected = projects.length || workspaces.length ? projects : roots;
  const ids = selected.map(path => {
    const index = roots.indexOf(realpathSync(path));
    const main = catalog.workspaces[index];
    if (!main || main.managed) throw Error("Choose a registered project.");
    return main.project;
  });
  for (const id of workspaces) if (!catalog.workspaces.some(s => s.id === id)) throw Error("Choose a registered workspace.");
  return { allow: [...rights].sort(), projects: [...new Set(ids)].sort(), workspaces: [...new Set(workspaces)].sort() };
}

function visibleBatch(event, policy) {
  const changes = [];
  for (const { audience, ...change } of event.changes) {
    if (policy && (!audience || !(policy.projects.includes(audience.project) || policy.workspaces.includes(audience.id))
      || !policy.allow.includes(change.files ? "read" : "agents"))) continue;
    changes.push(change);
  }
  return { ...event, changes };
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
  const onceOnly = operations(directory);
  const instance = randomUUID();
  const history = [];
  let sequence = 0;
  const links = new Set();
  const bindings = new WeakMap();
  const replies = new WeakMap();
  const pending = new Map();
  let timer, relay, server, stopped = false;
  const done = Promise.withResolvers();
  const connected = link => links.has(link) && !!bindings.get(link) && bindings.get(link) === trust.device(link.key);
  const send = (link, packet) => link.send(packet, () => connected(link))
    .catch(() => link.close());
  // Keep follow-ups on this host across phone disconnects. Serialize admission
  // and completion per chat so even a very fast turn cannot skip the next item.
  const queues = new Map();
  const mutations = new Map();
  async function inOrder(chat, action) {
    const result = (mutations.get(chat) ?? Promise.resolve()).then(action);
    const tail = result.catch(() => {});
    mutations.set(chat, tail);
    try { return await result; }
    finally { if (mutations.get(chat) === tail) mutations.delete(chat); }
  }
  function notifyQueue(chat, audience) {
    if (!queues.get(chat)?.length) queues.delete(chat);
    changed({ changed: chat, audience, history: true, list: false });
  }
  async function advance(chat, audience, cancelled) {
    const queue = queues.get(chat);
    if (!queue?.length || queue[0].audience.id !== audience?.id) return;
    if (cancelled) queue.length = 0;
    while (!stopped && queue.length) {
      const item = queue[0];
      if (item.failed) return;
      if (trust.device(item.peer.key) !== item.peer) {
        queue.shift();
        continue;
      }
      try {
        await bridge.request({ ...item.request, queue: false, workspace: audience.id },
          digest(item.peer.key), item.peer.policy);
        queue.shift();
      } catch {
        // Never retry an uncertain dispatch or let later work jump ahead.
        item.failed = true;
      }
      break;
    }
    notifyQueue(chat, audience);
  }
  async function chatRequest(request, peer) {
    const { chat, op } = request;
    const call = body => bridge.request(body, digest(peer.key), peer.policy);
    if (op === "read") {
      const page = await call(request);
      page.queue = (queues.get(chat) ?? []).filter(q => q.audience.id === page.workspace)
        .map(({ request, failed }) => ({ turn: request.turn, text: request.text.slice(0, 4000), failed }));
      return page;
    }
    return inOrder(chat, async () => {
      if (stopped || trust.device(peer.key) !== peer) throw Error("Device access revoked.");
      const queue = queues.get(chat) ?? [];
      if (op === "cancel") {
        const page = await call({ op: "read", chat, before: 0 });
        const index = queue.findIndex(q => q.request.turn === request.turn && q.audience.id === page.workspace);
        if (index < 0) throw Error("This message is no longer queued.");
        const [removed] = queue.splice(index, 1);
        notifyQueue(chat, removed.audience);
        if (removed.failed && !page.turn) await advance(chat, removed.audience, false);
        return { stopped: true };
      }
      if (request.queue !== true) {
        if (queue.length) throw Error("Check the queued messages before sending.");
        return call(request);
      }
      const { audience, turn } = await call(request);
      if (queue.length >= 20 || (!queue.length && queues.size >= 64)) throw Error("Queue full. Wait for a message to finish.");
      if (queue.some(q => q.request.turn === turn)) throw Error("This message is already queued.");
      if (queue.length && queue[0].audience.id !== audience.id) throw Error("The workspace changed.");
      queue.push({ request: { ...request, turn }, peer, audience });
      queues.set(chat, queue);
      notifyQueue(chat, audience);
      return { turn, queued: true };
    });
  }
  function changed(frame) {
    if (["done", "failed", "cancelled"].includes(frame.notice)) {
      const cancelled = frame.notice === "cancelled";
      void inOrder(frame.changed, () => advance(frame.changed, frame.audience, cancelled));
    }
    if (frame.notice && relay && trust) {
      for (const peer of trust.subscribers(frame)) {
        const sub = peer.subscription;
        void relay.workspacePush(sub, frame.notice, frame.changed,
          () => !stopped && trust.device(peer.key) === peer && peer.subscription === sub)
          .catch(() => console.error("Workspace notification delivery failed."));
      }
      delete frame.notice;
    }
    const prior = pending.get(frame.changed);
    pending.set(frame.changed, { ...frame, list: frame.list || !!prior?.list, history: frame.history || !!prior?.history });
    timer ??= setTimeout(() => {
      timer = undefined;
      const changes = [...pending.values()];
      pending.clear();
      const event = { changes, instance, sequence: ++sequence };
      history.push(event);
      if (history.length > 256) history.shift();
      for (const link of links) if (connected(link)) void send(link, visibleBatch(event, bindings.get(link).policy));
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
  const bridge = native({ ...options, projects: roots }, changed, () => stop(true));
  let trust, scope;
  try {
    scope = await bridge.ready;
    scope.deviceAccess = scope.deviceAccess === true;
    trust = access(directory, origin, self, scope);
  } catch (error) {
    stop();
    throw error;
  }
  let lastStatus;
  const computers = {
    known: trust.known,
    paired() { throw Error("Use a daemon invitation."); },
    open(link) {
      const device = trust.device(link.key);
      if (!device) return link.close();
      bindings.set(link, device);
      replies.set(link, workspaceReplies());
      links.add(link);
    },
    closed(link) { links.delete(link); replies.delete(link); },
    async receive(link, packet) {
      const id = packet?.id;
      if (!connected(link) || !Number.isSafeInteger(id)) return;
      const { policy, grant } = bindings.get(link);
      try {
        const envelope = packet.request;
        if (envelope?.op === "nextPart") {
          return await send(link, replies.get(link).take(id, envelope.token, envelope.offset));
        }
        if (envelope?.op === "notifications") {
          trust.subscribe(link.key, envelope.subscription);
          return await send(link, { id, result: {} });
        }
        if (envelope?.op === "receipt") {
          // Identity and grant are derived only from the authenticated connection.
          const status = onceOnly.status(grant, link.key, envelope.operation);
          return await send(link, { id, result: { status } });
        }
        if (envelope?.op === "resume") {
          const after = envelope.sequence;
          const reset = envelope.instance !== instance || !Number.isSafeInteger(after)
            || after < sequence - history.length || after > sequence;
          return await send(link, { id, result: { instance, sequence, reset,
            events: reset ? [] : history.filter(event => event.sequence > after).map(event => visibleBatch(event, policy)) } });
        }
        const mutation = envelope?.op === "mutation";
        const request = mutation ? envelope.request : envelope;
        const execute = async () => {
          if (scope.queue && (request?.op === "read" || request?.op === "send" ||
              (request?.op === "cancel" && request.queued === true))) {
            return chatRequest(request, bindings.get(link));
          }
          const value = await bridge.request(request, digest(link.key), policy);
          if (scope.deviceAccess) return value;
          if (request?.op === "create") changed({ changed: value.chat, list: true, history: true });
          if (request?.workspace && ["save", "newFile", "moveFile", "removeFile", "integrate"].includes(request.op))
            changed({ changed: request.workspace, files: true });
          return value;
        };
        let result;
        if (mutation) {
          if (envelope.version !== 1 || !["create","send","cancel","permission","question","save","newFile","moveFile","removeFile","launch","control","integrate"].includes(request?.op))
            throw Error("Invalid workspace mutation.");
          result = await onceOnly(grant, link.key, envelope.operation, request, execute);
        } else {
          if (["save","newFile","moveFile","removeFile","launch","control","integrate"].includes(request?.op)) throw Error("Operation ID required.");
          result = await execute();
          if (request?.op === "list") Object.assign(result, { protocol: 1, receipts: true, instance, sequence,
            pushKey: policy?.allow.includes("agents") ? self.pushKey : undefined });
        }
        if (!connected(link)) return;
        await send(link, packet.parts === 1 && !mutation
          ? replies.get(link).start(id, result) : { id, result });
      } catch (error) { await send(link, { id, error: error.message }); }
    },
  };
  relay = relayClient({
    origin, self, name, phones: [], computers, acceptDaemon: trust.accept, development,
    sender: Promise.resolve({ sign: self.sign, publicKey: self.pushKey }),
    enrollment: options.enrollment,
    update() {
      const { status, ready, hostingRejected } = relay.state;
      if (status === lastStatus) return;
      lastStatus = status;
      if (hostingRejected) {
        console.error("Enroll this host or register its public ID with the relay:", self.id);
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
    server = await admin(directory, async (action, id) => {
      if (action === "status") {
        const online = new Set([...links].filter(connected).map(link => deviceId(link.key)));
        return { running: true, ready: relay.state.ready, status: relay.state.status,
          invitationPending: trust.invitationPending(),
          devices: trust.list().map(device => ({ ...device, online: online.has(device.id) })) };
      }
      if (action === "cancelInvitation") {
        trust.cancelInvitation();
        return true;
      }
      if (action === "stop") {
        setImmediate(() => stop());
        return "Hosting stopped.";
      }
      if (action === "devices") return trust.list();
      if (action === "revoke") {
        trust.revoke(id);
        for (const link of links) if (!trust.known(link.key)) link.close();
        return "Access revoked.";
      }
      if (!["token", "invite", "workspaces"].includes(action)) throw Error("Unknown command.");
      if (!scope.deviceAccess) throw Error("Update the native host to use device-specific access.");
      if (!relay.state.ready) throw Error("Wait for the daemon to connect to the relay.");
      const catalog = await bridge.request({ op: "list" }, "");
      if (action === "workspaces") return catalog.workspaces.map(({ id, name, main }) => ({ id, name, project: catalog.projects[main] }));
      return trust.invite(invitePolicy(scope, catalog, roots, action === "invite" ? id : undefined));
    });
    // The managed launcher holds a per-profile process lock even when the
    // relay is unreachable. Keep the local stop control available offline.
    if (options.managed) server.publish();
    relay.start();
  } catch (error) {
    stop();
    throw error;
  }
  return { stop, done: done.promise, status: () => relay.state };
}

// Called exclusively by the local desktop through the executable's private
// stdin pipe. Never accept a state folder or executable from a relay frame.
export async function manageHost(directory, exe, command, development) {
  const self = await identity(directory);
  const path = join(directory, "hosting.json");
  const stored = existsSync(path) ? read(path) : {};
  const { action } = command;
  const running = () => control(directory, "status").catch(error => {
    if (!["ENOENT", "ECONNREFUSED"].includes(error.code)) throw error;
    return { running: false, ready: false, status: "Stopped", devices: [] };
  });
  if (action === "prepare") {
    if ((await running()).running) throw Error("Stop hosting before changing shared projects.");
    const { settings, enrollment } = command;
    const { origin, projects, edit, files, git, execution } = settings;
    if (!origin.startsWith("https://") || new URL(origin).origin !== origin) throw Error("Enter a dedicated HTTPS relay origin.");
    if (!settings.name.trim() || settings.name.length > 40) throw Error("Choose a computer name up to 40 characters.");
    if (!projects.length || projects.length > 32 || projects.some(p => !isAbsolute(p) || !statSync(p).isDirectory()))
      throw Error("Choose existing project folders.");
    if (!["none", "read", "write"].includes(files) || (Object.values(git).some(Boolean) && (!edit || files === "none")))
      throw Error("Git review requires agent edits and file access.");
    if (execution.tasks.some(name => !name.trim() || name.length > 128) || execution.tasks.length > 32)
      throw Error("Choose up to 32 named tasks.");
    if (enrollment && !/^[\w-]{43}$/.test(enrollment)) throw Error("Invalid relay enrollment credential.");
    const roots = projects.map(p => realpathSync(p));
    if (new Set(roots).size !== roots.length) throw Error("Choose distinct project folders.");
    save(path, { settings: { ...settings, projects: roots },
      enrollment: enrollment || (stored.settings?.origin === origin ? stored.enrollment : undefined) });
    return { prepared: true };
  }
  if (action === "run") {
    if (!stored.settings) throw Error("Choose the shared projects in Connect first.");
    const host = await serve({ ...stored.settings, directory, exe, managed: true, enrollment: stored.enrollment }, development);
    process.once("SIGTERM", () => host.stop());
    if (await host.done) throw Error("The host stopped unexpectedly. Check the relay registration and host logs.");
    return;
  }
  let token;
  if (action === "invite") {
    if (!command.projects?.length && !command.workspaces?.length) throw Error("Choose a project or workspace to share.");
    token = await control(directory, action, command);
  } else if (action === "revoke") await control(directory, action, command.device);
  else if (action === "cancelInvitation") await control(directory, action);
  else if (action === "stop") await control(directory, action);
  else if (action !== "status") throw Error("Unknown host operation.");
  const state = await running();
  return { ...state, id: self.id, settings: stored.settings, enrolled: !!stored.enrollment, token,
    workspaces: state.ready ? await control(directory, "workspaces") : [] };
}

const help = [
  "Usage: ce-ade daemon <command> [options]  (Node.js 24)",
  "  id                                     Print the public relay registration ID",
  "  serve --relay https://HOST --project PATH [--project PATH ...] [--edit] [--files | --write-files] [--exe PATH] [--name LABEL]",
  "    --files allows file and diff reads. --write-files also allows direct host edits, including Main.",
  "    --task NAME enables a named host task. --terminal grants full shell access as the host user.",
  "    --commit, --merge, --publish, --sync and --discard authorize reviewed managed worktree operations (requires --edit and file access).",
  "  token [--project PATH] [--workspace UUID] [--allow RIGHT ...]  Five-minute invitation. Defaults to listing workspaces.",
  "    Choose agents, approve, read, write (managed), main, tasks, terminal, language, commit, merge, publish, sync or discard.",
  "    Language servers can run project code. Requires --terminal and file access on the host.",
  "  workspaces                             List shareable workspace IDs",
  "  devices                                List paired computers",
  "  status | stop                          Check the local host or stop hosting",
  "  revoke DEVICE_ID|all                   Disconnect and forget devices, cancel pending token",
  "Use --state PATH on every command for a separate host identity. Ctrl+C ends remote access.",
].join("\n");

export async function main(args, executable) {
  const { values, positionals: [action, id, ...rest] } = parseArgs({
    args, allowPositionals: true, options: {
      state: { type: "string" }, relay: { type: "string" }, project: { type: "string", multiple: true },
      exe: { type: "string" }, name: { type: "string" }, edit: { type: "boolean" }, help: { type: "boolean", short: "h" },
      files: { type: "boolean" }, "write-files": { type: "boolean" },
      task: { type: "string", multiple: true }, terminal: { type: "boolean" },
      allow: { type: "string", multiple: true }, workspace: { type: "string", multiple: true },
      commit: { type: "boolean" }, merge: { type: "boolean" }, publish: { type: "boolean" },
      sync: { type: "boolean" }, discard: { type: "boolean" },
    },
  });
  const directory = resolve(values.state || join(homedir(), ".ce-ade-remote"));
  if (values.help || !action || action === "help") return console.log(help);
  if (rest.length || (action === "revoke" ? !id : id)) throw Error(help);
  if (action === "id") return console.log((await identity(directory)).id);
  if (action === "token") {
    const options = { allow: values.allow ?? [], projects: values.project?.map(p => resolve(p)) ?? [],
      workspaces: values.workspace ?? [] };
    return console.log(await control(directory, "invite", options));
  }
  if (values.allow || values.workspace) throw Error("Choose device permissions with the token command.");
  if (action === "status" || action === "stop") return console.log(await control(directory, action));
  if (["devices", "revoke", "workspaces"].includes(action)) {
    const result = await control(directory, action, id);
    if (action !== "revoke") console.table(result);
    else console.log(result);
    return;
  }
  if (action !== "serve" || !values.relay || !values.project?.length) throw Error(help);
  if ((values.commit || values.merge || values.publish || values.sync || values.discard) && (!values.edit || !(values.files || values["write-files"])))
    throw Error("Git review requires --edit and --files or --write-files.");
  const origin = new URL(values.relay).origin;
  if (!origin.startsWith("https://") || ![origin, origin + "/"].includes(values.relay)) throw Error("Use a dedicated HTTPS relay origin.");
  const exe = values.exe || process.env.CE_ADE_BIN || executable || [
    join(scriptDir, binary), join(scriptDir, "../src-tauri/target/release", binary), join(scriptDir, "../src-tauri/target/debug", binary),
  ].find(existsSync);
  if (!exe || !existsSync(exe)) throw Error("Point --exe at the ce-ade executable on this server.");
  const enrollment = process.env.CE_ADE_RELAY_ENROLLMENT;
  delete process.env.CE_ADE_RELAY_ENROLLMENT;
  const host = await serve({
    enrollment,
    directory, exe: resolve(exe), origin, name: (values.name || hostname()).slice(0, 40),
    projects: values.project.map(path => resolve(path)), edit: !!values.edit,
    files: values["write-files"] ? "write" : values.files ? "read" : "none",
    execution: { terminal: !!values.terminal, tasks: values.task ?? [] },
    git: { commit: !!values.commit, merge: !!values.merge, publish: !!values.publish,
      sync: !!values.sync, discard: !!values.discard },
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
