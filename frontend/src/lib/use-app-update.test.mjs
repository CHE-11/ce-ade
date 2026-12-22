import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const source = await readFile(new URL("./use-app-update.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source.replaceAll("import.meta.env.DEV", "false"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});

function updater(check) {
  const slots = [];
  let index = 0;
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
      useEffect() {},
    },
    "@tauri-apps/plugin-store": { LazyStore: class { async get() { return "1"; } } },
    "@tauri-apps/plugin-updater": { check },
    "./git-client": { appVersion: async () => "1" },
    "./tree": { messageOf: error => error.message },
    "./use-online": { isOnline: () => true },
  };
  const exports = {};
  vm.runInNewContext(outputText, { exports, require: id => modules[id] });
  return () => {
    index = 0;
    return exports.useAppUpdate();
  };
}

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
