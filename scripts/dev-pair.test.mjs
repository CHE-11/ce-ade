import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { startDaemon, startRelay, target } from "./connect-fixture.mjs";
import { checkouts } from "./dev-pair-checkouts.mjs";
import { checkReconnect, daemonOf, localOrigin, options, pairDesktops } from "./dev-pair-connect.mjs";
import { pairRuntime } from "./dev-pair-runtime.mjs";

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

test("only the hosted pair uses another relay, and only the automatic one has a scenario", () => {
  assert.throws(() => options(["--hosted"], "http://host"), /HTTPS/);
  assert.throws(() => options(["--hosted"], "https://host/path"), /HTTPS/);
  assert.throws(() => options(["--scenario", "--manual"]), /automatic/);
  assert.throws(() => options(["--shell"]), /Use --hosted/);
  assert.equal(options([], "https://host").origin, localOrigin);
  assert.equal(options(["--manual"]).auto, false);
  assert.deepEqual(options(["--hosted"], "https://host/"), { local: false, auto: false, scenario: false, origin: "https://host" });
});

test("checkouts share history, never share edits or remotes and survive relaunch", async () => {
  const root = await mkdtemp(join(tmpdir(), "ce-ade-pair-"));
  const { pilot, host } = await checkouts(root);
  assert.deepEqual([basename(pilot.project), basename(host.project)], ["Pilot", "Host"]);
  const git = (role, ...args) => execFileSync("git", ["-C", role.project, ...args], { encoding: "utf8", cwd: root }).trim();
  assert.equal(git(pilot, "rev-parse", "HEAD"), git(host, "rev-parse", "HEAD"));
  for (const side of [pilot, host]) assert.equal(git(side, "remote"), "");
  await writeFile(join(pilot.project, "README.md"), "Unsaved experiment");
  await checkouts(root);
  assert.equal(await readFile(join(pilot.project, "README.md"), "utf8"), "Unsaved experiment");
  assert.equal(git(host, "status", "--porcelain"), "");
});

test("existing pair fixtures keep their checkout and inbox paths", async t => {
  const root = await mkdtemp(join(tmpdir(), "ce-ade-legacy-pair-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const fresh = await checkouts(root);
  for (const [role, oldName] of [["pilot", "Controller"], ["host", "Agent"]]) {
    await rename(fresh[role].project, join(root, oldName));
    await rename(fresh[role].inbox, join(root, oldName.toLowerCase() + "-inbox"));
  }
  const { pilot, host } = await checkouts(root);
  assert.deepEqual([pilot.project, pilot.inbox], [join(root, "Controller"), join(root, "controller-inbox")]);
  assert.deepEqual([host.project, host.inbox], [join(root, "Agent"), join(root, "agent-inbox")]);
});

test("two daemons pair once, keep the pairing and return after the relay or a daemon restarts", { timeout: 60_000 }, async t => {
  const root = await mkdtemp(join(target, "dev-pair-test-"));
  const relay = await startRelay();
  const project = join(root, "shared");
  mkdirSync(project);
  const start = () => Promise.all(["pilot", "host"].map(role => startDaemon(join(root, role))));
  let [pilot, host] = await start();
  const desktops = { pilot: daemonOf(pilot.home), host: daemonOf(host.home) };
  t.after(async () => {
    for (const desktop of Object.values(desktops)) desktop.close();
    await Promise.all([pilot.stop(), host.stop()]);
    relay.close();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {});
  });
  const pair = auto => pairDesktops(desktops, { origin: relay.origin, local: true, allow: relay.allow, auto, project });
  assert.equal(await pair(false), "manual");
  assert.deepEqual((await host.view()).devices, []);
  assert.equal(await pair(true), "paired");
  assert.equal(await pair(true), "saved");
  const [device] = (await host.view()).devices;
  assert.deepEqual([device.role, device.access, device.name], ["pilot", "edit", "Dev Pilot"]);
  const [peer] = (await pilot.view()).devices;
  assert.equal(peer.role, "host");
  await pilot.request({ action: "update", device: peer.id, name: "Dev Agent" });
  await host.request({ action: "update", device: device.id, name: "My laptop" });
  assert.equal(await pair(true), "saved");
  assert.equal((await pilot.view()).devices[0].name, "Dev Host");
  assert.equal((await host.view()).devices[0].name, "My laptop");
  assert.equal(basename((await host.view()).projects[0]), "shared");
  assert.equal((await pilot.view()).hosting, false);
  await checkReconnect(desktops, relay.drop);
  // A rebuilt app brings new daemons, as `Run Dev Pair` does after a Rust change.
  await Promise.all([pilot.stop(), host.stop()]);
  [pilot, host] = await start();
  for (const desktop of Object.values(desktops)) desktop.close();
  assert.equal(await pair(true), "saved");
  await checkReconnect(desktops, relay.drop);
  // Access that someone removed on the Host comes back with a new pairing only.
  await host.request({ action: "forget", device: device.id });
  await assert.rejects(checkReconnect(desktops, relay.drop), /no longer has access/);
  assert.equal(await pair(true), "paired");
  assert.equal((await pilot.view()).devices.length, 1);
});
