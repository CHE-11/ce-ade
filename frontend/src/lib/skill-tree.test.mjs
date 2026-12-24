import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { createStore } from "zustand/vanilla";
import { panelSkills, skillCounts, skillDropTarget, skillGroupChecked, skillTree } from "./skill-tree.ts";

const hook = registerHooks({
  resolve(name, context, next) {
    return next(["./agent-work-modes", "./markdown-fences"].includes(name) ? name + ".ts" : name, context);
  },
});
const { slashCommands, filterSlashCommands, slashEffects, skillFolderMentions, skillMentionCommands } = await import("./agent-slash.ts");
hook.deregister();

function skill(folder, name) {
  return { folder, id: "always/" + folder, name, description: "Instructions", hasSkillFile: true, enabled: true };
}

const board = skill("Hardware tools/boards/esp32", "ESP32");
const second = skill("Other/esp32", "ESP32");
const flat = skill("react", "React");

test("mentions prefer repo names, omit global and plugin skills and preserve command bindings", () => {
  const project = { ...board, scope: "project", id: "project/board" };
  const library = { ...flat, scope: "library", id: "library/react" };
  const skills = [
    { ...flat, scope: "always" }, library, { ...library, id: "copy", name: " react " },
    { ...second, scope: "library" }, project,
  ];
  const commands = skillMentionCommands([...slashCommands(skills), { kind: "skill", id: "plugin", label: "Plugin" }]);
  assert.deepEqual(commands.map(command => command.skillId), [project.id, library.id]);
  assert.deepEqual(slashEffects(commands.map(command => "@skill:" + command.id).join(" "), skills).skills, [project, library]);
  assert.deepEqual(skillFolderMentions(commands).map(folder => folder.scope), ["project", "project"]);
});

test("a skill owns its entire subtree before panel search, counts and folder grouping", () => {
  const pptx = { ...skill("pptx", "PowerPoint"), scope: "library" };
  const nested = { ...skill("pptx/office/xml", "XML"), scope: "library" };
  const other = { ...nested, scope: "project" };
  const sibling = { ...skill("pptx-tools/convert", "Convert"), scope: "library" };
  const visible = panelSkills([nested, { ...nested, folder: "pptx/assets", hasSkillFile: false }, other, pptx, sibling]);
  assert.deepEqual(visible, [other, pptx, sibling]);
  const library = visible.filter(item => item.scope === "library");
  assert.equal(skillCounts(library).total, 2);
  assert.deepEqual(skillTree(library)[0], { kind: "skill", skill: pptx });
  const root = { ...pptx, folder: "" };
  assert.deepEqual(panelSkills([nested, other, root, sibling]), [other, root]);
});

test("only physical skills moving within their own section get a filesystem target", () => {
  const source = { ...board, scope: "library" };
  for (const scope of ["library", "always", "project"]) {
    const local = { ...source, scope };
    assert.equal(skillDropTarget(local, scope, "Tools/Other"), "Tools/Other/esp32");
    assert.equal(skillDropTarget(local, scope, ""), "esp32");
    assert.equal(skillDropTarget(local, scope, "Hardware tools/boards"), null);
    assert.equal(skillDropTarget(local, scope, source.folder + "/assets"), null);
  }
  assert.equal(skillDropTarget(source, "project", "Tools"), null);
  assert.equal(skillDropTarget(source, "project", ""), null);
  assert.equal(skillDropTarget({ ...source, scope: "project", linked: true }, "project", "Tools"), null);
  assert.equal(skillDropTarget({ ...source, scope: "project" }, "always", "Tools"), null);
});

