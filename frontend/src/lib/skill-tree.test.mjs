import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { createStore } from "zustand/vanilla";
import { copyLibrarySkills, panelSkills, skillCounts, skillDropTarget, skillGroupChecked, skillTree } from "./skill-tree.ts";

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

test("skill drops move within a section and copy from Library to a chosen group", () => {
  const source = { ...board, scope: "library" };
  for (const scope of ["library", "always", "project"]) {
    const local = { ...source, scope };
    assert.equal(skillDropTarget(local, scope, "Tools/Other"), "Tools/Other/esp32");
    assert.equal(skillDropTarget(local, scope, ""), "esp32");
    assert.equal(skillDropTarget(local, scope, "Hardware tools/boards"), null);
    assert.equal(skillDropTarget(local, scope, source.folder + "/assets"), null);
  }
  assert.equal(skillDropTarget(source, "always", "Tools"), "Tools/esp32");
  assert.equal(skillDropTarget(source, "project", ""), source.folder);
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
  assert.deepEqual(skillCounts([{ ...board, scope: "library" }]), { total: 1, enabled: 0 });
});

test("a Library folder copies missing descendants by full path and skips existing skills", async () => {
  const extra = skill("Hardware tools/boards/arduino", "Arduino");
  const direct = skill("Hardware tools/bom", "BOM");
  const [folder] = skillTree([board, extra, direct, second].map(item => ({ ...item, scope: "library" })));
  const copied = [];
  const result = await copyLibrarySkills(folder.skills, [second, extra], async path => copied.push(path));
  assert.deepEqual(copied, [board.folder, direct.folder]);
  assert.deepEqual(result, { copied: 2, skipped: 1, failures: [] });
});

test("a failed skill copy does not block the rest of the folder", async () => {
  const result = await copyLibrarySkills([board, { ...second, hasSkillFile: false }, flat], [], async path => {
    if (path === board.folder) throw new Error("Access denied");
  });
  assert.equal(result.copied, 1);
  assert.equal(result.skipped, 1);
  assert.match(result.failures[0], /boards\/esp32.*Access denied/);
});

test("manual mentions include disabled Library skills without shadowing installed copies", () => {
  const library = { ...flat, scope: "library", id: "library/react", enabled: false };
  assert.deepEqual(slashEffects("/react @skill:react", [library]).skills, [library]);
  assert.deepEqual(slashEffects("/react", [library, flat]).skills, [flat]);
  const command = slashCommands([library, flat]).find(item => item.skillId === library.id);
  assert.match(command.hint, /Library/);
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

test("folder and Every project toggles update all descendants in one write without changing project skills", async () => {
  const writes = [];
  const imports = {
    zustand: { create: createStore },
    "../workspace-state": { writeState: (key, value) => writes.push([key, { ...value }]) },
  };
  const source = await readFile(new URL("./stores/skills.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  vm.runInNewContext(outputText, { exports, require: name => imports[name] });
  const store = exports.useSkills;
  const project = { ...board, id: "project:repo/" + board.folder };
  const direct = { ...skill("Hardware tools/bom", "BOM"), enabled: false };
  const library = { ...flat, scope: "library", id: "library/react" };
  store.setState({ skills: [library, direct, board] });
  assert.deepEqual(exports.skillsCatalog(), [library, direct, board]);
  assert.deepEqual(exports.skillsForPrompt(), [board]);
  const shared = () => store.getState().skills.filter(item => item.id.startsWith("always/"));
  const toggle = items => store.getState().setEnabled(items, !skillGroupChecked(items));
  store.setState({ skills: [project, board, direct, flat], disabled: { [direct.id]: true, "project:other/react": true } });

  const hardware = skillTree(shared())[0];
  assert.equal(skillGroupChecked(hardware.skills), "mixed");
  toggle(hardware.skills);
  assert.equal(skillGroupChecked(skillTree(shared())[0].skills), false);
  assert.equal(skillGroupChecked(shared()), "mixed");
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0], ["agent-skills-disabled", { [direct.id]: true, [board.id]: true, "project:other/react": true }]);
  toggle(shared());
  assert.equal(skillGroupChecked(shared()), false);
  assert.equal(store.getState().skills[0].enabled, true);
  toggle(shared());
  assert.equal(skillGroupChecked(shared()), true);
  assert.equal(writes.length, 3);
  assert.deepEqual(writes[2][1], { "project:other/react": true });
});

test("new skills are saved in Library before any optional project copy", async () => {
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
  const roots = { shared: "settings/skills", always: "settings/skills/every-project", library: "settings/skills/library" };
  exports.useSkills.setState({ project: "repo", roots, refresh: async () => {} });
  const shared = exports.skillFileTarget(roots, "repo", "always", "tools/demo/SKILL.md");
  assert.equal(shared.base, "settings/skills/every-project");
  assert.equal(shared.path, "tools/demo/SKILL.md");
  await exports.createSkill("library", "One");
  await exports.createSkill("project", "Two");
  await exports.createSkill("always", "Three");
  assert.deepEqual(calls, [
    ["settings/skills/library", "one/SKILL.md"],
    ["settings/skills/library", "two/SKILL.md"],
    ["repo", "library", "two", "project"],
    ["settings/skills/library", "three/SKILL.md"],
    ["repo", "library", "three", "always"],
  ]);
});
