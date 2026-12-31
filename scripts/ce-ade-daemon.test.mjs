import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { daemonFixture } from "./daemon-fixture.mjs";
import { access, checkHostSettings, control, identity, manageHost, serve, workspaceReplies } from "./ce-ade-daemon.mjs";

const target = fileURLToPath(new URL("../src-tauri/target/", import.meta.url));
const exe = join(target, "debug", process.platform === "win32" ? "ce-ade.exe" : "ce-ade");
const hook = registerHooks({
  resolve(name, context, next) {
    return next(name === "./relay" ? name + ".ts" : name, context);
  },
});
const { connectDaemon, invitation } = await import("../companion/src/lib/daemon.ts");
hook.deregister();

const execute = promisify(execFile);

test("bounded host replies leave room for approvals and cannot resume on a different link", () => {
  const stream = workspaceReplies();
  const payload = { text: "abcd".repeat(40000) };
  const first = stream.start(1, payload).part;
  assert.ok(first.more);
  assert.throws(() => workspaceReplies().take(1, first.token, first.text.length), /expired/);
  assert.throws(() => stream.take(1, first.token, 0), /expired/);
  assert.deepEqual(stream.start(2, { approved: true }), { id: 2, result: { approved: true } });
  for (let id = 3; id < 6; id++) stream.start(id, payload);
  assert.throws(() => stream.start(6, payload), /busy/);
  let content = first.text;
  for (;;) {
    const { part } = stream.take(1, first.token, content.length);
    content += part.text;
    if (!part.more) break;
  }
  assert.deepEqual(JSON.parse(content), payload);
  assert.throws(() => stream.take(1, first.token, content.length), /expired/);
  assert.ok(stream.start(6, payload).part);
});

test("simulate approval queueing behind one large response on a constrained downlink", () => {
  // Deterministic application-payload model. No WebSocket overhead or CPU cost.
  const payload = { text: "a".repeat(160 * 1024) };
  for (const [bytesPerMs, rtt] of [[125, 80], [32, 250]]) {
    const stream = workspaceReplies();
    const whole = Buffer.byteLength(JSON.stringify({ id: 1, result: payload })) / bytesPerMs;
    let reply = stream.start(1, payload);
    const blocked = Buffer.byteLength(JSON.stringify(reply)) / bytesPerMs;
    let elapsed = blocked;
    while (reply.part.more) {
      const { token, offset, text } = reply.part;
      reply = stream.take(1, token, offset + text.length);
      elapsed += rtt + Buffer.byteLength(JSON.stringify(reply)) / bytesPerMs;
    }
    console.log("Simulated payload", { bytesPerMs, rtt, whole, blocked, elapsed });
    assert.ok(blocked < whole / 4);
    assert.ok(elapsed > whole && elapsed < 25000);
  }
});

test("host handshake permits omitted grants but never mismatched authority", () => {
  const original = { projects: ["one"], edit: false, files: "none" };
  const current = { ...original, protocol: 1, execution: { terminal: false, tasks: [] },
    git: { commit: false, merge: false, publish: false } };
  assert.equal(checkHostSettings(original, current), original);
  assert.equal(checkHostSettings(current, original), current);
  for (const change of [{ protocol: 2 }, { edit: true }, { files: "read" },
    { execution: { tasks: ["Verify"] } }, { execution: { terminal: true } }, { git: { publish: true } }]) {
    assert.throws(() => checkHostSettings({ ...current, ...change }, original), /mismatch/);
  }
  assert.throws(() => checkHostSettings(original, { ...current, git: { merge: true } }), /mismatch/);
});

async function cli(cwd, ...args) {
  // Never fall through to a user's installed desktop when the debug build is missing.
  const env = { ...process.env, HOME: cwd, USERPROFILE: cwd, LOCALAPPDATA: cwd, CE_ADE_REMOTE_TEST: "1",
    PATH: [dirname(exe), dirname(process.execPath)].join(delimiter) };
  delete env.CE_ADE_BIN;
  const { stdout } = await execute("ce-ade", ["daemon", ...args], { cwd, env, windowsHide: true, timeout: 15_000 });
  return stdout.trim();
}

