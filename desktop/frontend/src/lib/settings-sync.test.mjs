import test from "node:test";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import ts from "typescript";
import { create } from "zustand";
import { equalSettings } from "./settings-sync.ts";
import assert from "node:assert/strict";
import { withPreferences, refreshQueue } from "./settings-sync.ts";
import { composerModels, providerModels } from "./agent-models.ts";

test("Settings refresh reaches an open picker even when older workbench requests finish last", async () => {
  const source = await readFile(new URL("./stores/agent-catalog.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  function windowStore(client) {
    const exports = {};
    vm.runInNewContext(outputText, { exports, require: id => id === "zustand" ? { create } : client });
    return exports;
  }
  const probe = id => ({ agent: "codex", session: "ce-ade-models", cwd: "", models: [{ id, name: id }] });
  const pending = Promise.withResolvers();
  const editor = windowStore({
    agentAdvertisedModels: () => pending.promise.then(() => []),
    listAgentModels: () => pending.promise.then(() => []),
    probeAgentModels: () => pending.promise.then(() => probe("old")),
  });
  let model = "new";
  const settings = windowStore({
    agentAdvertisedModels: async () => [],
    agentCliVersions: async () => [],
    listAgentModels: async () => [{ agent: "codex", models: [{ id: "new" }] }],
    probeAgentModels: async () => probe(model),
  });
  const stop = settings.watchModelUpdates(update => editor.receiveModelUpdate(structuredClone(update)));
  const picker = () => {
    const { catalog, advertised } = editor.useAgentCatalog.getState();
    return composerModels(providerModels("codex", "", catalog.codex ?? [], advertised)).catalog.map(row => row.id);
  };
  editor.useAgentCatalog.getState().ensureModels(true);
  editor.useAgentCatalog.getState().probeProvider("codex");
  settings.useAgentCatalog.getState().refreshAll(["codex"], true);
  await new Promise(setImmediate);
  assert.deepEqual(picker(), ["new"]);
  pending.resolve();
  await new Promise(setImmediate);
  assert.equal(editor.useAgentCatalog.getState().catalog.codex[0].id, "new");
  assert.deepEqual(picker(), ["new"]);
  model = "next";
  settings.useAgentCatalog.getState().probeProvider("codex");
  await new Promise(setImmediate);
  assert.deepEqual(picker(), ["next"]);
  stop();
});

const base = { defaultAgent: "a", models: { a: "one" }, thinking: {}, modelThinking: {}, modelFast: {},
  presets: [], workModes: [], modelIgnore: "", hiddenModels: {}, enabledAgents: null, agentOrder: [], permissionMode: "ask" };

test("only the shared fields refresh, preserving draft edits and explicit clears", () => {
  const remote = { defaultAgent: "b", models: { b: "two" }, thinking: { b: "high" },
    modelThinking: { b: { two: "high" } }, modelFast: { b: { two: true } }, hiddenModels: { b: ["old"] },
    presets: [{ name: "Review", provider: "b", model: "two", thinking: "high", mode: "custom" }],
    workModes: [{ id: "custom", label: "Custom" }], modelIgnore: "test/*",
    enabledAgents: ["b"], agentOrder: ["b", "a"], permissionMode: "other" };
  const synced = withPreferences(base, remote);
  assert.deepEqual(synced, { ...remote, permissionMode: "ask" });
  assert.equal(withPreferences(synced, remote), synced);
  const draft = { ...base, models: { a: "mine" }, modelFast: { b: { three: false } }, modelThinking: { b: { three: "low" } } };
  const merged = withPreferences(draft, remote, base);
  assert.deepEqual(merged.modelFast.b, { two: true, three: false });
  assert.deepEqual(merged.models, { a: "mine", b: "two" });
  assert.deepEqual(merged.modelThinking.b, { two: "high", three: "low" });
  assert.deepEqual(withPreferences({ ...synced, presets: [] }, remote, synced).presets, []);
  assert.deepEqual(withPreferences(synced, base), base);
});

test("two isolated project stores exchange ordered groups without restoring stale workspace data", async () => {
  const source = await readFile(new URL("./stores/projects.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const shared = { projectGroups: [], agents: base };
  let sequence = 0;
  function profile(machine) {
    const exports = {};
    const workspace = { activeProject: "p", projectGroups: [{ id: "stale", name: "Deleted", projectIds: ["p"] }] };
    const modules = {
      zustand: { create },
      "../paths": { newId: () => "group-" + ++sequence },
      "../settings-sync": { equalSettings },
      "../git-client": { patchAppSettings: async patch => Object.assign(shared, structuredClone(patch)) },
      "../workspace-state": { readState: key => workspace[key], writeState: (key, v) => { workspace[key] = v; } },
    };
    vm.runInNewContext(outputText, { exports, require: id => modules[id] });
    const state = exports.useProjects.getState;
    const projects = ["p", "q"].map(id => ({ id, path: machine + "/" + id, localPath: id === "p" }));
    state().hydrate(shared.projects ?? projects, shared.projectGroups, machine);
    const focus = refreshQueue(async () => structuredClone(shared), next => {
      state().reconcile(next.projects ?? projects, next.projectGroups);
    }, assert.fail).refresh;
    return { state, focus };
  }
  const a = profile("A"), b = profile("B");
  assert.equal(a.state().groups.length, 0);
  const first = await a.state().createGroup("First");
  const second = await a.state().createGroup("Second");
  await a.state().renameGroup(second.id, "Renamed");
  await a.state().moveToGroup("p", first.id);
  await a.state().moveToGroup("q", second.id);
  await a.state().moveGroup(second.id, first.id);
  await b.focus();
  assert.deepEqual(structuredClone(b.state().groups), [
    { id: second.id, name: "Renamed", projectIds: ["q"] },
    { id: first.id, name: "First", projectIds: ["p"] },
  ]);
  const before = b.state();
  await b.focus();
  assert.equal(b.state(), before);
  await b.state().moveToGroup("p", second.id);
  await b.state().removeGroup(first.id);
  await a.focus();
  assert.deepEqual(structuredClone(a.state().groups[0].projectIds), ["q", "p"]);
  assert.equal(a.state().activeId, "p");
  await a.state().removeGroup(second.id);
  await b.focus();
  assert.equal(b.state().groups.length, 0);
  assert.equal(profile("A").state().groups.length, 0);
  assert.equal(profile("B").state().groups.length, 0);

  const lastGroup = await a.state().createGroup("Close with projects");
  a.state().setGroupPath(lastGroup.id, "A/group");
  a.state().setAllProjectsPath("A/all");
  a.state().openAll();
  await a.state().closeAll();
  await b.focus();
  for (const current of [a, b, profile("A")]) {
    assert.equal(current.state().projects.length, 0);
    assert.equal(current.state().groups.length, 0);
    assert.equal(current.state().activeId, null);
  }
  assert.equal(a.state().allProjectsPath, null);
  assert.deepEqual(Object.keys(a.state().groupPaths), []);
  assert.equal(shared.agents, base);
});

test("coalesces focus, ignores stale reads and recovers after failure", async () => {
  const pending = [], applied = [], errors = [];
  const queue = refreshQueue(() => new Promise((resolve, reject) => pending.push({ resolve, reject })),
    v => applied.push(v), e => errors.push(e));
  const first = queue.refresh();
  queue.invalidate();
  queue.refresh();
  queue.refresh();
  pending[0].resolve("old folder");
  await Promise.resolve();
  assert.equal(pending.length, 2);
  pending[1].reject("offline");
  await first;
  assert.deepEqual(applied, []);
  assert.deepEqual(errors, ["offline"]);
  const retry = queue.refresh();
  pending[2].resolve("new folder");
  await retry;
  assert.deepEqual(applied, ["new folder"]);
});
