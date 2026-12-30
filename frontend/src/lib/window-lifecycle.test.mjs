import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const source = await readFile(new URL("./window-lifecycle.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});

async function close({
  lastWorkspace = true, saving = false, discard = true, files = true,
  daemonTurns = 0, daemonChoice = "keep", chatBusy = false,
} = {}) {
  const calls = [];
  let request;
  const host = {
    onCloseRequested(callback) { request = callback; return Promise.resolve(() => {}); },
    destroy() { calls.push("destroy"); },
  };
  const modules = {
    "@tauri-apps/api/window": { getCurrentWindow: () => host },
    "@tauri-apps/plugin-dialog": { confirm: () => discard },
    "./git-client": { runaway: async action => calls.push("runaway:"+action), windowActivity: () => ({ busy: true, unsavedDraft: true, lastWorkspace }) },
    "./workspace-state": { flushWorkspaceState: () => calls.push("save") },
    "./agent-client": {
      agentServiceStatus: async () => ({ turns: daemonTurns }),
      stopAgentService: async () => { calls.push("stop"); },
      prepareAgentClose: async (keep) => { calls.push(keep ? "keep" : "kill-exit"); },
    },
    "./daemon-close": {
      askDaemonClose: async (turns) => { calls.push("ask:" + turns); return daemonChoice; },
    },
  };
  const exports = {};
  const window = new EventTarget();
  window.addEventListener("check-window-close", event => {
    if (saving || chatBusy || (!daemonTurns && !event.detail.exiting)) event.preventDefault();
  });
  vm.runInNewContext(outputText, { exports, window, CustomEvent, require: id => modules[id] });
  exports.installWindowClose(() => true, () => files, () => calls.push("blocked"));
  await request({ preventDefault() {} });
  return calls;
}

test("the last workspace can exit with active conversations after saving", async () => {
  assert.deepEqual(await close(), ["runaway:exit", "save", "destroy"]);
  assert.deepEqual(await close({ lastWorkspace: false }), ["blocked"]);
});

test("pending writes and cancelled prompts preserve the running window", async () => {
  assert.deepEqual(await close({ saving: true }), ["blocked"]);
  assert.deepEqual(await close({ discard: false }), []);
  assert.deepEqual(await close({ files: false }), []);
});

test("running daemon turns ask whether to keep or kill the daemon", async () => {
  assert.deepEqual(await close({ daemonTurns: 2, daemonChoice: "keep" }), ["ask:2", "runaway:exit", "keep", "save", "destroy"]);
  assert.deepEqual(await close({ daemonTurns: 1, daemonChoice: "kill" }), ["ask:1", "runaway:exit", "stop", "kill-exit", "save", "destroy"]);
  assert.deepEqual(await close({ daemonTurns: 2, daemonChoice: "cancel" }), ["ask:2"]);
});

test("a remaining window can close while daemon turns keep running", async () => {
  assert.deepEqual(
    await close({ lastWorkspace: false, daemonTurns: 2, daemonChoice: "keep" }),
    ["ask:2", "keep", "save", "destroy"],
  );
  assert.deepEqual(await close({ lastWorkspace: false, daemonTurns: 2, chatBusy: true }), ["blocked"]);
});