test("ce-ade daemon runs on PATH outside the checkout and preserves CLI arguments and errors", async () => {
  const cwd = mkdtempSync(join(target, "cli host-"));
  const state = "private state";
  mkdirSync(join(cwd, "daemon"));
  assert.match(await cli(cwd), /Usage: ce-ade daemon/);
  const usage = await cli(cwd, "--help");
  assert.match(usage, /serve --relay/);
  assert.match(usage, /--allow RIGHT/, "Rebuild the native executable to embed the current host CLI.");
  assert.match(await cli(cwd, "id", "--state", state), /^[0-9a-f]{64}$/);
  assert.equal(await cli(cwd, "--state", state, "id"), (await identity(join(cwd, state))).id);
  await assert.rejects(cli(cwd, "token", "--state", state), { code: 1, stderr: /Start the daemon/ });
  await assert.rejects(cli(cwd, "serve", "--relay", "http://relay.invalid", "--project", ".", "--state", state),
    { code: 1, stderr: /HTTPS relay/ });
  await assert.rejects(cli(cwd, "serve", "--relay", "https://relay.invalid", "--project", "daemon", "--project", "./daemon", "--state", state),
    { code: 1, stderr: /Use distinct project folders/ });
});

test("push delivery follows current device grants and revocation", async () => {
  const directory = mkdtempSync(join(target, "push-"));
  const host = await identity(directory);
  const saved = () => access(directory, "https://relay.example", host, { projects: ["one"], edit: false });
  const peer = { name: "Phone", key: (await identity(join(directory, "client"))).key };
  const trust = saved();
  const frame = { audience: { project: "p", id: "w" } };
  const subscription = { endpoint: "https://relay.example/invalid", keys: { auth: "x".repeat(22), p256dh: host.pushKey } };
  assert.throws(() => trust.subscribe(peer.key, subscription));
  const invite = invitation(trust.invite({ projects: [], workspaces: ["w"], allow: ["agents"] }));
  assert.equal(trust.accept(peer, invite.token), true);
  assert.throws(() => trust.subscribe(peer.key, {}));
  trust.subscribe(peer.key, subscription);
  assert.equal(saved().subscribers(frame).length, 1);
  assert.equal(trust.subscribers({ audience: { project: "p", id: "another" } }).length, 0);
  trust.subscribe(peer.key, null);
  assert.equal(trust.subscribers(frame).length, 0);
  trust.subscribe(peer.key, subscription);
  trust.revoke("all");
  assert.equal(saved().subscribers(frame).length, 0);
});

test("invitation expiry, rotation, pinning, one-time consumption and changes to the share", async () => {
  const dir = mkdtempSync(join(target, "host-"));
  const host = await identity(dir);
  const client = await identity(join(dir, "client"));
  const origin = "https://relay.invalid";
  const settings = { projects: ["one"], edit: false };
  let now = 100;
  const trust = access(dir, origin, host, settings, () => now);
  const first = invitation(trust.invite());
  assert.equal(first.computer.owner, host.id);
  assert.equal(first.computer.key, host.key);
  assert.throws(() => invitation("123456789"));
  assert.throws(() => invitation(access(dir, "http://insecure", host, settings).invite()));
  const second = invitation(trust.invite());
  const peer = { key: client.key, name: "Test" };
  assert.equal(trust.accept(peer, first.token), false);
  now += 300_000;
  assert.equal(trust.accept(peer, second.token), false);
  const third = invitation(trust.invite());
  assert.equal(trust.accept(peer, third.token), true);
  assert.equal(trust.accept(peer, third.token), false);
  assert.equal(access(dir, origin, host, settings).known(peer.key), true);
  assert.equal(access(dir, origin, host, { ...settings, edit: true }).known(peer.key), false);
  assert.equal(access(dir, origin, host, { projects: ["two"] }).known(peer.key), false);
  assert.equal(readFileSync(join(dir, "devices.json"), "utf8").includes(third.token), false);
});

async function until(probe) {
  const start = Date.now();
  while (Date.now() - start < 12_000) {
    const value = await probe();
    if (value) return value;
    await sleep(50);
  }
  throw Error("Timed out waiting for " + probe.toString());
}

