import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const source = await readFile(new URL("./use-app-update.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source.replaceAll("import.meta.env.DEV", "false"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});

function updater(check, startup) {
  const slots = [];
  let index = 0;
  let mounted = false;
  const modules = {
    react: {
      useState(initial) {
        const i = index++;
        if (i === slots.length) slots.push(initial);
        return [slots[i], value => { slots[i] = value; }];
      },
      useRef: current => slots[index++] ??= { current },
      useMemo: fn => fn(),
      useCallback: fn => fn,
      useEffect(effect) { if (startup && !mounted) effect(); },
    },
    "@tauri-apps/plugin-store": { LazyStore: class { async get() { return "1"; } } },
    "@tauri-apps/plugin-updater": { check },
    "./agent-client": { agentServiceStatus: async () => startup.service },
    "./workspace-state": { secondaryWindow: () => startup.secondary },
    "./git-client": { appVersion: async () => "1" },
    "./tree": { messageOf: error => error.message },
    "./use-online": { isOnline: () => !startup || startup.online, subscribeOnline() {} },
  };
  const exports = {};
  vm.runInNewContext(outputText, { exports, require: id => modules[id] });
  return () => {
    index = 0;
    const state = exports.useAppUpdate();
    mounted = true;
    return state;
  };
}

const previous = { running: true, outdated: true, version: "0", epoch: "old", turns: 2 };

test("an older running daemon prompts once on launch, even offline and idle", async () => {
  for (const turns of [0, 2]) {
    const service = { ...previous, turns };
    const render = updater(() => assert.fail("offline"), { service });
    render();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(render().daemonUpdate.service, service);
    assert.equal(render().daemonUpdate.target, "1");
    render().dismissDaemonUpdate();
    assert.equal(render().daemonUpdate, null);
  }
});

test("secondary windows, idle services without a process, and same-version builds skip the prompt", async () => {
  for (const startup of [
    { service: previous, secondary: true },
    { service: { ...previous, running: false } },
    { service: { ...previous, version: "1" } },
    { service: { ...previous, outdated: false } },
    { service: { ...previous, epoch: null } },
  ]) {
    const render = updater(null, startup);
    render();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(render().daemonUpdate, null);
  }
});

test("an app update waits for the daemon choice instead of stacking dialogs", async () => {
  const render = updater(async () => ({ version: "2" }), { service: previous, online: true });
  render();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(render().availableVersion, "2");
  assert.equal(render().open, false);
  render().dismissDaemonUpdate();
  assert.equal(render().open, true);
});

test("a manual update result opens only in the requesting window", async () => {
  const render = updater(async () => null);
  await render().checkForUpdate("settings-a");
  assert.equal(render().open, false);
  assert.equal(render().settingsDialog.owner, "settings-a");
  assert.equal(render().settingsDialog.mode, "current");
  render().dismiss();
  assert.equal(render().settingsDialog, null);
  await render().checkForUpdate();
  assert.equal(render().open, true);
  assert.equal(render().settingsDialog, null);
});

test("available update, download progress and install failure stay in Settings", async () => {
  const render = updater(async () => ({
    version: "2",
    async downloadAndInstall(progress) {
      progress({ event: "Started", data: { contentLength: 100 } });
      progress({ event: "Progress", data: { chunkLength: 20 } });
      throw new Error("Download failed");
    },
  }));
  await render().checkForUpdate("settings-b");
  assert.equal(render().settingsDialog.mode, "update");
  const install = render().install();
  assert.equal(render().settingsDialog.mode, "downloading");
  assert.equal(render().settingsDialog.progress, 20);
  await install;
  assert.equal(render().open, false);
  assert.equal(render().settingsDialog.owner, "settings-b");
  assert.equal(render().settingsDialog.mode, "error");
  assert.equal(render().settingsDialog.error, "Download failed");
});