test("folder mentions expand usable descendants with scope-specific command IDs", () => {
  const nested = { ...board, scope: "always" };
  const direct = { ...skill("Hardware tools/bom", "BOM"), scope: "always" };
  const copy = { ...board, scope: "library", id: "library/" + board.folder };
  const invalid = { ...skill("Hardware tools/bad", "Bad"), scope: "always", error: "Invalid" };
  const skills = [nested, direct, copy, invalid, { ...flat, scope: "always" }];
  const folders = skillFolderMentions(slashCommands(skills));
  assert.equal(folders.length, 4);
  const expand = (scope, path) => {
    const folder = folders.find(item => item.scope === scope && item.path === path);
    return slashEffects(folder.tokens.join(" "), skills).skills;
  };
  assert.deepEqual(expand("always", "Hardware tools"), [nested, direct]);
  assert.deepEqual(expand("always", "Hardware tools/boards"), [nested]);
  assert.deepEqual(expand("library", "Hardware tools"), [copy]);
});

test("section counts exclude empty directories and count only usable enabled skills", () => {
  assert.deepEqual(skillCounts([]), { total: 0, enabled: 0 });
  assert.deepEqual(skillCounts([
    board, { ...second, enabled: false }, { ...flat, error: "Invalid" }, { ...flat, hasSkillFile: false },
  ]), { total: 3, enabled: 1 });
  assert.deepEqual(skillCounts([{ ...board, scope: "library" }]), { total: 1, enabled: 1 });
});

test("project links follow saved IDs and live Library files without copying or enabling them globally", async () => {
  const imports = {
    zustand: { create: createStore },
    "../paths": { projectKey: value => value },
    "./paths": { projectKey: value => value, projectOwners: new Map() },
    "../tree": { messageOf: error => error.message },
    "../workbench-client": { listSkills: async () => ({ roots: {}, skills: [local, library], rootSkills: [] }) },
  };
  async function load(path) {
    const source = await readFile(new URL(path, import.meta.url), "utf8");
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    const exports = {};
    vm.runInNewContext(outputText, { exports, require: name => imports[name], window: { setTimeout: () => 1, clearTimeout() {}, addEventListener() {} } });
    return exports;
  }
  const workspace = imports["../workspace-state"] = await load("./workspace-state.ts");
  workspace.registerSavedProjects([{ path: "repo", id: "A" }, { path: "other", id: "B" }]);
  const { useSkills, setProjectSkills, skillsForPrompt, retargetSkillLinks } = await load("./stores/skills.ts");
  const local = { ...flat, scope: "project", enabled: false };
  const library = { ...board, scope: "library", enabled: false };
  const open = async project => {
    useSkills.setState({ project });
    await useSkills.getState().refresh();
  };
  const names = () => Array.from(skillsForPrompt(), skill => skill.name);
  await open("repo");
  assert.deepEqual(names(), [local.name]);
  setProjectSkills("repo", [library, library], true);
  assert.deepEqual(Array.from(workspace.readState("skill-links:A", [])), [board.folder]);
  assert.deepEqual(names(), [local.name, board.name]);
  await open("other");
  assert.deepEqual(names(), [local.name]);
  retargetSkillLinks(board.folder, "renamed");
  library.folder = "renamed";
  library.name = "Updated";
  workspace.registerSavedProjects([{ path: "moved", id: "A" }]);
  await open("moved");
  assert.deepEqual(names(), [local.name, "Updated"]);
  assert.equal(skillsForPrompt()[1].enabled, false);
  library.enabled = true;
  await open("moved");
  assert.deepEqual(names(), [local.name, "Updated"]);
  setProjectSkills("moved", [library], false);
  library.enabled = false;
  await open("moved");
  assert.deepEqual(names(), [local.name]);
});

test("manual mentions include disabled Library skills without shadowing installed copies", () => {
  const library = { ...flat, scope: "library", id: "library/react", enabled: false };
  assert.deepEqual(slashEffects("/react @skill:react", [library]).skills, [library]);
  assert.deepEqual(slashEffects("/react", [library, flat]).skills, [flat]);
  const command = slashCommands([library, flat]).find(item => item.skillId === library.id);
  assert.match(command.hint, /Every project/);
  assert.deepEqual(slashEffects("@skill:" + command.id, [library, flat]).skills, [library]);
});