test("managed profile launches detached, remains controllable offline and stops explicitly", {timeout: 45000}, async t => {
  const root = mkdtempSync(join(target, "managed-"));
  const project = join(root, "shared");
  mkdirSync(project);
  const directory = join(root, ...(process.platform === "win32" ? ["ce-ade-dev"] : [".ce-ade-dev"]), "state-dev", "workspace-host");
  const env = { ...process.env, HOME: root, USERPROFILE: root, LOCALAPPDATA: root, CE_ADE_REMOTE_TEST: "1" };
  delete env.CE_ADE_DEV_PAIR;
  delete env.CE_ADE_DAEMON_FAKE;
  const manage = command => manageHost(directory, exe, command);
  const status = () => manage({ action: "status" });
  const settings = { origin: "https://127.0.0.1:1", name: "Test computer", projects: [project],
    files: "read", edit: false, execution: { tasks: [], terminal: false }, git: { commit: false, merge: false, publish: false } };
  const prepare = { action: "prepare", settings, enrollment: "x".repeat(43) };
  await assert.rejects(manage({ ...prepare, settings: { ...settings, origin: "http://example.org" } }), /HTTPS/);
  await manage(prepare);
  const before = await status();
  assert.equal(before.running, false);
  assert.equal(before.enrolled, true);
  assert.equal(JSON.stringify(before).includes(prepare.enrollment), false);
  t.after(async () => { if ((await status()).running) await control(directory, "stop"); });
  await execute(exe, ["--workspace-host-login"], { cwd: root, env, windowsHide: true, timeout: 15000 });
  await until(async () => (await status()).running);
  assert.equal((await status()).ready, false);
  await assert.rejects(manage(prepare), /Stop hosting/);
  await assert.rejects(manage({ action: "invite", projects: [project], allow: [] }), /Wait for/);
  await control(directory, "stop");
  await until(async () => !(await status()).running);
  assert.equal((await status()).id, before.id);
});

