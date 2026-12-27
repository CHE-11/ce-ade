import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { create } from "zustand";

async function load(file, modules) {
  const source = await readFile(new URL(file, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  const window = { setTimeout, clearTimeout, addEventListener() {} };
  vm.runInNewContext(outputText, { exports, window, require: id => modules[id] });
  return exports;
}

async function setup(confirm = true, identities = new Map(), present = new Set(), overrides = {}) {
  let sequence = 0;
  const writes = [], scans = [], probes = [];
  const paths = {
    newId: kind => kind + ++sequence,
    fileName: path => path.split("/").at(-1),
    sameProject: (a, b) => a === b,
    joinPath: (root, name) => root + "/" + name,
  };
  const workspace = new Map();
  const store = await load("./stores/projects.ts", {
    zustand: { create },
    "../paths": paths,
    "../workspace-state": {
      readState: (key, fallback) => workspace.get(key) ?? fallback,
      writeState: (key, value) => workspace.set(key, value),
      registerProjectState() {},
      registerSavedProjects() {},
    },
    "./layout": { useLayout: { getState: () => ({}) } },
    "../skills-library": {
      movedSkillsPath: (root, path) => path === root + "/skills" ? root + "/skills-and-plugins/skills" : null,
    },
    "../workbench-client": { foldersPresent: async paths => paths.map(path => present.has(path)) },
    "../git-client": {
      resolveProjectIdentity: async ({ path, expected, replace }) => {
        if (replace) identities.set(path, "independent");
        const id = identities.get(path) ?? path;
        if (expected && id !== expected) throw new Error("Project mismatch");
        return { id, previous: null };
      },
      bindProjectIdentity: async () => {},
      patchAppSettings: async patch => writes.push(structuredClone(patch)),
      ...overrides,
    },
  });
  const state = store.useProjects.getState;
  state().hydrate([], [], "local");
  const markers = new Set(["work/a/.git", "work/b/.git", "work/docs/deep/.git"]);
  const { addProjectFolders } = await load("./open-project.ts", {
    "./stores/projects": store,
    "./paths": paths,
    "./editor-actions": { confirmLeaveProject: async () => confirm },
    "./git-client": { listDirectory: async (root, relative) => {
      scans.push([root, relative]);
      return ["a", "b", "docs", ".git"].map(name => ({ kind: "folder", name }))
        .concat({ kind: "file", name: "README" });
    } },
    "./workbench-client": { foldersPresent: async paths => {
      probes.push(...paths);
      return paths.map(path => markers.has(path));
    } },
  });
  return { state, onProjectClose: store.onProjectClose, followSkillsLibrary: store.followSkillsLibrary, addProjectFolders, scans, probes, writes, conflict: store.useCheckoutConflict };
}

test("switches preserve work, explicit closure targets only the closed projects", async () => {
  const { state, onProjectClose } = await setup();
  const stopped = [];
  onProjectClose(path => stopped.push(path));
  const a = await state().add("root");
  const b = await state().add("root/nested");
  state().open(a.id);
  state().open(b.id);
  assert.deepEqual(stopped, []);
  await state().remove(a.id);
  assert.deepEqual(stopped, ["root"]);
  assert.equal(state().activeId, b.id);
  state().close();
  assert.deepEqual(stopped, ["root", "root/nested"]);
  await state().add("other");
  await state().add("third");
  stopped.length = 0;
  await state().remove([b.id, "other"]);
  assert.deepEqual(stopped, ["root/nested", "other"]);
  await state().closeAll();
  assert.deepEqual(stopped, ["root/nested", "other", "third"]);
});

const stable = "81f8a945-2df0-41da-8013-20c28e21c381";

test("a project saved from the older skills folder follows the library after it moves", async () => {
  const moved = "config/skills-and-plugins/skills";
  const present = new Set(["config/skills", "app"]);
  const { state, writes, conflict, followSkillsLibrary } = await setup(true, new Map([["config/skills", stable], [moved, stable]]), present);
  await state().add("app");
  await state().add("config/skills");
  await followSkillsLibrary("config");
  assert.equal(state().projects.find(project => project.id === stable).path, "config/skills");
  present.delete("config/skills");
  present.add(moved);
  await followSkillsLibrary("config");
  const project = state().projects.find(item => item.id === stable);
  assert.equal(project.path, moved);
  assert.equal(project.paths.map(item => item.path).join(), moved);
  assert.equal(state().activeId, stable);
  assert.equal(state().projects.map(item => item.path).join(), ["app", moved].join());
  assert.equal(conflict.getState().conflict, null);
  const saves = writes.length;
  await followSkillsLibrary("config");
  assert.equal(writes.length, saves);
});

test("a window with a legacy selection reopens the migrated UUID from shared settings", async () => {
  const { state } = await setup();
  state().open("previous-id");
  state().hydrate([{ id: stable, legacyId: "previous-id", localPath: true, path: "checkout" }], [], "local");
  assert.equal(state().activeId, stable);
});

test("retry after an interrupted save keeps the existing group and latest selection", async () => {
  let fail = true;
  let release;
  const saved = new Promise(resolve => { release = resolve; });
  const { state } = await setup(true, new Map([["old", stable]]), new Set(), {
    patchAppSettings: async () => {
      if (fail) throw new Error("interrupted");
      await saved;
    },
  });
  state().hydrate([{ id: "legacy", path: "old", paths: [], localPath: true }],
    [{ id: "g", name: "Work", projectIds: ["legacy"] }], "local");
  await assert.rejects(state().add("old"), /interrupted/);
  assert.equal(state().groups[0].projectIds[0], "legacy");
  fail = false;
  const pending = state().add("old");
  state().open("g");
  release();
  await pending;
  assert.equal(state().groups[0].projectIds[0], stable);
  assert.equal(state().projects.length, 1);
  assert.equal(state().activeId, "g");
});

test("saved tabs, drafts, tree and preferences follow a UUID across restart and a same-name move", async () => {
  let disk = {
    "editor:a/repo": { groups: [{ tabs: [{ repo: "a/repo/lib", path: "README.md" }] }] },
    "agent:a/repo": { agent: "codex", name: "one" },
    "agent-draft:a/repo\0codex\0one": "draft",
    "agent-chat-options:a/repo\0codex\0one": { model: "saved" },
    "editor:b/repo": { recent: ["other"] },
    "untouched": "keep",
  };
  const restart = async () => {
    const paths = { projectKey: path => path, projectOwners: new Map() };
    const state = await load("./workspace-state.ts", {
      "./paths": paths,
      "./git-client": {
        workspaceState: async () => structuredClone(disk),
        saveWorkspaceState: async data => { disk = structuredClone(data); },
      },
    });
    await state.loadWorkspaceState();
    return state;
  };
  const initial = await restart();
  initial.registerProjectState(stable, "a/repo");
  initial.writeState("projects-tree", { "a/repo": true });
  await initial.flushWorkspaceState();
  assert.equal(disk["projects-tree"][stable], true);
  const moved = await restart();
  moved.registerProjectState(stable, "c/repo", "a/repo");
  assert.equal(moved.readState("editor:c/repo").groups[0].tabs[0].repo, "c/repo/lib");
  assert.equal(moved.readState("editor:b/repo").recent[0], "other");
  assert.equal(moved.readState("agent:c/repo").name, "one");
  assert.equal(moved.readState("agent-draft:c/repo\0codex\0one"), "draft");
  assert.equal(moved.readState("agent-chat-options:c/repo\0codex\0one").model, "saved");
  assert.equal(moved.readState("projects-tree")["c/repo"], true);
  assert.equal(moved.readState("editor:a/repo", null), null);
  assert.equal(moved.readState("untouched"), "keep");
});

test("legacy registration, relocation and ungrouped restoration preserve identity", async () => {
  const { state } = await setup(true, new Map([["old", stable], ["new", stable]]));
  const remote = { machineGuid: "remote", path: "other" };
  state().hydrate([{ id: "legacy", name: "Custom", pinned: true, paths: [remote], localPath: true, path: "old" }],
    [{ id: "g", name: "Work", projectIds: ["legacy"] }], "local");
  await state().add("old");
  assert.equal(state().groups[0].projectIds[0], stable);
  await state().add("new");
  assert.equal(state().projects.length, 1);
  assert.equal(state().projects[0].name, "Custom");
  assert.equal(state().projects[0].paths[0], remote);
  assert.equal(state().projects[0].pinned, true);
  await assert.rejects(state().locate(stable, "different"), /mismatch/);
  await state().remove(stable);
  await state().add("new");
  assert.equal(state().groups[0].projectIds.length, 0);
  await state().closeAll();
  await state().add("new");
  assert.equal(state().groups.length, 0);
  assert.equal(state().activeId, stable);
});

for (const choice of ["cancel", "original", "switch", "copy"]) {
  test("duplicate checkout choice " + choice, async () => {
    const { state, conflict } = await setup(true, new Map([["a", stable], ["b", stable]]), new Set(["a"]));
    await state().add("a");
    const unsubscribe = conflict.subscribe(({ conflict }) => conflict?.choose(choice));
    if (choice === "cancel") await assert.rejects(state().add("b"), /cancelled/);
    else await state().add("b");
    unsubscribe();
    assert.equal(state().projects[0].path, choice === "switch" ? "b" : "a");
    assert.equal(state().projects.length, choice === "copy" ? 2 : 1);
    assert.equal(state().activeId, choice === "copy" ? "independent" : stable);
  });
}

test("imports only immediate repos as one group and reuses saved projects on repeat", async () => {
  const { state, addProjectFolders, scans, probes, writes } = await setup();
  const saved = await state().add("work/a");
  await addProjectFolders(["work"]);
  assert.deepEqual(scans, [["work", ""]]);
  assert.deepEqual(probes, ["work/a/.git", "work/b/.git", "work/docs/.git"]);
  const { projects, projectGroups } = writes.at(-1);
  assert.deepEqual(projects.map(p => p.path), ["work/a", "work/b"]);
  assert.equal(projects[0].id, saved.id);
  assert.equal(projectGroups[0].name, "work");
  assert.deepEqual(projectGroups[0].projectIds, projects.map(p => p.id));
  assert.equal(state().activeId, projectGroups[0].id);
  await addProjectFolders(["work"]);
  assert.deepEqual(writes.at(-1), { projects, projectGroups });
});

test("ordinary folders still join the drop target", async () => {
  const { state, addProjectFolders } = await setup();
  const group = await state().createGroup("Other");
  await addProjectFolders(["plain"], group.id);
  assert.equal(state().projects[0].path, "plain");
  assert.equal(state().groups[0].projectIds[0], state().activeId);
});

test("cancel keeps the entire drop out of saved settings", async () => {
  const { state, addProjectFolders, writes } = await setup(false);
  await addProjectFolders(["plain", "work"]);
  assert.equal(writes.length, 0);
  assert.equal(state().projects.length, 0);
  assert.equal(state().groups.length, 0);
});