test("nested skill groups merge by full path and preserve skill identities", () => {
  const another = skill("Hardware tools/boards/arduino", "Arduino");
  const roots = skillTree([board, another, second, flat]);
  assert.equal(roots.length, 3);
  assert.equal(roots[0].name, "Hardware tools");
  assert.equal(roots[0].children[0].path, "Hardware tools/boards");
  assert.deepEqual(roots[0].children[0].children.map(node => node.skill), [board, another]);
  assert.equal(roots[1].children[0].skill, second);
  assert.equal(roots[2].skill, flat);
});

test("nested mentions and slash commands resolve to the same skill even with duplicate names", () => {
  const skills = [board, second, flat, { ...skill("Other/broken", "Broken"), error: "Invalid" }];
  const commands = slashCommands(skills);
  assert.equal(filterSlashCommands(commands, "boards")[0].skillId, board.id);
  assert.equal(filterSlashCommands(commands, "broken").length, 0);
  const duplicate = commands.find(command => command.skillId === second.id);
  assert.equal(duplicate.id, "other-esp32");
  assert.deepEqual(slashEffects("@skill:esp32 /esp32 @skill:other-esp32 /react", skills).skills, [board, second, flat]);
});

test("folder changes persist in shared files without changing project skills", async () => {
  const writes = [];
  const imports = {
    zustand: { create: createStore },
    "../paths": { projectKey: value => value },
    "../tree": { messageOf: error => error.message },
    "../workbench-client": {
      readTextFile: async () => ({ text: "---\nname: Example\n---\nBody", encoding: "utf-8", eol: "lf", mtimeMs: 123 }),
      writeTextFile: async request => { writes.push(request); return { conflict: false }; },
    },
  };
  const source = await readFile(new URL("./stores/skills.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  vm.runInNewContext(outputText, { exports, require: name => imports[name] });
  const store = exports.useSkills;
  const project = { ...board, scope: "project" };
  const shared = [board, second].map(item => ({ ...item, scope: "library", enabled: false }));
  const roots = { library: "settings/skills" };
  store.setState({ project: "repo", roots, skills: [project, ...shared], refresh: async () => {} });
  assert.deepEqual(exports.skillsForPrompt(), [project]);
  await store.getState().setEnabled(shared, true);
  assert.deepEqual(writes.map(write => write.path), shared.map(item => item.folder + "/SKILL.md"));
  for (const write of writes) {
    assert.equal(write.project, roots.library);
    assert.equal(write.expectedMtimeMs, 123);
    assert.equal(write.text, "---\nenabled: true\nname: Example\n---\nBody");
  }
  assert.equal(exports.skillIsSent({ ...shared[0], enabled: true }), true);
  const original = "﻿---\r\nmetadata:\r\n  enabled: true\r\nenabled: true # keep\r\n---\r\nenabled: true";
  assert.equal(exports.setSkillEnabled(original, false), original.replace("true #", "false #"));
  assert.equal(exports.setSkillEnabled("Body", true), "---\nenabled: true\n---\n\nBody");
  assert.throws(() => exports.setSkillEnabled("---\nname: invalid", true));
  assert.match(exports.newSkillMarkdown("Example"), /\nenabled: false\n/);
});

test("new skills are saved directly in the selected root", async () => {
  const calls = [];
  const imports = {
    zustand: { create: createStore },
    "../workbench-client": {
      writeTextFile: async ({ project, path }) => calls.push([project, path]),
      moveSkill: async (...args) => calls.push(args),
    },
  };
  const source = await readFile(new URL("./stores/skills.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  vm.runInNewContext(outputText, { exports, require: name => imports[name] });
  const roots = { shared: "settings/skills", library: "settings/skills" };
  exports.useSkills.setState({ project: "repo", roots, refresh: async () => {} });
  const shared = exports.skillFileTarget(roots, "repo", "library", "tools/demo/SKILL.md");
  assert.equal(shared.base, "settings/skills");
  assert.equal(shared.path, "tools/demo/SKILL.md");
  await exports.createSkill("library", "One");
  await exports.createSkill("project", "Two");
  assert.deepEqual(calls, [
    ["settings/skills", "one/SKILL.md"],
    ["repo", ".ce-ade/skills/two/SKILL.md"],
  ]);
});