test("real daemon with a fake provider, two clients, encrypted relay and no desktop", { timeout: 70_000 }, async t => {
  const root = mkdtempSync(join(target, "daemon-"));
  const { directory, dev, close, project, options } = await daemonFixture(root, exe);
  const other = join(root, "private");
  mkdirSync(other);
  globalThis.document = new EventTarget();
  const clients = [];
  t.after(() => {
    for (const client of clients) client.stop();
    close();
  });
  await assert.rejects(serve({ ...options, projects: [root] }, dev), /outside all shared projects/);
  await assert.rejects(serve(options, dev), /already running/);
  const owner = command => manageHost(directory, exe, command);
  const issue = await owner({ action: "invite", projects: [project], allow: ["agents"] });
  assert.equal(issue.invitationPending, true);
  assert.equal(issue.workspaces.length, 1);
  assert.equal((await owner({ action: "cancelInvitation" })).invitationPending, false);
  await assert.rejects(owner({ action: "invite", projects: [], workspaces: [] }), /Choose a project/);
  const token = await cli(root, "token", "--state", directory, "--allow", "agents", "--allow", "approve", "--project", project);
  assert.throws(() => invitation(token));
  const invite = invitation(token, dev);
  async function dial(server, id, denied = false) {
    const result = { connected: false, changes: [], label: "" };
    const client = connectDaemon(server, await identity(join(root, id)), id, {
      status(label, connected) { Object.assign(result, { label, connected }); },
      paired(saved) { result.saved = saved; },
      changed(changes) { result.changes.push(...changes); },
    }, dev);
    result.stop = client.start();
    clients.push(result);
    await until(() => denied ? result.label.startsWith("Access denied") : result.connected);
    return Object.assign(result, client);
  }
  const a = await dial(invite, "Alice");
  assert.equal("token" in a.saved, false);
  await dial(invite, "Bob", true);
  const list = await a.call("list", {});
  assert.deepEqual(list.providers, ["fake"]);
  assert.equal(list.modes, true);
  assert.equal(list.projects.length, 1);
  assert.equal(list.protocol, 1);
  const workspace = list.workspaces[0].id;
  assert.match(workspace, /^[a-f0-9-]{36}$/);
  assert.notEqual(workspace, list.workspaces[0].project);
  assert.equal(list.files, "none");
  await assert.rejects(a.call("launch", { workspace }), /denied/);
  await assert.rejects(a.call("entries", { workspace, path: "" }), /access/);
  await assert.rejects(a.call("create", { project: 1, provider: "fake" }), /unavailable/);
  await assert.rejects(a.call("create", { project: 0, provider: "shell" }), /installed/);
  await assert.rejects(a.call("shutdown", {}), /Invalid/);
  const operation = crypto.randomUUID();
  const create = { project: 0, provider: "fake" };
  const { chat } = await a.call("create", create, operation);
  assert.deepEqual(await a.call("create", create, operation), { chat });
  await assert.rejects(a.call("create", { ...create, project: 1 }, operation), /different request/);
  const folder = process.platform === "win32" ? "ce-ade-dev" : ".ce-ade-dev";
  const dir = join(root, folder, "state-dev", "chats");
  const hidden = "chat-" + crypto.randomUUID();
  const record = JSON.parse(readFileSync(join(dir, chat + ".json"), "utf8"));
  writeFileSync(join(dir, hidden + ".json"), JSON.stringify({ ...record, record_id: hidden, cwd: other }));
  assert.deepEqual((await a.call("list", {})).chats.map(c => c.id), [chat]);
  await assert.rejects(a.call("read", { chat: hidden }), /unavailable/);
  await assert.rejects(a.call("send", { chat: hidden, text: "say private", turn: crypto.randomUUID() }), /unavailable/);
  const turn = crypto.randomUUID();
  await assert.rejects(a.call("send", { chat, mode: "full-access", turn: crypto.randomUUID(), text: "say skipped" }), /Unknown host agent mode/);
  assert.deepEqual(list.models.fake, ["fixture"]);
  await assert.rejects(a.call("send", { chat, turn, model: "--flag", text: "say skipped" }), /model available/);
  await a.call("send", { chat, turn, mode: "plan", model: "fixture", text: "say Hello\nquestion Continue?\nsay Done" });
  await until(() => a.changes.some(event => event.changed === chat && event.history));
  const waiting = await until(async () => {
    const row = await a.call("live", { chat, turn, offset: 0 });
    return row?.requests.length && row;
  });
  assert.equal(waiting.text, "Hello");
  assert.equal(waiting.prompt, "say Hello\nquestion Continue?\nsay Done");
  assert.deepEqual(waiting.requests[0].questions[0].options, ["Yes", "No"]);
  const next = await a.call("live", { chat, turn, offset: waiting.offset });
  assert.equal(next.prompt, "");
  assert.equal(next.text, "");
  const request = waiting.requests[0].id;
  await assert.rejects(a.call("question", { chat, turn: "stale", request, answers: ["No"] }), /no longer active/);
  await assert.rejects(a.call("permission", { chat, turn, request, choice: "allowChat" }), /Allow once/);
  await assert.rejects(a.call("question", { chat, turn, request, answers: ["x".repeat(8001)] }), /Invalid remote answer/);
  a.stop();
  const b = await dial(invitation(await control(directory, "invite", { allow: ["agents", "approve"] }), dev), "Phone");
  assert.equal((await b.call("list", {})).chats[0].workspace, workspace);
  assert.equal((await b.call("read", { chat })).turn, turn);
  await b.call("question", { chat, turn, request, answers: ["Yes"] });
  await until(async () => !(await b.call("read", { chat })).turn);
  const history = await b.call("read", { chat });
  assert.match(history.history.at(-1).text, /Hello.*Yes.*Done/s);
  const laptop = await dial(a.saved, "Alice");
  const observer = await dial(invitation(await control(directory, "invite", { allow: ["agents"] }), dev), "Observer");
  assert.equal((await observer.call("list", {})).approve, false);
  assert.deepEqual((await laptop.call("read", { chat })).history, history.history);
  await assert.rejects(b.call("send", { chat, turn, text: "say Replay" }), /already sent/);
  for (const choice of ["deny", "once"]) {
    const turn = crypto.randomUUID();
    await b.call("send", { chat, turn, text: "ask edit ran.txt" });
    const pending = await until(async () => (await b.call("live", { chat, turn, offset: 0 }))?.requests[0]);
    assert.equal(pending.kind, "permission");
    assert.equal(pending.canAllow, true);
    const restricted = (await observer.call("live", { chat, turn, offset: 0 })).requests[0];
    assert.equal(restricted.canAllow, false);
    assert.equal(restricted.preview, "");
    await assert.rejects(observer.call("permission", { chat, turn, request: pending.id, choice }), /denied/);
    const decisions = await Promise.allSettled([b, laptop].map(client =>
      client.call("permission", { chat, turn, request: pending.id, choice })));
    assert.equal(decisions.filter(d => d.status === "fulfilled").length, 1);
    await until(async () => !(await b.call("read", { chat })).turn);
    await assert.rejects(b.call("permission", { chat, turn, request: pending.id, choice }), /no longer active/);
    if (choice === "deny") assert.throws(() => readFileSync(join(project, "ran.txt")), /ENOENT/);
  }
  assert.equal(readFileSync(join(project, "ran.txt"), "utf8").trim(), "edit ran.txt");
  const saved = (await b.call("read", { chat })).history;
  assert.deepEqual(saved.filter(m => m.user).map(m => m.text),
    ["say Hello\nquestion Continue?\nsay Done", "ask edit ran.txt", "ask edit ran.txt"]);
  const hold = crypto.randomUUID();
  await b.call("send", { chat, turn: hold, text: "question Ready?" });
  const question = await until(async () => (await b.call("live", { chat, turn: hold, offset: 0 }))?.requests[0]);
  const queued = ["First", "Remove", "Last"].map(text => ({
    chat, text: "say " + text, turn: crypto.randomUUID(), queue: true, mode: "ask", model: "fixture",
  }));
  await assert.rejects(b.call("send", { ...queued[0], model: "--flag" }), /model available/);
  for (const item of queued) await observer.call("send", item);
  await assert.rejects(b.call("send", queued[0]), /already/);
  const pending = await b.call("read", { chat });
  assert.equal(pending.turn, hold);
  assert.deepEqual(pending.queue.map(q => q.text), queued.map(q => q.text));
  await b.call("cancel", { chat, turn: queued[1].turn, queued: true });
  observer.stop();
  await b.call("question", { chat, turn: hold, request: question.id, answers: ["Yes"] });
  await until(async () => {
    const page = await b.call("read", { chat });
    return !page.turn && !page.queue.length && page.history.at(-1)?.text.includes("Last");
  });
  assert.deepEqual((await b.call("read", { chat })).history.filter(m => m.user).slice(-2).map(m => m.text),
    ["say First", "say Last"]);
  const running = crypto.randomUUID();
  await b.call("send", { chat, turn: running, text: "stream 2000" });
  await until(async () => (await b.call("live", { chat, turn: running, offset: 0 }))?.text);
  await b.call("send", { ...queued[0], turn: crypto.randomUUID(), text: "say Should not run" });
  await b.call("cancel", { chat, turn: running });
  await until(async () => (await b.call("read", { chat })).outcome?.status === "cancelled");
  assert.deepEqual((await b.call("read", { chat })).queue, []);
  const [device] = await control(directory, "devices");
  assert.equal(device.name, "Alice");
  assert.match(await cli(root, "devices", "--state", directory), new RegExp(device.id));
  assert.equal(await cli(root, "revoke", device.id, "--state", directory), "Access revoked.");
  await until(() => !laptop.connected);
  await dial(laptop.saved, "Alice", true);
  assert.equal((await b.call("list", {})).chats[0].id, chat);
});

