import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkouts } from "./dev-pair-checkouts.mjs";
import { localOrigin, options, startPairServer } from "./dev-pair-server.mjs";
import { maxFrame } from "../companion/src/lib/protocol.ts";
import { operations } from "./ce-ade-daemon.mjs";
import { pairRuntime } from "./dev-pair-runtime.mjs";

const frontend = createRequire(new URL("../frontend/package.json", import.meta.url));
const companion = createRequire(new URL("../companion/package.json", import.meta.url));
const WS = companion("next/dist/compiled/ws/index.js");
const ts = frontend("typescript");
const origin = "http://localhost:1421";

test("pair startup waits for the native owner across rebuilds and refuses an unrelated listener", async () => {
  let attempts = 0, closed = 0, created = 0;
  const conflict = {
    connected: async () => ++attempts === 3,
    create: async () => {
      created++;
      return {
        listen: async () => { throw Error("Port 1421 is already in use"); },
        close: async () => { closed++; },
      };
    },
    wait: async () => {}, attempts: 3,
  };
  assert.equal(await pairRuntime({ ...conflict, connected: async () => true }), undefined);
  assert.equal(created, 0);
  assert.equal(await pairRuntime(conflict), undefined);
  assert.equal(closed, 1);
  await assert.rejects(pairRuntime({ ...conflict, connected: async () => false }), /native debug app/);
  assert.equal(closed, 2);
  const own = { listen: async () => {}, close: async () => assert.fail("live owned server closed") };
  assert.equal(await pairRuntime({ connected: async () => false, create: async () => own }), own);
});

test("interrupted host operations do not replay or touch a Controller checkout", async () => {
  const root = await mkdtemp(join(tmpdir(), "ce-ade-operation-"));
  const { agent, controller } = await checkouts(root);
  const original = await readFile(join(controller.project, "README.md"));
  const receipt = operations(root);
  const id = crypto.randomUUID();
  let count = 0;
  const save = async () => {
    count++;
    await writeFile(join(agent.project, "host-only.txt"), "changed");
    return { revision: "v2" };
  };
  const args = ["grant", "phone", id, { op: "save" }, save];
  const pending = receipt(...args);
  assert.equal(receipt.status("grant", "phone", id), "pending");
  assert.equal(operations(root).status("grant", "phone", id), "interrupted");
  assert.equal(receipt.status("grant", "laptop", id), "missing");
  assert.equal(receipt.status("different", "phone", id), "missing");
  await assert.rejects(operations(root)(...args), /Outcome unknown/);
  const result = await pending;
  assert.equal(operations(root).status("grant", "phone", id), "completed");
  const denied = crypto.randomUUID();
  await assert.rejects(receipt("grant", "phone", denied, {}, async () => { throw Error("denied"); }), /denied/);
  assert.equal(operations(root).status("grant", "phone", denied), "rejected");
  assert.deepEqual(await operations(root)(...args), result);
  assert.equal(count, 1);
  assert.deepEqual(await readFile(join(controller.project, "README.md")), original);
  await assert.rejects(readFile(join(controller.project, "host-only.txt")), { code: "ENOENT" });
});

async function load(file, dependencies, WebSocket = WS) {
  const source = await readFile(new URL(file, import.meta.url), "utf8");
  const js = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
  } }).outputText;
  const api = {};
  new Function("require", "exports", "WebSocket", "document", js)(
    name => dependencies[name], api, WebSocket, new EventTarget());
  return api;
}

const { relayClient } = await load("../companion/src/lib/relay.ts", { "./protocol": { maxFrame } });

test("only the injected local transport may use the exact test origin", () => {
  assert.throws(() => relayClient({ origin: localOrigin }), /HTTPS/);
  assert.throws(() => relayClient({ origin: "http://localhost:1425", development: { loopback: () => {} } }), /HTTPS/);
  assert.throws(() => options(["--hosted"], "http://host"), /HTTPS/);
  assert.throws(() => options(["--hosted"], "https://host/path"), /HTTPS/);
  assert.throws(() => options(["--scenario", "--manual"]));
  assert.equal(options([], "https://host").origin, localOrigin);
  assert.equal(options(["--manual"]).auto, false);
  assert.deepEqual(options(["--hosted"], "https://host/"), { local: false, auto: false, scenario: false, origin: "https://host" });
});

test("checkouts share history, never share edits or remotes and survive relaunch", async () => {
  const root = await mkdtemp(join(tmpdir(), "ce-ade-pair-"));
  const { controller, agent } = await checkouts(root);
  const git = (role, ...args) => execFileSync("git", ["-C", role.project, ...args], { encoding: "utf8", cwd: root }).trim();
  assert.equal(git(controller, "rev-parse", "HEAD"), git(agent, "rev-parse", "HEAD"));
  for (const side of [controller, agent]) assert.equal(git(side, "remote"), "");
  await writeFile(join(controller.project, "README.md"), "Unsaved experiment");
  await checkouts(root);
  assert.equal(await readFile(join(controller.project, "README.md"), "utf8"), "Unsaved experiment");
  assert.equal(git(agent, "status", "--porcelain"), "");
});

async function server(t, args = []) {
  const keys = { controller: randomBytes(32).toString("hex"), agent: randomBytes(32).toString("hex") };
  const events = [], restarts = [];
  const hub = await startPairServer({
    config: options(args), keys, folders: { controller: { project: "left", inbox: "one" }, agent: { project: "right", inbox: "two" } },
    port: 0, ready: event => events.push(event), restart: role => restarts.push(role),
  });
  t.after(() => hub.close());
  return { keys, events, restarts, url: "ws://127.0.0.1:" + hub.port };
}

