import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { createStore } from "zustand/vanilla";
import { skillGroupChecked, skillTree } from "./skill-tree.ts";

const hook = registerHooks({
  resolve(name, context, next) {
    return next(["./agent-work-modes", "./markdown-fences"].includes(name) ? name + ".ts" : name, context);
  },
});
const { slashCommands, filterSlashCommands, slashEffects } = await import("./agent-slash.ts");
hook.deregister();

function skill(folder, name) {
  return { folder, id: "always/" + folder, name, description: "Instructions", hasSkillFile: true, enabled: true };
}

const board = skill("Hardware tools/boards/esp32", "ESP32");
const second = skill("Other/esp32", "ESP32");
const flat = skill("react", "React");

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