async function sharedGit(t, grants) {
  const root = mkdtempSync(join(target, "workspaces-"));
  const checkout = join(root, "shared");
  mkdirSync(checkout);
  const git = (...args) => execute("git", args, { cwd: checkout, windowsHide: true });
  await git("init", "-q");
  writeFileSync(join(checkout, "note.txt"), "original");
  mkdirSync(join(checkout, ".ce-ade"));
  writeFileSync(join(checkout, ".ce-ade", "tasks.yml"), "Tasks:\n  Verify:\n    command: git rev-parse HEAD\n");
  await git("add", "note.txt", ".ce-ade/tasks.yml");
  await git("-c", "user.name=Host", "-c", "user.email=host@example.org", "commit", "-qm", "base");
  await git("config", "user.email", "host@example.org");
  await git("config", "user.name", "Host");
  const { directory, dev, close } = await daemonFixture(root, exe, undefined, "write", { terminal: true, tasks: ["Verify"] },
    grants);
  t.after(close);
  globalThis.document = new EventTarget();
  const full = { allow: ["agents", "approve", "write", "main", "tasks", "terminal",
    ...Object.keys(grants).filter(key => grants[key])] };
  async function dial(name, policy = full, changes = []) {
    let ready = false;
    const token = await control(directory, "invite", policy);
    const client = connectDaemon(invitation(token, dev), await identity(join(root, name)), name,
      { status: (_, online) => { ready = online; }, paired() {}, changed(batch) { changes.push(...batch); } }, dev);
    t.after(client.start());
    await until(() => ready);
    await client.call("list", {});
    return client;
  }
  const desktop = await dial("laptop");
  const mobile = await dial("phone");
  const main = (await desktop.call("list", {})).workspaces[0];
  const { chat } = await desktop.call("create", { project: 0, workspace: main.id, provider: "fake" });
  const catalog = await mobile.call("list", {});
  const workspace = catalog.chats.find(row => row.id === chat).workspace;
  assert.notEqual(workspace, main.id);
  assert.equal(catalog.workspaces.find(s => s.id === workspace).project, main.project);
  return { desktop, mobile, workspace, checkout, root, main, git, catalog, dial, chat, directory };
}

