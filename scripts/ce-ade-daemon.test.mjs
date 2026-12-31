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
import { access, control, identity, serve } from "./ce-ade-daemon.mjs";

const target = fileURLToPath(new URL("../src-tauri/target/", import.meta.url));
const exe = join(target, "debug", process.platform === "win32" ? "ce-ade.exe" : "ce-ade");
const hook = registerHooks({
  resolve(name, context, next) {
    return next(name.endsWith("/lib/relay") ? name + ".ts" : name, context);
  },
});
const { connectDaemon, invitation } = await import("../frontend/src/lib/remote/daemon.ts");
hook.deregister();

const execute = promisify(execFile);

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
  assert.match(await cli(cwd, "--help"), /serve --relay/);
  assert.match(await cli(cwd, "id", "--state", state), /^[0-9a-f]{64}$/);
  assert.equal(await cli(cwd, "--state", state, "id"), (await identity(join(cwd, state))).id);
  await assert.rejects(cli(cwd, "token", "--state", state), { code: 1, stderr: /Start the daemon/ });
  await assert.rejects(cli(cwd, "serve", "--relay", "http://relay.invalid", "--project", ".", "--state", state),
    { code: 1, stderr: /HTTPS relay/ });
  await assert.rejects(cli(cwd, "serve", "--relay", "https://relay.invalid", "--project", "daemon", "--project", "./daemon", "--state", state),
    { code: 1, stderr: /Use distinct project folders/ });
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
  const token = await cli(root, "token", "--state", directory);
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
  assert.equal(list.projects.length, 1);
  await assert.rejects(a.call("create", { project: 1, provider: "fake" }), /unavailable/);
  await assert.rejects(a.call("create", { project: 0, provider: "shell" }), /installed/);
  await assert.rejects(a.call("shutdown", {}), /Invalid/);
  const { chat } = await a.call("create", { project: 0, provider: "fake" });
  const folder = process.platform === "win32" ? "ce-ade-dev" : ".ce-ade-dev";
  const dir = join(root, folder, "state-dev", "chats");
  const hidden = "chat-" + crypto.randomUUID();
  const record = JSON.parse(readFileSync(join(dir, chat + ".json"), "utf8"));
  writeFileSync(join(dir, hidden + ".json"), JSON.stringify({ ...record, record_id: hidden, cwd: other }));
  assert.deepEqual((await a.call("list", {})).chats.map(c => c.id), [chat]);
  await assert.rejects(a.call("read", { chat: hidden }), /unavailable/);
  await assert.rejects(a.call("send", { chat: hidden, text: "say private", turn: crypto.randomUUID() }), /unavailable/);
  const turn = crypto.randomUUID();
  await a.call("send", { chat, turn, text: "say Hello\nquestion Continue?\nsay Done" });
  await until(() => a.changes.some(event => event.changed === chat && event.history));
  const waiting = await until(async () => {
    const row = await a.call("live", { chat, turn, offset: 0 });
    return row?.requests.length && row;
  });
  assert.equal(waiting.text, "Hello");
  assert.deepEqual(waiting.requests[0].questions[0].options, ["Yes", "No"]);
  const next = await a.call("live", { chat, turn, offset: waiting.offset });
  assert.equal(next.prompt, "");
  assert.equal(next.text, "");
  const request = waiting.requests[0].id;
  await assert.rejects(a.call("question", { chat, turn: "stale", request, answers: ["No"] }), /no longer active/);
  await assert.rejects(a.call("permission", { chat, turn, request, choice: "allowChat" }), /Allow once/);
  await assert.rejects(a.call("question", { chat, turn, request, answers: ["x".repeat(8001)] }), /Invalid remote answer/);
  a.stop();
  const b = await dial(a.saved, "Alice");
  assert.equal((await b.call("read", { chat })).turn, turn);
  await b.call("question", { chat, turn, request, answers: ["Yes"] });
  await until(async () => !(await b.call("read", { chat })).turn);
  const history = await b.call("read", { chat });
  assert.match(history.history.at(-1).text, /Hello.*Yes.*Done/s);
  await assert.rejects(b.call("send", { chat, turn, text: "say Replay" }), /already sent/);
  for (const choice of ["deny", "once"]) {
    const turn = crypto.randomUUID();
    await b.call("send", { chat, turn, text: "ask edit ran.txt" });
    const pending = await until(async () => (await b.call("live", { chat, turn, offset: 0 }))?.requests[0]);
    assert.equal(pending.kind, "permission");
    assert.equal(pending.canAllow, true);
    await b.call("permission", { chat, turn, request: pending.id, choice });
    await until(async () => !(await b.call("read", { chat })).turn);
    await assert.rejects(b.call("permission", { chat, turn, request: pending.id, choice }), /no longer active/);
    if (choice === "deny") assert.throws(() => readFileSync(join(project, "ran.txt")), /ENOENT/);
  }
  assert.equal(readFileSync(join(project, "ran.txt"), "utf8").trim(), "edit ran.txt");
  const saved = (await b.call("read", { chat })).history;
  assert.deepEqual(saved.filter(m => m.user).map(m => m.text),
    ["say Hello\nquestion Continue?\nsay Done", "ask edit ran.txt", "ask edit ran.txt"]);
  const running = crypto.randomUUID();
  await b.call("send", { chat, turn: running, text: "stream 2000" });
  await until(async () => (await b.call("live", { chat, turn: running, offset: 0 }))?.text);
  await b.call("cancel", { chat, turn: running });
  await until(async () => (await b.call("read", { chat })).outcome?.status === "cancelled");
  const [device] = await control(directory, "devices");
  assert.equal(device.name, "Alice");
  assert.match(await cli(root, "devices", "--state", directory), new RegExp(device.id));
  assert.equal(await cli(root, "revoke", device.id, "--state", directory), "Access revoked.");
  await until(() => !b.connected);
  await dial(b.saved, "Alice", true);
});
