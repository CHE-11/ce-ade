import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { basename, join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { exe, profile, startDaemon, startRelay, target, until } from "./connect-fixture.mjs";

const hook = registerHooks({
  resolve: (name, context, next) => next(/^\.\/\w+$/.test(name) && context.parentURL?.includes("/companion/src/lib/") ? name + ".ts" : name, context),
});
const { createWrappedSigner } = await import("../companion/src/lib/hybrid.ts");
const { connectDaemon } = await import("../companion/src/lib/daemon.ts");
const { invitation, pair, relayLink, phoneIdentity } = await import("../companion/src/lib/relay.ts");
const { daemonLink } = await import("../desktop/frontend/src/lib/connect/link.ts");
hook.deregister();
const execute = promisify(execFile);
const roots = [];
function folder(name) {
  const root = mkdtempSync(join(target, name));
  roots.push(root);
  return root;
}
after(() => {
  for (const root of roots) {
    try { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
    catch { /* A process that is still ending can hold a file. */ }
  }
});
const companion = "https://phone.example.org";
const development = { socket: origin => new WebSocket(origin.replace("http", "ws") + "/api/v5/relay") };

async function phoneKey(signer) {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  return phoneIdentity(pair, signer);
}

/** Follows one connection the way a screen does. */
async function open(t, link, peer = crypto.randomUUID()) {
  const session = { connected: false, status: "", changes: [] };
  const client = connectDaemon(link, peer, {
    status(status, connected) { Object.assign(session, { status, connected }); },
    changed(changes) { session.changes.push(...changes); },
  });
  session.stop = client.start();
  t.after(session.stop);
  await until(() => session.connected || /no longer/.test(session.status));
  return Object.assign(session, client);
}

async function pairPhone(host, access, name = "Phone", code, signer) {
  const self = await phoneKey(signer);
  const text = code ?? (await host.invite(access)).link;
  const outcome = Promise.withResolvers();
  let match, confirm;
  const cancel = pair({
    self, name, origin: host.origin, invitation: invitation(text, companion, host.origin), paired: outcome.resolve,
    update(state) {
      match = state.match ?? match;
      confirm = state.confirm;
      if (state.failed) outcome.reject(Error(state.status));
    },
  }, development);
  outcome.promise.catch(() => {});
  return { self, name, computer: outcome.promise, cancel, match: () => until(() => match), confirm: () => until(() => confirm) };
}

const connectPhone = async (t, phone) => open(t, relayLink(phone.self, phone.name, await phone.computer, development));

async function setup(t, { git = false } = {}) {
  const root = folder("connect-");
  const relay = await startRelay();
  t.after(relay.close);
  const project = join(root, "shared");
  mkdirSync(project);
  const run = (...args) => execute("git", args, { cwd: project, windowsHide: true });
  if (git) {
    await run("init", "-q", "-b", "main");
    await run("config", "user.email", "host@example.org");
    await run("config", "user.name", "Host");
    await run("config", "core.autocrlf", "false");
    writeFileSync(join(project, "note.txt"), "original");
    mkdirSync(join(project, ".ce-ade"));
    writeFileSync(join(project, ".ce-ade", "tasks.yml"), "Tasks:\n  Verify:\n    command: git rev-parse HEAD\n");
    await run("add", ".");
    await run("commit", "-qm", "base");
  }
  const host = Object.assign(await startDaemon(join(root, "host")), { origin: relay.origin });
  t.after(host.stop);
  relay.allow((await host.view()).id);
  const view = await host.configure({ name: "Office", relay: relay.origin, companion, projects: [project], hosting: true });
  assert.equal(view.status, "online");
  return { root, relay, project, host, view, git: run };
}

test("a computer registers with its allowed ID and hosting ends when it is turned off", { timeout: 60_000 }, async t => {
  const { host, project, relay, view } = await setup(t);
  assert.match(view.id, /^[a-f0-9]{64}$/);
  assert.equal(basename(view.projects[0]), "shared");
  const saved = readFileSync(join(host.state, "connect", "connect.json"), "utf8");
  assert.ok(!("credential" in JSON.parse(saved)));
  const identity = JSON.parse(readFileSync(join(host.state, "connect", "identity.json"), "utf8"));
  assert.ok(!identity.sign.d && !identity.box.d);
  const phone = await connectPhone(t, await pairPhone(host, "chat"));
  assert.equal((await host.request({ action: "configure", hosting: false })).status, "off");
  await until(() => !phone.connected);
  assert.match(phone.status, /offline/);
  await assert.rejects(host.request({ action: "pair", access: "chat" }), /Turn on/);
  assert.equal((await host.configure({ hosting: true })).status, "online");
  await until(() => phone.connected);
  assert.equal((await phone.call("list", {})).projects.length, 1);
  await assert.rejects(host.request({ action: "configure", projects: [join(project, "missing")] }), /existing project/);
  relay.drop();
  await until(async () => (await host.view()).status !== "online");
  await until(async () => (await host.view()).status === "online");
  await until(() => phone.connected);
});

test("v5 requires the pinned ML-DSA key on reconnect, including the wrapped mobile signer", { timeout: 60_000 }, async t => {
  const { host } = await setup(t);
  const signer = await createWrappedSigner();
  assert.equal(signer.key.extractable, false);
  const phone = await pairPhone(host, "chat", "Mobile", undefined, signer);
  await phone.computer;
  const wrong = await connectPhone(t, { ...phone, self: { ...phone.self, signer: await createWrappedSigner() } });
  assert.equal(wrong.connected, false);
  assert.match(wrong.status, /no longer/);
  const restored = await connectPhone(t, { ...phone, self: structuredClone(phone.self) });
  assert.equal(restored.connected, true);
  assert.equal((await host.view()).devices.length, 1);
});

test("a link pairs at once, a code needs both screens, and each works a single time", { timeout: 60_000 }, async t => {
  const { host, relay } = await setup(t);
  const { link, code } = await host.invite("chat");
  assert.match(code, /^\d{9}$/);
  assert.equal(new URL(link).origin, companion);
  assert.ok(!link.includes(relay.origin));
  const first = await pairPhone(host, "", "First", link);
  assert.equal((await first.computer).name, "Office");
  assert.equal((await host.view()).request, null);
  await assert.rejects((await pairPhone(host, "", "Late", link)).computer, /expired or/);
  await assert.rejects((await pairPhone(host, "", "Late", code)).computer, /expired or/);

  const typed = await pairPhone(host, "", "Typed", (await host.invite("edit")).code);
  const match = await typed.match();
  const request = await until(async () => (await host.view()).request);
  assert.deepEqual(request, { name: "Typed", match });
  await assert.rejects(host.request({ action: "approve", match: "00000000" }), /ended/);
  assert.equal((await host.view()).devices.length, 1);
  await host.request({ action: "approve", match });
  (await typed.confirm())();
  await typed.computer;
  assert.deepEqual((await host.view()).devices.map(d => [d.name, d.role, d.access]), [["First", "pilot", "chat"], ["Typed", "pilot", "edit"]]);

  const declined = await pairPhone(host, "", "Stranger", (await host.invite("full")).code);
  await declined.match();
  await until(async () => (await host.view()).request);
  await host.request({ action: "cancelPairing" });
  await assert.rejects(declined.computer, /declined/);
  const replaced = await host.invite("full");
  await host.invite("full");
  await assert.rejects((await pairPhone(host, "", "Stranger", replaced.link)).computer, /expired or/);
  assert.equal((await host.view()).devices.length, 2);
});

test("another computer pairs by code and by link, and works through its own daemon", { timeout: 90_000 }, async t => {
  const { root, relay, host } = await setup(t);
  const laptop = await startDaemon(join(root, "laptop"));
  t.after(laptop.stop);
  const { code, link } = await host.invite("edit");
  await assert.rejects(laptop.request({ action: "join", code }), /relay's address/);
  await assert.rejects(laptop.request({ action: "join", code: "12345" }), /9-digit/);
  await assert.rejects(host.request({ action: "join", code: link }), /this computer/);
  // A Pilot only needs the address. It never registers with the relay.
  await laptop.request({ action: "configure", name: "Laptop", relay: relay.origin });
  await laptop.request({ action: "join", code: code.replace(/(...)(...)/, "$1 $2-") });
  const request = await until(async () => (await host.view()).request);
  await until(async () => (await laptop.view()).joining.match === request.match);
  await host.request({ action: "approve", match: request.match });
  await until(async () => (await laptop.view()).joining.confirm);
  assert.equal((await laptop.view()).devices.length, 0);
  await assert.rejects(laptop.request({ action: "confirmJoin", match: "wrong" }), /changed/);
  await laptop.request({ action: "confirmJoin", match: request.match });
  const joined = await until(async () => {
    const { joining } = await laptop.view();
    return joining.closed && joining;
  });
  const [device] = (await laptop.view()).devices;
  assert.deepEqual([device.id, device.name, device.role, device.access], [joined.device, "Office", "host", null]);
  assert.equal((await laptop.view()).status, "off");

  const session = await open(t, daemonLink(laptop.request, device.id));
  const list = await session.call("list", {});
  assert.deepEqual([list.providers, list.access], [["fake"], "edit"]);
  assert.equal(list.daemonVersion, JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version);
  assert.equal((await laptop.view()).devices[0].online, true);
  const { chat } = await session.call("create", { project: 0, provider: "fake" });
  const turn = crypto.randomUUID();
  await session.call("send", { chat, turn, text: "say Hello from the office" });
  await until(async () => (await session.call("read", { chat })).outcome?.status === "done");
  await until(() => session.changes.some(change => change.changed === chat && change.history));
  relay.drop();
  await until(() => !session.connected);
  await until(() => session.connected);
  assert.match((await session.call("read", { chat })).history.at(-1).text, /Hello from the office/);

  await host.request({ action: "forget", device: (await host.view()).devices[0].id });
  await until(() => /no longer has access/.test(session.status));
  // The same computer can pair again, and a link needs no comparison.
  await laptop.request({ action: "join", code: (await host.invite("chat")).link });
  await until(async () => (await laptop.view()).joining.device === device.id);
  assert.equal((await laptop.view()).devices.length, 1);
  const again = await open(t, daemonLink(laptop.request, device.id));
  assert.equal((await again.call("list", {})).access, "chat");
  again.stop();
  await until(async () => !(await laptop.view()).devices[0].online);
});

test("two devices share turns, questions, approvals and the queue without a window", { timeout: 90_000 }, async t => {
  const { root, host, project } = await setup(t, { git: true });
  const alice = await pairPhone(host, "phone", "Alice");
  const a = await connectPhone(t, alice);
  const b = await connectPhone(t, await pairPhone(host, "chat", "Bob"));
  const list = await a.call("list", {});
  await b.call("list", {});
  const workspace = list.workspaces[0].id;
  assert.equal(list.archive, true);
  await assert.rejects(a.call("worktrees", {}), /access does not include/);
  assert.deepEqual([list.access, list.files, list.outline, list.execution.terminal, list.execution.tasks], ["phone", "none", false, false, []]);
  for (const [op, params] of [
    ["entries", { path: "" }], ["openFile", { path: "note.txt" }], ["changes", {}],
    ["review", {}], ["runs", {}], ["newFile", { path: "blocked.txt" }],
    ["control", { run: crypto.randomUUID(), action: { kind: "stop" } }],
  ]) await assert.rejects(a.call(op, { workspace, ...params }), /access does not include/);
  assert.ok(!existsSync(join(project, "blocked.txt")));
  await assert.rejects(a.call("create", { project: 1, provider: "fake" }), /unavailable/);
  await assert.rejects(a.call("create", { project: 0, provider: "shell" }), /installed/);
  await assert.rejects(a.call("shutdown", {}), /does not know/);
  await assert.rejects(a.call("launch", { workspace }), /access/);
  const operation = crypto.randomUUID();
  const create = { project: 0, provider: "fake" };
  const { chat } = await a.call("create", create, operation);
  assert.deepEqual(await a.call("create", create, operation), { chat });
  await assert.rejects(a.call("create", { ...create, project: 1 }, operation), /different request/);

  // A chat of a project that is not shared stays invisible.
  const chats = join(host.state, "chats"), hidden = "chat-" + crypto.randomUUID(), other = join(root, "private");
  mkdirSync(other);
  const record = JSON.parse(readFileSync(join(chats, chat + ".json"), "utf8"));
  writeFileSync(join(chats, hidden + ".json"), JSON.stringify({ ...record, record_id: hidden, cwd: other }));
  assert.deepEqual((await a.call("list", {})).chats.map(c => c.id), [chat]);
  await assert.rejects(a.call("read", { chat: hidden }), /unavailable/);
  await assert.rejects(a.call("send", { chat: hidden, text: "say private", turn: crypto.randomUUID() }), /unavailable/);
  await assert.rejects(a.call("archive", { chat: hidden }), /unavailable/);

  const turn = crypto.randomUUID();
  await assert.rejects(a.call("send", { chat, mode: "full-access", turn: crypto.randomUUID(), text: "say skipped" }), /Unknown host agent mode/);
  await assert.rejects(a.call("send", { chat, turn: crypto.randomUUID(), model: "--flag", text: "say skipped" }), /model available/);
  assert.deepEqual(list.models.fake, [], "a new Host has no cached models");
  assert.deepEqual(await a.call("models", { provider: "fake" }), { refreshed: true });
  const discovered = await a.call("list", {});
  assert.deepEqual(discovered.models.fake, ["fixture", "fixture-fast"]);
  assert.equal(discovered.defaultModels.fake, "fixture");
  assert.equal(discovered.modelNames.fake["fixture-fast"], "Fast fixture");
  assert.deepEqual(discovered.efforts.fake.fixture, ["high"]);
  assert.deepEqual(discovered.efforts.fake["fixture-fast"], []);
  await assert.rejects(a.call("send", { chat, turn: crypto.randomUUID(), thinking: "low", text: "say skipped" }), /thinking level/);
  await assert.rejects(a.call("send", { chat, turn: crypto.randomUUID(), model: "fixture-fast", thinking: "high", text: "say skipped" }), /thinking level/);
  await assert.rejects(a.call("models", { provider: "shell" }), /installed/);
  await assert.rejects(a.call("send", { chat, turn: crypto.randomUUID(), model: "fixture", thinking: "low", text: "say skipped" }), /thinking level/);
  await a.call("send", { chat, turn, mode: "plan", model: "fixture", thinking: "high", text: "say Hello\nquestion Continue?\nsay Done" });
  const waiting = await until(async () => {
    const live = await a.call("live", { chat, turn, offset: 0 });
    return live?.requests.length && live;
  });
  assert.equal(waiting.text, "Hello");
  assert.deepEqual(await b.call("attention", {}), { count: 1 });
  const request = waiting.requests[0].id;
  await assert.rejects(a.call("question", { chat, turn: "stale", request, answers: ["No"] }), /no longer active/);
  await assert.rejects(a.call("permission", { chat, turn, request, choice: "allowChat" }), /Allow once/);
  a.stop();
  await b.call("question", { chat, turn, request, answers: ["Yes"] });
  await until(async () => (await b.call("read", { chat })).outcome?.status === "done");
  assert.match((await b.call("read", { chat })).history.at(-1).text, /Hello.*Yes.*Done/s);
  assert.deepEqual(await b.call("attention", {}), { count: 0 });
  await assert.rejects(b.call("send", { chat, turn, text: "say Replay" }), /already sent/);

  const back = await connectPhone(t, alice);
  await back.call("list", {});
  const ran = { workspace: (await b.call("list", {})).chats[0].workspace, path: "ran.txt" };
  const spaces = (await b.call("list", {})).workspaces;
  const continuation = { provider: "fake", project: spaces.findIndex(s => s.id === ran.workspace), workspace: ran.workspace, source: chat };
  await assert.rejects(b.call("create", { ...continuation, source: hidden }), /unavailable/);
  await assert.rejects(b.call("create", { ...continuation, project: 0, workspace }), /unavailable/);
  const copy = await b.call("create", continuation);
  // The Host copies visible messages, not the prompt prefix that records invoked skills.
  const original = (await b.call("read", { chat })).history;
  assert.equal(original[0].skillCount, 0);
  assert.deepEqual((await b.call("read", copy)).history, [{ ...original[0], skillCount: null }, ...original.slice(1)]);
  for (const choice of ["deny", "once"]) {
    const turn = crypto.randomUUID();
    await b.call("send", { chat, turn, text: "ask edit ran.txt" });
    const pending = await until(async () => (await b.call("live", { chat, turn, offset: 0 }))?.requests[0]);
    assert.deepEqual([pending.kind, pending.canAllow], ["permission", true]);
    assert.deepEqual(await back.call("attention", {}), { count: 1 });
    const decisions = await Promise.allSettled([b, back].map(client => client.call("permission", { chat, turn, request: pending.id, choice })));
    assert.equal(decisions.filter(d => d.status === "fulfilled").length, 1);
    await until(async () => !(await b.call("read", { chat })).turn);
    if (choice === "deny") await assert.rejects(b.call("openFile", ran));
  }
  assert.equal((await b.call("openFile", ran)).text.trim(), "edit ran.txt");
  assert.ok(!existsSync(join(project, "ran.txt")), "the agent works in its own worktree");

  const hold = crypto.randomUUID();
  await b.call("send", { chat, turn: hold, text: "question Ready?" });
  const question = await until(async () => (await b.call("live", { chat, turn: hold, offset: 0 }))?.requests[0]);
  const queued = ["First", "Remove", "Last"].map(text => ({ chat, text: "say " + text, turn: crypto.randomUUID(), queue: true, mode: "ask", model: "fixture" }));
  await assert.rejects(b.call("send", { ...queued[0], model: "--flag" }), /model available/);
  for (const item of queued) await back.call("send", item);
  await assert.rejects(b.call("send", queued[0]), /already/);
  assert.deepEqual((await b.call("read", { chat })).queue.map(q => q.text), queued.map(q => q.text));
  await b.call("cancel", { chat, turn: queued[1].turn, queued: true });
  back.stop();
  // The rest of the queue runs although the device that sent it is gone.
  await b.call("question", { chat, turn: hold, request: question.id, answers: ["Yes"] });
  await until(async () => {
    const page = await b.call("read", { chat });
    return !page.turn && !page.queue.length && page.history.at(-1)?.text.includes("Last");
  });
  assert.deepEqual((await b.call("read", { chat })).history.filter(m => m.user).slice(-2).map(m => m.text), ["say First", "say Last"]);
  const running = crypto.randomUUID();
  await b.call("send", { chat, turn: running, text: "stream 2000" });
  await until(async () => (await b.call("live", { chat, turn: running, offset: 0 }))?.text);
  await assert.rejects(b.call("archive", { chat }), /finish/);
  await b.call("send", { ...queued[0], turn: crypto.randomUUID(), text: "say Should not run" });
  await assert.rejects(b.call("archive", { chat }), /queued/);
  await b.call("cancel", { chat, turn: running });
  await until(async () => (await b.call("read", { chat })).outcome?.status === "cancelled");
  assert.deepEqual((await b.call("read", { chat })).queue, []);
  await sleep(400);
  assert.equal((await b.call("read", { chat })).turn, null);

  const phone = await connectPhone(t, alice);
  await phone.call("list", {});
  const archiveOp = crypto.randomUUID();
  assert.deepEqual(await phone.call("archive", { chat: copy.chat }, archiveOp), { archived: true });
  assert.deepEqual(await phone.call("archive", { chat: copy.chat }, archiveOp), { archived: true });
  assert.ok(existsSync(join(chats, copy.chat + ".ce-ade-closed")));
  await until(() => b.changes.some(change => change.changed === copy.chat && change.list));
  assert.deepEqual((await b.call("list", {})).chats.map(c => c.id), [chat]);
  await assert.rejects(b.call("read", { chat: copy.chat }), /unavailable/);
});

test("sharing all follows local folders and restores manual shares", { timeout: 60_000 }, async t => {
  const { root, host, project } = await setup(t);
  const phone = await connectPhone(t, await pairPhone(host, "phone"));
  const second = join(root, "second");
  mkdirSync(second);
  const original = await phone.call("list", {});
  const view = await host.configure({ shareAll: true, localProjects: [second, second, root, join(root, "missing")] });
  assert.equal(view.shareAll, true);
  assert.deepEqual(view.projects, [second]);
  assert.deepEqual((await phone.call("list", {})).projects, [second]);
  const sync = paths => host.request({ action: "syncProjects", localProjects: paths });
  await sync([project, second]);
  assert.equal((await phone.call("list", {})).projects.length, 2);
  await sync([]);
  assert.deepEqual((await phone.call("list", {})).projects, []);
  await host.configure({ shareAll: false });
  await sync([second]);
  const restored = await phone.call("list", {});
  assert.deepEqual(restored.projects, original.projects);
  assert.deepEqual(restored.workspaces, original.workspaces);
});

test("access levels limit files, Git and programs, and a change applies at once", { timeout: 90_000 }, async t => {
  const { host } = await setup(t, { git: true });
  const phone = await connectPhone(t, await pairPhone(host, "chat"));
  const list = await phone.call("list", {});
  const main = list.workspaces[0].id;
  const { chat } = await phone.call("create", { project: 0, provider: "fake" });
  const catalog = await phone.call("list", {});
  const workspace = catalog.chats.find(row => row.id === chat).workspace;
  assert.notEqual(workspace, main);
  const { id: device } = (await host.view()).devices[0];
  const level = async access => {
    await host.request({ action: "update", device, access });
    return phone.call("list", {});
  };
  const save = async (space, text) => {
    const file = { workspace: space, path: "note.txt" };
    return phone.call("save", { ...file, revision: (await phone.call("openFile", file)).revision, text });
  };
  assert.deepEqual([catalog.files, catalog.git.commit, catalog.execution.terminal], ["read", false, false]);
  await assert.rejects(save(workspace, "no"), /access does not include/);
  const { revision } = await phone.call("review", { workspace });
  await assert.rejects(phone.call("integrate", { workspace, revision, action: { kind: "discard" } }), /access does not include/);
  const edit = await level("edit");
  assert.deepEqual([edit.files, edit.git.commit, edit.git.merge, edit.workspaces.map(s => s.writable)], ["write", true, false, [false, true]]);
  await save(workspace, "worktree");
  await assert.rejects(save(main, "no"), /access does not include/);
  await assert.rejects(phone.call("integrate", { workspace, revision, action: { kind: "merge" } }), /access does not include/);
  await assert.rejects(phone.call("launch", { workspace }), /access does not include/);
  await assert.rejects(phone.call("runs", { workspace }), /access does not include/);
  const full = await level("full");
  assert.deepEqual([full.git.merge, full.execution.terminal, full.language], [true, true, true]);
  await save(main, "main");
  await until(() => phone.changes.some(change => change.changed === main && change.files));
  assert.equal((await phone.call("runs", { workspace })).tasks[0].name, "Verify");
  const restricted = await level("phone");
  assert.deepEqual([restricted.files, restricted.execution.terminal, restricted.git.merge], ["none", false, false]);
  await assert.rejects(phone.call("runs", { workspace }), /access/);
  await assert.rejects(phone.call("openFile", { workspace, path: "note.txt" }), /access/);
  assert.equal((await phone.call("read", { chat })).workspace, workspace);
});

test("the Explorer changes and transfers files as far as the access level goes", { timeout: 90_000 }, async t => {
  const { host, project } = await setup(t, { git: true });
  const phone = await connectPhone(t, await pairPhone(host, "edit"));
  const other = await connectPhone(t, await pairPhone(host, "edit", "Other"));
  const { chat } = await phone.call("create", { project: 0, provider: "fake" });
  await other.call("list", {});
  const catalog = await phone.call("list", {});
  const [main] = catalog.workspaces, space = catalog.workspaces.find(row => row.managed);
  assert.deepEqual([catalog.explorer, catalog.images, main.branch, catalog.fastModels.fake ?? []], [true, true, "main", []]);
  assert.ok(space.branch && space.branch !== "main");
  const workspace = space.id;
  const index = async () => (await phone.call("fileIndex", { workspace })).files;
  await phone.call("newFolder", { workspace, path: "docs/deep" });
  await phone.call("movePath", { workspace, path: "note.txt", destination: "docs/deep/note.txt", replace: false });
  await phone.call("movePath", { workspace, path: "docs", destination: "papers", replace: false });
  assert.deepEqual((await index()).filter(path => path.endsWith(".txt")), ["papers/deep/note.txt"]);
  assert.deepEqual(await phone.call("stat", { workspace, path: "papers" }), { exists: true, folder: true, size: 0 });

  const PIECE = 256 * 1024, bytes = Buffer.alloc(3 * PIECE + 77, "ce-ade");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const stage = async client => {
    const upload = crypto.randomUUID(), offsets = [];
    for (let offset = 0; offset < bytes.length; offset += PIECE) offsets.push(offset);
    await Promise.all(offsets.reverse().map(offset => client.call("upload", { upload, offset, data: bytes.subarray(offset, offset + PIECE).toString("base64") })));
    return upload;
  };
  const target = { workspace, path: "assets/data.bin", size: bytes.length, sha256, replace: false };
  const upload = await stage(phone);
  await assert.rejects(other.call("place", { ...target, upload }), /incomplete/);
  await assert.rejects(phone.call("place", { ...target, upload, path: ".env" }), /protected/);
  await assert.rejects(phone.call("place", { ...target, upload, workspace: main.id }), /access does not include/);
  await phone.call("place", { ...target, upload });
  await assert.rejects(phone.call("place", { ...target, upload: await stage(phone) }), /exists/);
  await until(() => phone.changes.some(change => change.changed === workspace && change.files));
  let copy = [];
  for (let offset = 0; offset < bytes.length; offset += PIECE) {
    const part = await other.call("download", { workspace, path: target.path, offset });
    assert.equal(part.size, bytes.length);
    copy.push(Buffer.from(part.data, "base64"));
  }
  assert.ok(Buffer.concat(copy).equals(bytes));
  assert.ok(!existsSync(join(project, "assets")) && existsSync(join(project, "note.txt")));

  const image = crypto.randomUUID(), send = { chat, text: "say Seen" };
  const attach = data => phone.call("upload", { upload: image, offset: 0, data: Buffer.from(data, "latin1").toString("base64") });
  await attach("not an image");
  await assert.rejects(phone.call("send", { ...send, turn: crypto.randomUUID(), images: [image] }), /PNG/);
  await attach("\u0089PNG\r\n\u001a\n      ");
  await assert.rejects(phone.call("send", { ...send, turn: crypto.randomUUID(), fast: true }), /fast mode/);
  await phone.call("upload", { upload: image, offset: 0 });
  await assert.rejects(phone.call("send", { ...send, turn: crypto.randomUUID(), images: [image] }), /missing/);

  const device = (await host.view()).devices.find(row => row.name === "Phone").id;
  await host.request({ action: "update", device, access: "chat" });
  assert.equal((await phone.call("stat", { workspace, path: target.path })).size, bytes.length);
  for (const [op, params] of [["newFolder", { path: "no" }], ["removePath", { path: "assets" }],
    ["movePath", { path: "assets", destination: "no", replace: false }], ["place", { ...target, upload, path: "no" }]]) {
    await assert.rejects(phone.call(op, { workspace, ...params }), /access does not include/);
  }
  await host.request({ action: "update", device, access: "phone" });
  for (const [op, params] of [["stat", { workspace, path: "papers" }], ["fileIndex", { workspace }], ["download", { workspace, path: target.path, offset: 0 }],
    ["upload", { upload, offset: 0, data: "" }], ["send", { ...send, turn: crypto.randomUUID(), images: [] }]]) {
    await assert.rejects(phone.call(op, params), /access does not include/);
  }
});

test("agents only read a folder without Git, unless the device has full control", { timeout: 60_000 }, async t => {
  const { host, project } = await setup(t);
  const owner = await connectPhone(t, await pairPhone(host, "full", "Owner"));
  const guest = await connectPhone(t, await pairPhone(host, "edit", "Guest"));
  const guestId = (await host.view()).devices.find(device => device.name === "Guest").id;
  const { chat } = await guest.call("create", { project: 0, provider: "fake" });
  const file = join(project, "ran.txt");
  const send = async (client, values) => {
    const turn = crypto.randomUUID();
    await client.call("send", { chat, turn, ...values });
    return turn;
  };
  const ended = () => until(async () => !(await owner.call("read", { chat })).turn);
  for (const access of ["edit", "chat", "phone"]) {
    await host.request({ action: "update", device: guestId, access });
    // A provider that never asks gets the same limit, because the whole turn is read-only.
    await send(guest, { text: "ask edit ran.txt" });
    await ended();
    assert.ok(!existsSync(file), access);
    await assert.rejects(send(guest, { mode: "build", text: "say no" }), /Full control/);
  }
  const turn = await send(owner, { text: "ask edit ran.txt" });
  const request = client => until(async () => (await client.call("live", { chat, turn, offset: 0 }))?.requests[0]);
  const seen = await request(guest);
  assert.deepEqual([seen.canAllow, (await request(owner)).canAllow, "fullCanAllow" in seen], [false, true, false]);
  assert.equal((await guest.call("list", {})).chats[0].requests[0].canAllow, false);
  await assert.rejects(guest.call("permission", { chat, turn, request: seen.id, choice: "once" }));
  assert.ok(!existsSync(file));
  await owner.call("permission", { chat, turn, request: seen.id, choice: "once" });
  await ended();
  assert.equal(readFileSync(file, "utf8").trim(), "edit ran.txt");
});

test("a phone answers what a chat in this computer's own window asks", { timeout: 60_000 }, async t => {
  const { host, project } = await setup(t);
  const phone = await connectPhone(t, await pairPhone(host, "phone"));
  const { chat } = await phone.call("create", { project: 0, provider: "fake" });
  const session = JSON.parse(readFileSync(join(host.state, "chats", chat + ".json"), "utf8")).name;
  const ran = () => existsSync(join(project, "ran.txt")) ? readFileSync(join(project, "ran.txt"), "utf8").trim().split("\n") : [];
  // The same message that a window sends. Full Access asks here only about what the user listed.
  const start = async (prompt, window = true) => {
    const turn = crypto.randomUUID();
    await host.call({ op: "prompt", spec: { turn, chat, provider: "fake", cwd: project, text: prompt, access: "full", rules: { window, worktree: null, memory: {},
      request: { turnId: turn, project, agent: "fake", session, recordId: chat, prompt, permissionMode: "full-access", alwaysAsk: ["cargo", "npm"] } } } });
    return turn;
  };
  const asked = (turn, seen) => until(async () => {
    const request = (await phone.call("live", { chat, turn, offset: 0 }))?.requests[0];
    return request && request.id !== seen && request;
  });
  const answer = (turn, request, choice) => phone.call("permission", { chat, turn, request: request.id, choice });
  const ended = () => until(async () => !(await phone.call("read", { chat })).turn);

  let turn = await start("ask cargo one\nask cargo two\nask cargo three\nask cargo four");
  const first = await asked(turn);
  assert.deepEqual([first.canAllow, first.choices, "window" in first], [true, ["once", "deny", "allowTurn", "alwaysProject", "never"], false]);
  assert.deepEqual((await phone.call("list", {})).chats[0].requests[0].choices, first.choices);
  for (const choice of ["alwaysAny", "allowChat", "anything"]) await assert.rejects(answer(turn, first, choice), /cannot give that answer/);
  await answer(turn, first, "once");
  const second = await asked(turn, first.id);
  await answer(turn, second, "deny");
  await answer(turn, await asked(turn, second.id), "allowTurn");
  await ended();
  assert.deepEqual(ran(), ["cargo one", "cargo three", "cargo four"]);

  // Allowing the turn ended with it. These two answers stay with the project.
  turn = await start("ask cargo one\nask npm one");
  const always = await asked(turn);
  await answer(turn, always, "alwaysProject");
  await answer(turn, await asked(turn, always.id), "never");
  await ended();
  const saved = JSON.parse(readFileSync(join(project, ".ce-ade", "permissions.json"), "utf8"));
  assert.deepEqual([saved.allow.length, saved.deny.length], [1, 1]);
  await start("ask cargo one\nask npm one");
  await ended();
  assert.deepEqual(ran(), ["cargo one", "cargo three", "cargo four", "cargo one", "cargo one"]);

  // The phone's own limit still holds for a turn that another device started.
  turn = await start("ask cargo other", false);
  const other = await asked(turn);
  assert.deepEqual([other.canAllow, other.choices], [false, ["deny"]]);
  await assert.rejects(answer(turn, other, "once"), /server desktop/);
  await assert.rejects(answer(turn, other, "alwaysProject"), /cannot give that answer/);
  await answer(turn, other, "deny");
  await ended();
  assert.equal(ran().length, 5);
});

test("worktrees report shared changes against main, not the upstream or the selected chat", { timeout: 60_000 }, async t => {
  const { root, host, project, git } = await setup(t, { git: true });
  const desktop = await connectPhone(t, await pairPhone(host, "chat", "Pilot"));
  const [main] = (await desktop.call("list", {})).workspaces;
  const rows = () => desktop.call("worktrees", {});
  assert.deepEqual(await rows(), [{ id: main.id, managed: false, project: "shared", branch: "main", dirty: false, ahead: false }]);
  await assert.rejects(desktop.call("worktrees", { path: project }), /does not know/);
  await git("worktree", "add", "-q", "-b", "private", join(root, "unshared"));
  writeFileSync(join(root, "unshared", "private.txt"), "not shared");
  await desktop.call("create", { project: 0, workspace: main.id, provider: "fake" });
  const worktrees = await rows();
  assert.equal(worktrees.length, 2, "unshared checkouts must not appear");
  const checkout = worktrees.find(row => row.managed);
  assert.ok(checkout && !checkout.dirty && !checkout.ahead);
  await git("commit", "-qm", "Advance main", "--allow-empty");
  assert.equal((await rows()).find(row => row.managed).ahead, false, "behind only");
  assert.equal((await desktop.call("review", { workspace: checkout.id })).committed, "");
  await git("switch", "-qc", "topic");
  writeFileSync(join(project, "new.txt"), "new work");
  assert.equal((await rows())[0].dirty, true, "untracked");
  await git("add", "new.txt");
  assert.equal((await rows())[0].dirty, true, "staged");
  await git("commit", "-qm", "On topic only");
  assert.deepEqual((await rows()).map(row => [row.dirty, row.ahead]), [[false, true], [false, false]]);
  const preview = await desktop.call("review", { workspace: main.id });
  assert.match(preview.committed, /\+new work/);
  assert.equal(preview.commit, false);
});

test("reviewed changes merge, publish and retire without touching anything else", { timeout: 120_000 }, async t => {
  const { root, host, project, git } = await setup(t, { git: true });
  const desktop = await connectPhone(t, await pairPhone(host, "full", "Desktop"));
  const mobile = await connectPhone(t, await pairPhone(host, "full", "Phone"));
  const main = (await desktop.call("list", {})).workspaces[0];
  const { chat } = await desktop.call("create", { project: 0, workspace: main.id, provider: "fake" });
  const catalog = await mobile.call("list", {});
  const workspace = catalog.chats.find(row => row.id === chat).workspace;
  const review = () => desktop.call("review", { workspace });
  const apply = (client, revision, action) => client.call("integrate", { workspace, revision, action });

  // Characters outside the BMP cross the boundaries of the pieces.
  const large = { workspace, path: "large.txt" }, contents = "a😀".repeat(31500);
  await desktop.call("newFile", large);
  const written = await desktop.call("save", { ...large, revision: (await desktop.call("openFile", large)).revision, text: contents });
  assert.equal((await mobile.call("openFile", large)).text, contents);
  await desktop.call("removeFile", { ...large, revision: written.revision });

  const file = { workspace, path: "note.txt" };
  const original = await desktop.call("openFile", file);
  const args = { ...file, revision: original.revision, text: "laptop" }, operation = crypto.randomUUID();
  const saved = await desktop.call("save", args, operation);
  assert.deepEqual(await desktop.call("save", args, operation), saved);
  assert.deepEqual(await desktop.call("receipt", { operation }), { status: "completed" });
  assert.deepEqual(await mobile.call("receipt", { operation }), { status: "missing" });
  assert.equal(await mobile.call("refreshFile", { ...file, revision: saved.revision }), null);
  await assert.rejects(mobile.call("save", { ...args, text: "stale" }), /changed/);
  assert.match(await mobile.call("diff", file), /\+laptop/);
  assert.equal((await desktop.call("search", { workspace, query: "laptop", content: true })).matches[0].path, file.path);
  await assert.rejects(mobile.call("openFile", { workspace, path: "../note.txt" }), /protected/);
  await assert.rejects(mobile.call("newFile", { workspace, path: ".ce-ade/tasks.yml" }), /protected/);
  assert.equal((await git("status", "--porcelain")).stdout, "");
  const resume = await desktop.call("resume", { instance: catalog.instance, sequence: 0 });
  assert.ok(!resume.reset && resume.events.some(batch => batch.changes.some(item => item.changed === workspace)));
  assert.equal((await mobile.call("resume", { instance: "old", sequence: 0 })).reset, true);

  const stage = await review();
  await apply(desktop, stage.revision, { kind: "stage", path: file.path, revision: saved.revision });
  const commit = { kind: "commit", message: "Host change" };
  await assert.rejects(apply(mobile, stage.revision, commit), /changed/);
  await apply(mobile, (await review()).revision, commit);
  const ready = await review();
  assert.match(ready.committed, /\+laptop/);
  const summary = async () => (await desktop.call("worktrees", {})).find(row => row.id === workspace);
  assert.equal((await summary()).ahead, true);
  writeFileSync(join(project, "note.txt"), "local edit");
  await assert.rejects(apply(desktop, ready.revision, { kind: "merge" }), /changed/);
  writeFileSync(join(project, "note.txt"), "original");

  const remote = join(root, "origin.git");
  await git("init", "-q", "--bare", remote);
  await git("remote", "add", "origin", remote);
  await apply(desktop, (await review()).revision, { kind: "publish" });
  assert.equal((await git("--git-dir", remote, "show", ready.branch + ":note.txt")).stdout, "laptop");
  await apply(desktop, (await review()).revision, { kind: "merge" });
  assert.equal(readFileSync(join(project, "note.txt"), "utf8"), "laptop");
  assert.equal((await summary()).ahead, false);

  const [task] = (await desktop.call("runs", { workspace })).tasks;
  await assert.rejects(mobile.call("launch", { workspace, task: task.name, revision: "stale" }), /changed/);
  await desktop.call("launch", { workspace, task: task.name, revision: task.revision });
  const head = (await git("rev-parse", "HEAD")).stdout.trim();
  await until(async () => (await mobile.call("runs", { workspace })).runs[0].text.includes(head));
  const { id: run } = await desktop.call("launch", { workspace });
  const send = { workspace, run, action: { kind: "input", text: "git rev-parse HEAD\r" } };
  await assert.rejects(mobile.call("control", send), /Take control/);
  await mobile.call("control", { workspace, run, action: { kind: "take" } });
  await mobile.call("control", send);
  await until(async () => (await desktop.call("runs", { workspace })).runs[1].text.includes(head));
  await mobile.call("control", { workspace, run, action: { kind: "stop" } });
  await until(async () => (await desktop.call("runs", { workspace })).runs[1].exit !== null);
  const clean = await review();
  assert.equal(clean.discard, true);
  await apply(desktop, clean.revision, { kind: "discard" });
  assert.ok(!(await desktop.call("list", {})).workspaces.some(row => row.id === workspace));
  assert.equal(await summary(), undefined);
});

test("turning remote access off ends the terminals that a device opened", { timeout: 60_000 }, async t => {
  const { root, host, project } = await setup(t);
  const beat = join(root, "beat.txt");
  writeFileSync(join(project, "beat.mjs"), `import { writeFileSync } from "node:fs";
setInterval(() => writeFileSync(${JSON.stringify(beat)}, String(Date.now())), 50);
setTimeout(() => process.exit(), 40_000);`);
  const phone = await connectPhone(t, await pairPhone(host, "full"));
  const workspace = (await phone.call("list", {})).workspaces[0].id;
  const { id: run } = await phone.call("launch", { workspace });
  await phone.call("control", { workspace, run, action: { kind: "input", text: "node beat.mjs\r" } });
  await until(() => existsSync(beat));
  await host.request({ action: "configure", hosting: false });
  // The program writes every 50 ms while it lives.
  await until(async () => {
    const last = readFileSync(beat, "utf8");
    await sleep(500);
    return last && readFileSync(beat, "utf8") === last;
  });
});

test("projects can change while work continues, and a restarted daemon hosts again", { timeout: 90_000 }, async t => {
  const { root, host, project } = await setup(t);
  const phone = await pairPhone(host, "phone");
  const session = await connectPhone(t, phone);
  await session.call("list", {});
  const { chat } = await session.call("create", { project: 0, provider: "fake" });
  const turn = crypto.randomUUID();
  await session.call("send", { chat, turn, text: "question Wait?" });
  await until(async () => (await session.call("live", { chat, turn, offset: 0 }))?.requests.length);
  await session.call("send", { chat, turn: crypto.randomUUID(), text: "say Queued", queue: true });
  const second = join(root, "second");
  mkdirSync(second);
  await host.request({ action: "configure", projects: [project, second] });
  assert.equal((await session.call("list", {})).projects.length, 2);
  const live = await session.call("live", { chat, turn, offset: 0 });
  assert.equal((await session.call("read", { chat })).queue.length, 1);
  await host.request({ action: "configure", projects: [second] });
  assert.equal((await session.call("list", {})).chats.length, 0);
  await assert.rejects(session.call("question", { chat, turn, request: live.requests[0].id, answers: ["Yes"] }), /unavailable/);
  await host.request({ action: "configure", projects: [project] });
  await session.call("question", { chat, turn, request: live.requests[0].id, answers: ["Yes"] });
  await until(async () => (await session.call("read", { chat })).history.at(-1)?.text.includes("Queued"));

  await host.configure({ shareAll: true, localProjects: [project, second] });
  await host.stop();
  await until(() => !session.connected);
  const restarted = await startDaemon(join(root, "host"));
  t.after(restarted.stop);
  await until(async () => (await restarted.view()).status === "online");
  await until(() => session.connected);
  const resumed = await session.call("list", {});
  assert.equal(resumed.chats[0].id, chat);
  assert.equal(resumed.access, "phone");
  assert.equal(resumed.projects.length, 2);
  assert.equal((await restarted.view()).shareAll, true);
  await restarted.configure({ shareAll: false });
  assert.deepEqual((await session.call("list", {})).projects, [project]);
});

test("the command line hosts, pairs and stops outside the checkout", { timeout: 90_000 }, async t => {
  const root = folder("connect cli-");
  const relay = await startRelay();
  t.after(relay.close);
  const { env, home } = profile(root);
  mkdirSync(join(root, "shared"));
  const cli = async (args, extra) => (await execute(exe, ["daemon", ...args], { cwd: root, env: { ...env, ...extra }, windowsHide: true, timeout: 40_000 })).stdout.trim();
  assert.match(await cli(["--help"]), /Usage: ce-ade daemon/);
  await assert.rejects(cli(["start", "--shell"]), /Unknown option/);
  relay.allow(await cli(["id"]));
  const start = await cli(["start", "--relay", relay.origin, "--companion", companion, "--project", "shared", "--name", "Server"]);
  const { control } = await import("./connect-fixture.mjs");
  const daemon = await control(home);
  t.after(async () => {
    await daemon.call({ op: "shutdown", force: true }).catch(() => {});
    daemon.close();
  });
  assert.match(start, /Server: Connected to/);
  assert.match(await cli(["id"]), /^[a-f0-9]{64}$/);
  // Closing a window asks for the same shutdown.
  await assert.rejects(daemon.call({ op: "shutdown", force: true, automatic: true }), /remote computers/);
  await daemon.request({ action: "pair", access: "chat" });
  const { link } = await until(async () => (await daemon.request({ action: "state" })).invite);
  await (await pairPhone({ origin: relay.origin }, "", "Phone", link)).computer;
  const devices = await cli(["devices"]);
  assert.match(devices, /pilot\s+chat\s+Phone/);
  const id = devices.slice(0, 16);
  await cli(["access", id, "full"]);
  assert.match(await cli(["devices"]), /full/);
  await cli(["forget", id]);
  assert.equal(await cli(["devices"]), "");
  await cli(["stop"]);
  assert.match(await cli(["status"]), /Remote access is off/);
});