test("device policy scopes workspace IDs, actions, live events and replay", { timeout: 60000 }, async t => {
  const { desktop, workspace, main, dial, chat, directory } = await sharedGit(t,
    { commit: true, merge: true, publish: false });
  const viewer = await dial("viewer", {});
  const view = await viewer.call("list", {});
  assert.equal(view.workspaces.length, 2);
  assert.equal(view.count, 0);
  assert.deepEqual(view.providers, []);
  assert.equal(view.files, "none");
  assert.equal(view.execution.terminal, false);
  assert.equal(view.git.merge, false);
  await assert.rejects(viewer.call("read", { chat }), /denied/);
  await assert.rejects(viewer.call("create", { project: 0, provider: "fake" }), /denied/);
  await assert.rejects(viewer.call("launch", { workspace }), /denied/);
  await assert.rejects(viewer.call("entries", { workspace, path: "" }), /denied/);
  await assert.rejects(control(directory, "invite", { allow: ["publish"] }), /unavailable/);
  await assert.rejects(control(directory, "invite", { allow: ["approve"] }), /both/);
  await assert.rejects(control(directory, "invite", { workspaces: [crypto.randomUUID()] }), /registered/);
  const live = [];
  const reader = await dial("reader", { allow: ["read"], workspaces: [workspace] }, live);
  const list = await reader.call("list", {});
  assert.deepEqual(list.workspaces.map(s => s.id), [workspace]);
  assert.equal(list.workspaces[0].main, 0);
  const file = { workspace, path: "note.txt" };
  await assert.rejects(reader.call("openFile", { ...file, workspace: main.id }), /denied/);
  const { revision } = await reader.call("openFile", file);
  await assert.rejects(reader.call("save", { ...file, revision, text: "denied" }), /denied/);
  const editor = await dial("editor", { allow: ["write", "agents"] });
  const primary = { ...file, workspace: main.id };
  const original = await editor.call("openFile", primary);
  await assert.rejects(editor.call("save", { ...primary, revision: original.revision, text: "denied" }), /denied/);
  await assert.rejects(editor.call("permission", { chat, turn: "turn", request: "request", choice: "once" }), /denied/);
  await desktop.call("save", { ...primary, revision: original.revision, text: "private" });
  await editor.call("save", { ...file, revision, text: "visible" });
  await until(() => live.some(change => change.changed === workspace));
  assert.ok(live.every(change => change.changed === workspace));
  const replay = await reader.call("resume", { instance: list.instance, sequence: 0 });
  assert.deepEqual(replay.events.flatMap(e => e.changes.map(c => c.changed)), [workspace]);
  const hidden = await viewer.call("resume", { instance: view.instance, sequence: 0 });
  assert.deepEqual(hidden.events.flatMap(e => e.changes), []);
});

test("only the reviewed branch can be published, fetched, pulled and retired on the host", { timeout: 120000 }, async t => {
  const { desktop, workspace, checkout, root, git, dial } = await sharedGit(t,
    { commit: true, merge: false, publish: true, sync: true, discard: true });
  const remote = join(root, "origin.git");
  await git("init", "--bare", remote);
  await git("remote", "add", "origin", remote);
  const file = { workspace, path: "note.txt" };
  const { revision } = await desktop.call("openFile", file);
  const saved = await desktop.call("save", { ...file, revision, text: "reviewed" });
  const review = () => desktop.call("review", { workspace });
  const apply = (revision, action) => desktop.call("integrate", { workspace, revision, action });
  await apply((await review()).revision, { kind: "stage", path: file.path, revision: saved.revision });
  await apply((await review()).revision, { kind: "commit", message: "Publish from the host" });
  const ready = await review();
  await assert.rejects(apply(ready.revision, { kind: "merge" }), /authorization/);
  await apply(ready.revision, { kind: "publish" });
  assert.equal((await git("--git-dir", remote, "branch", "--format=%(refname:short)")).stdout.trim(), ready.branch);
  assert.equal((await git("--git-dir", remote, "show", ready.branch + ":note.txt")).stdout, "reviewed");
  const restricted = await dial("committer", { allow: ["commit"] });
  for (const kind of ["pull", "fetch", "discard"]) {
    await assert.rejects(restricted.call("integrate", { workspace, revision: ready.revision, action: { kind } }), /authorization/);
  }
  const contributor = join(root, "contributor");
  await git("clone", "-b", ready.branch, remote, contributor);
  writeFileSync(join(contributor, "note.txt"), "incoming");
  await git("-C", contributor, "-c", "user.name=Peer", "-c", "user.email=peer@example.org", "commit", "-am", "update");
  await git("-C", contributor, "push", "origin", ready.branch);
  const previous = await review();
  await apply(previous.revision, { kind: "fetch" });
  const incoming = await review();
  assert.match(incoming.incoming, /\+incoming/);
  assert.equal((await desktop.call("openFile", file)).text, "reviewed");
  await assert.rejects(apply(previous.revision, { kind: "pull" }), /changed/);
  await apply(incoming.revision, { kind: "pull" });
  assert.equal((await desktop.call("openFile", file)).text, "incoming");
  const clean = await review();
  assert.equal(clean.discard, true);
  await desktop.call("newFile", { workspace, path: "local.txt" });
  await assert.rejects(apply(clean.revision, { kind: "discard" }), /changed/);
  const created = await desktop.call("openFile", { workspace, path: "local.txt" });
  await desktop.call("removeFile", { workspace, path: "local.txt", revision: created.revision });
  await apply((await review()).revision, { kind: "discard" });
  assert.equal((await desktop.call("list", {})).workspaces.some(row => row.id === workspace), false);
  await assert.rejects(desktop.call("openFile", file), /denied|unavailable/);
  assert.equal((await git("show", ready.branch + ":note.txt")).stdout, "incoming");
  assert.equal(readFileSync(join(checkout, "note.txt"), "utf8"), "original");
});