test("control and relay upgrades reject foreign origins and unknown launch keys", async t => {
  const { url, keys } = await server(t);
  for (const route of ["/dev-pair", "/api/v3/relay"]) {
    for (const [token, site] of [["wrong", origin], [keys.controller, "https://example.invalid"]]) {
      const socket = new WS(url + route, "pair-" + token, { origin: site });
      await once(socket, "error");
      assert.notEqual(socket.readyState, WS.OPEN);
    }
  }
});

async function identity() {
  const sign = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const box = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveKey"]);
  const der = Buffer.from(await crypto.subtle.exportKey("spki", sign.publicKey));
  return { id: createHash("sha256").update(der).digest("hex"), publicKey: der.toString("base64"),
    sign: sign.privateKey, box: box.privateKey, key: Buffer.from(await crypto.subtle.exportKey("raw", box.publicKey)).toString("base64") };
}

// Use both production relay clients and the actual panel controller. Substitute
// only the native identity store, computer journal and OS socket origin.
async function desktop(t, hub, role, deferMount = false) {
  const self = await identity();
  const received = [], listeners = new Set(), stops = [];
  const changed = () => listeners.forEach(fn => fn());
  const exchange = {
    devices: [], links: new Map(), known: key => exchange.devices.some(d => d.key === key),
    paired(d) { exchange.devices.push({ ...d, id: role, rules: {} }); changed(); },
    open(link) { exchange.links.set(role, link); changed(); },
    closed(link) { if (exchange.links.get(role) === link) exchange.links.delete(role); changed(); },
    receive(_, packet) { received.push(packet); },
    update(d, patch) { Object.assign(d, patch); },
  };
  const store = { exchange, useComputers: { subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); } } };
  class Local extends WS {
    constructor(address, protocol) { super(hub.url + new URL(address).pathname, protocol, { origin }); }
  }
  const { startPair } = await load("../frontend/src/lib/dev-pair.ts", {
    "../../../companion/src/lib/relay": { identity: async () => self }, "./stores/remote-computers": store,
  }, Local);
  const pair = await startPair({ role, key: hub.keys[role] });
  const common = { self, name: role, development: pair.transport, origin: localOrigin, computers: exchange, update: pair.status };
  store.joinComputer = code => {
    const relay = relayClient({ ...common, code });
    store.joining = { relay };
    stops.push(relay.start());
  };
  const host = relayClient({ ...common, phones: [] });
  const mount = () => stops.push(pair.attach(host), host.start());
  if (!deferMount) mount();
  t.after(() => stops.forEach(stop => stop()));
  return { pair, host, mount, exchange, store, received, link: () => exchange.links.get(role) };
}

async function until(condition) {
  const end = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() >= end) assert.fail("Timed out waiting for " + condition);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

test("a control socket alone cannot mark the pair ready before Connect mounts", async t => {
  const hub = await server(t, ["--manual"]);
  const a = await desktop(t, hub, "controller");
  const b = await desktop(t, hub, "agent", true);
  await until(() => b.pair.snapshot().state.controller === "On relay");
  assert.deepEqual(hub.events, []);
  b.mount();
  await until(() => a.pair.snapshot().state.agent === "On relay");
  assert.deepEqual(hub.events, ["windows"]);
});

test("automatic pairing, permission opt-in, reconnect, loss and interrupted transfer", async t => {
  const hub = await server(t, ["--scenario"]);
  const [a, b] = await Promise.all([desktop(t, hub, "controller"), desktop(t, hub, "agent")]);
  await until(() => hub.events.includes("scenario"));
  assert.equal(a.exchange.devices.length, 1);
  assert.equal(b.exchange.devices.length, 1);
  assert.equal(b.exchange.devices[0].project, undefined);
  b.pair.enableWorkspace();
  assert.equal(b.exchange.devices[0].project, "right");
  assert.equal(b.exchange.devices[0].rules.receivePrompt, undefined);
  a.pair.send({ type: "network", loss: 100 });
  await until(() => a.pair.snapshot().network.loss === 100);
  await a.link().send({ kind: "offer", prompt: "private" }, () => true);
  a.pair.send({ type: "network", loss: 0, latency: 20, bandwidth: 256 });
  await until(() => a.pair.snapshot().network.latency === 20);
  await a.link().send({ kind: "delta", text: "secret" }, () => true);
  await until(() => b.received.length === 1);
  assert.equal(b.received[0].kind, "delta");
  assert.doesNotMatch(JSON.stringify(b.pair.snapshot()), /private|secret/);
  const old = a.link();
  b.pair.send({ type: "interrupt", value: true });
  await until(() => a.pair.snapshot().network.interrupt);
  await assert.rejects(old.send({ kind: "workspace", body: { action: { op: "write" } } }, () => true), /interrupted/);
  await until(() => a.link() && a.link() !== old && b.link());
  a.pair.send({ type: "restart", role: "agent" });
  await until(() => hub.restarts.length === 1);
  assert.deepEqual(hub.restarts, ["agent"]);
});

test("manual pairing waits for an invitation, matching codes and approval", async t => {
  const hub = await server(t, ["--manual"]);
  const [a, b] = await Promise.all([desktop(t, hub, "controller"), desktop(t, hub, "agent")]);
  await until(() => a.host.state.ready && b.host.state.ready);
  assert.equal(b.host.state.offer, undefined);
  b.host.invite(true);
  await until(() => b.host.state.offer);
  a.store.joinComputer(b.host.state.offer.code);
  await until(() => b.host.state.match && a.store.joining.relay.state.match === b.host.state.match);
  assert.equal(a.link(), undefined);
  b.host.approve(b.host.state.match, true);
  await until(() => a.link() && b.link());
});
