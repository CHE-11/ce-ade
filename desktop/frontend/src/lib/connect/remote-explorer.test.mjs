import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

async function load(name, mocks = {}) {
  const source = await readFile(new URL(name, import.meta.url), "utf8");
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const api = {};
  new Function("require", "exports", js)(path => mocks[path] ?? {}, api);
  return api;
}
const create = { create: init => {
  let state = init();
  return { getState: () => state, setState: (next, replace) => {
    const value = typeof next === "function" ? next(state) : next;
    state = replace ? value : { ...state, ...value };
  } };
} };
const files = await load("./agent-files.ts", { zustand: create, "../paths": { fileName: path => path.split("/").at(-1) } });
const transfers = await load("./transfers.ts", { zustand: create });
const presets = await load("./host-presets.ts", { "../agent-models": {
  BUILTIN_AGENTS: ["claude", "codex", "gemini"],
  selectableAgents: (known, enabled) => known.filter(name => !enabled || enabled.includes(name)),
} });

test("a large tree asks for a few folders at a time and survives a failure", async () => {
  const run = files.limited(2);
  let active = 0, most = 0, done = 0;
  const results = await Promise.allSettled(Array.from({ length: 9 }, (_, i) => run(async () => {
    most = Math.max(most, ++active);
    await new Promise(resolve => setTimeout(resolve, 2));
    active--;
    if (i === 3) throw Error("offline");
    done++;
  })));
  assert.deepEqual([most, done, results[3].status], [2, 8, "rejected"]);
});

test("Git codes become the Explorer's own states", () => {
  assert.deepEqual(["??", "M", " M", "A", "D", "R", "UU", "AA"].map(files.gitStatus),
    ["untracked", "modified", "modified", "added", "deleted", "renamed", "unmerged", "unmerged"]);
});

test("a file travels in pieces, and a failed one is given up", async () => {
  const size = transfers.PIECE * 4 + 5, calls = [];
  const client = { call: async (op, params) => { calls.push({ op, ...params }); } };
  let sent = 0;
  await transfers.stage(client, async offset => "piece" + offset, size, new AbortController().signal, bytes => { sent += bytes; });
  assert.deepEqual(calls.map(call => call.offset).sort((a, b) => a - b), [0, 1, 2, 3, 4].map(n => n * transfers.PIECE));
  assert.equal(sent, size);
  const abort = new AbortController();
  calls.length = 0;
  await assert.rejects(transfers.stage(client, async offset => { if (offset) abort.abort(); return "x"; }, size, abort.signal));
  assert.equal(calls.at(-1).data, undefined, "the Agent forgets a cancelled upload");
  const broken = { call: async (_op, { data }) => { if (data) throw Error("offline"); } };
  await assert.rejects(transfers.stage(broken, async () => "x", size, new AbortController().signal), /offline/);
});

test("a folder download stays inside its new folder, whatever the other computer lists", async () => {
  async function download(listing) {
    const saved = [];
    const { downloadFiles, useTransfers } = await load("./transfers.ts", { zustand: create, "./transfer-client": {
      transferFreeName: async (_folder, name) => name + " (1)",
      transferFolder: async (_folder, path) => { saved.push(path + "/"); },
      transferWrite: async () => {}, transferDiscard: async () => {},
      transferFinish: async (_folder, _id, path) => { saved.push(path); },
    } });
    const client = { call: async (op, { path }) => op === "entries" ? listing(path) : { data: "eA==", size: 1, revision: "r" } };
    await downloadFiles({ key: "k", client, workspace: "w" }, [{ path: "src/app", folder: true }], "C:/Downloads");
    return { saved, ...useTransfers.getState().k };
  }
  const tree = { "src/app": [{ path: "src/app/lib", directory: true }, { path: "src/app/a.txt" }], "src/app/lib": [{ path: "src/app/lib/b.txt" }] };
  const good = await download(path => tree[path]);
  assert.deepEqual([good.state, good.saved], ["done", ["app (1)/", "app (1)/lib/", "app (1)/a.txt", "app (1)/lib/b.txt"]]);
  for (const path of ["1234567-prod/evil.ps1", "src/app-prod/evil.ps1", "src/app", "src/app/lib/deep.txt", "evil.ps1", ""]) {
    const { state, message, saved } = await download(() => [{ path }]);
    assert.deepEqual([state, saved], ["failed", ["app (1)/"]], path);
    assert.match(message, /invalid folder listing/);
  }
  const endless = await download(path => [{ path: path + "/x", directory: true }]);
  assert.deepEqual([endless.state, endless.saved.length], ["failed", 2000]);
});

test("presets say why the other computer cannot use them", () => {
  const catalog = { providers: ["claude", "house"], modes: true, models: { claude: ["big", "small"] },
    defaultModels: { claude: "big" }, efforts: { claude: { big: ["high"], small: [] } } };
  const problem = preset => presets.hostPresetProblem({ provider: "claude", model: "", thinking: null, ...preset }, catalog, "Office");
  assert.equal(problem({ model: "big", thinking: "high", mode: "plan" }), null);
  assert.equal(problem({ thinking: "high" }), null);
  assert.match(problem({ provider: "codex" }), /Not installed on Office/);
  assert.match(problem({ model: "huge" }), /model is unavailable/);
  assert.match(problem({ model: "small", thinking: "high" }), /thinking/);
  assert.match(problem({ mode: "swarm" }), /mode/);
  assert.deepEqual(presets.hostProviders(catalog, ["codex", "claude"]), ["claude", "codex", "house"]);
});
