import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
  const { controller, agent } = await checkouts(root);
  const git = (role, ...args) => execFileSync("git", ["-C", role.project, ...args], { encoding: "utf8", cwd: root }).trim();
  assert.equal(git(controller, "rev-parse", "HEAD"), git(agent, "rev-parse", "HEAD"));
  for (const side of [controller, agent]) assert.equal(git(side, "remote"), "");
  await writeFile(join(controller.project, "README.md"), "Unsaved experiment");
  await checkouts(root);
  assert.equal(await readFile(join(controller.project, "README.md"), "utf8"), "Unsaved experiment");
  assert.equal(git(agent, "status", "--porcelain"), "");
});

test("two daemons pair once, keep the pairing and return after the relay or a daemon restarts", { timeout: 60_000 }, async t => {
  const root = await mkdtemp(join(target, "dev-pair-test-"));
  const relay = await startRelay();
  const project = join(root, "shared");
  mkdirSync(project);
  let [controller, agent] = await Promise.all(["controller", "agent"].map(role => startDaemon(join(root, role))));
  const desktops = { controller: daemonOf(controller.home), agent: daemonOf(agent.home) };
  t.after(async () => {
    for (const desktop of Object.values(desktops)) desktop.close();
    await Promise.all([controller.stop(), agent.stop()]);
    relay.close();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {});
  });
  const pair = auto => pairDesktops(desktops, { origin: relay.origin, local: true, allow: relay.allow, auto, project });
  assert.equal(await pair(false), "manual");
  assert.deepEqual((await agent.view()).devices, []);
  assert.equal(await pair(true), "paired");
  assert.equal(await pair(true), "saved");
  const [device] = (await agent.view()).devices;
  assert.deepEqual([device.role, device.access], ["controller", "edit"]);
  assert.equal(basename((await agent.view()).projects[0]), "shared");
  assert.equal((await controller.view()).hosting, false);
  await checkReconnect(desktops, relay.drop);
  // A rebuilt app brings new daemons, as `Run Dev Pair` does after a Rust change.
  await Promise.all([controller.stop(), agent.stop()]);
  [controller, agent] = await Promise.all(["controller", "agent"].map(role => startDaemon(join(root, role))));
  for (const desktop of Object.values(desktops)) desktop.close();
  assert.equal(await pair(true), "saved");
  await checkReconnect(desktops, relay.drop);
  // Access that someone removed on the Agent comes back with a new pairing only.
  await agent.request({ action: "forget", device: device.id });
  await assert.rejects(checkReconnect(desktops, relay.drop), /no longer has access/);
  assert.equal(await pair(true), "paired");
  assert.equal((await controller.view()).devices.length, 1);
});