test("reviewed deletions never stage a recreated file or touch Main", { timeout: 90000 }, async t => {
  const { desktop, mobile, workspace, checkout } = await sharedGit(t,
    { commit: true, merge: false, publish: false });
  const file = { workspace, path: "note.txt" };
  const remove = async () => desktop.call("removeFile", { ...file, revision: (await desktop.call("openFile", file)).revision });
  const apply = (review, kind) => mobile.call("integrate", { workspace, revision: review.revision, action: { kind, path: file.path } });
  await remove();
  const first = await mobile.call("review", { workspace });
  assert.deepEqual(first.deleted, [file.path]);
  await desktop.call("newFile", file);
  await assert.rejects(apply(first, "stageDeletion"), /changed/);
  assert.equal((await desktop.call("openFile", file)).text, "");
  assert.equal((await desktop.call("review", { workspace })).staged, "");
  await remove();
  await apply(await mobile.call("review", { workspace }), "stageDeletion");
  const staged = await desktop.call("review", { workspace });
  assert.deepEqual(staged.stagedDeletions, [file.path]);
  assert.match(staged.staged, /-original/);
  await apply(staged, "unstage");
  assert.equal((await desktop.call("review", { workspace })).staged, "");
  assert.equal(readFileSync(join(checkout, file.path), "utf8"), "original");
});

test("host-only Git workspace, shared revisions and protected Main", { timeout: 90000 }, async t => {
  const { desktop, mobile, workspace, checkout, main, git, catalog, dial } = await sharedGit(t,
    { commit: true, merge: true, publish: false });
  const large = { workspace, path: "large.txt" };
  const contents = "a😀".repeat(31500);
  await desktop.call("newFile", large);
  const empty = await desktop.call("openFile", large);
  const revision = await desktop.call("save", { ...large, revision: empty.revision, text: contents });
  assert.equal((await mobile.call("openFile", large)).text, contents);
  await desktop.call("removeFile", { ...large, revision: revision.revision });
  const file = { workspace, path: "note.txt" };
  const original = await desktop.call("openFile", file);
  const args = { ...file, revision: original.revision, text: "laptop" };
  const operation = crypto.randomUUID();
  const saved = await desktop.call("save", args, operation);
  assert.equal(await mobile.call("refreshFile", { ...file, revision: saved.revision }), null);
  assert.equal((await mobile.call("refreshFile", { ...file, revision: original.revision })).text, "laptop");
  await assert.rejects(mobile.call("inspect", { ...file, revision: original.revision, tool: "outline" }), /changed/);
  await assert.rejects(mobile.call("inspect", { ...file, revision: saved.revision, tool: "diagnostics" }), /permission/);
  assert.deepEqual((await mobile.call("inspect", { ...file, revision: saved.revision, tool: "outline" })).items, []);
  assert.deepEqual(await desktop.call("receipt", { operation }), { status: "completed" });
  assert.deepEqual(await mobile.call("receipt", { operation }), { status: "missing" });
  assert.deepEqual(await desktop.call("save", args, operation), saved);
  assert.equal((await mobile.call("openFile", file)).text, "laptop");
  await assert.rejects(mobile.call("save", { ...args, text: "stale" }), /changed/);
  assert.match(await mobile.call("diff", file), /\+laptop/);
  assert.equal((await mobile.call("changes", { workspace }))[0].path, "note.txt");
  assert.equal((await desktop.call("search", { workspace, query: "laptop", content: true })).matches[0].path, file.path);
  await assert.rejects(mobile.call("openFile", { workspace, path: "../note.txt" }), /protected/);
  await assert.rejects(mobile.call("newFile", { workspace, path: ".ce-ade/tasks.yml" }), /protected/);
  assert.equal((await mobile.call("openFile", { ...file, workspace: main.id })).text, "original");
  assert.equal((await git("status", "--porcelain")).stdout, "");
  const resume = await desktop.call("resume", { instance: catalog.instance, sequence: 0 });
  assert.equal(resume.reset, false);
  assert.ok(resume.events.some(batch => batch.changes.some(item => item.changed === workspace)));
  assert.equal((await mobile.call("resume", { instance: "old", sequence: 0 })).reset, true);
  const review = () => desktop.call("review", { workspace });
  const stage = await review();
  await desktop.call("integrate", { workspace, revision: stage.revision, action: { kind: "stage", path: file.path, revision: saved.revision } });
  const commit = { kind: "commit", message: "Host change" };
  await assert.rejects(mobile.call("integrate", { workspace, revision: stage.revision, action: commit }), /changed/);
  const firstStage = await review();
  await mobile.call("integrate", { workspace, revision: firstStage.revision, action: { kind: "unstage", path: file.path } });
  const unstaged = await review();
  assert.equal(unstaged.staged, "");
  await assert.rejects(desktop.call("integrate", { workspace, revision: firstStage.revision, action: commit }), /changed/);
  await desktop.call("integrate", { workspace, revision: unstaged.revision, action: { kind: "stage", path: file.path, revision: saved.revision } });
  const staged = await review();
  assert.match(staged.staged, /\+laptop/);
  await mobile.call("integrate", { workspace, revision: staged.revision, action: commit });
  const merge = await review();
  assert.match(merge.committed, /\+laptop/);
  assert.equal(readFileSync(join(checkout, "note.txt"), "utf8"), "original");
  await assert.rejects(mobile.call("integrate", { workspace, revision: merge.revision, action: { kind: "publish" } }), /authorization/);
  writeFileSync(join(checkout, "note.txt"), "local edit");
  await assert.rejects(desktop.call("integrate", { workspace, revision: merge.revision, action: { kind: "merge" } }), /changed/);
  assert.equal(readFileSync(join(checkout, "note.txt"), "utf8"), "local edit");
  writeFileSync(join(checkout, "note.txt"), "original");
  await desktop.call("integrate", { workspace, revision: merge.revision, action: { kind: "merge" } });
  assert.equal(readFileSync(join(checkout, "note.txt"), "utf8"), "laptop");
  const [task] = (await desktop.call("runs", { workspace })).tasks;
  assert.equal(task.name, "Verify");
  await assert.rejects(mobile.call("launch", { workspace, task: task.name, revision: "stale" }), /changed/);
  const start = { workspace, task: task.name, revision: task.revision };
  const launchId = crypto.randomUUID();
  const taskRun = await desktop.call("launch", start, launchId);
  assert.deepEqual(await desktop.call("launch", start, launchId), taskRun);
  let snapshot;
  await until(async () => {
    snapshot = (await mobile.call("runs", { workspace })).runs[0];
    return snapshot && snapshot.exit !== null;
  }).catch(error => { throw Error(error.message + " " + JSON.stringify(snapshot)); });
  assert.equal(snapshot.exit, 0, snapshot.text);
  const result = await mobile.call("runs", { workspace });
  assert.equal(result.runs.length, 1);
  const head = (await git("rev-parse", "HEAD")).stdout.trim();
  await until(async () => (await mobile.call("runs", { workspace })).runs[0].text.includes(head));
  const { id: run } = await desktop.call("launch", { workspace });
  const runner = await dial("tasks-only", { allow: ["tasks"] });
  assert.deepEqual((await runner.call("runs", { workspace })).runs.map(row => row.id), [taskRun.id]);
  await assert.rejects(runner.call("control", { workspace, run, action: { kind: "take" } }), /unavailable/);
  await assert.rejects(runner.call("launch", { workspace }), /denied/);
  const send = { workspace, run, action: { kind: "input", text: "git rev-parse HEAD\r" } };
  await assert.rejects(mobile.call("control", send), /Take control/);
  await mobile.call("control", { workspace, run, action: { kind: "take" } });
  await assert.rejects(desktop.call("control", send), /Take control/);
  await mobile.call("control", { workspace, run, action: { kind: "resize", rows: 32, cols: 120 } });
  await mobile.call("control", send);
  await until(async () => (await desktop.call("runs", { workspace })).runs[1].text.includes(head));
  await mobile.call("control", { workspace, run, action: { kind: "interrupt" } });
  await mobile.call("control", { workspace, run, action: { kind: "stop" } });
  await until(async () => (await desktop.call("runs", { workspace })).runs[1].exit !== null);
});
