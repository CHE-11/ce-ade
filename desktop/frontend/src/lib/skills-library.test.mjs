import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const hooks = registerHooks({
  resolve: (name, context, next) => next(name.startsWith("./") && !name.endsWith(".ts") ? `${name}.ts` : name, context),
});
const { libraryProjectRoot, migrateSkillTab, movedSkillsPath } = await import("./skills-library.ts");
hooks.deregister();

test("opening the library as a project includes plugins without exposing legacy app settings", () => {
  const windows = String.raw`C:\Vaults\ce-ade\skills-and-plugins`;
  assert.equal(libraryProjectRoot(windows + "\\skills"), windows);
  assert.equal(libraryProjectRoot("/config/skills-and-plugins/skills"), "/config/skills-and-plugins");
  assert.equal(libraryProjectRoot("/config/skills"), "/config/skills");
});

test("paths saved under the older skills folder follow the library", () => {
  const settings = String.raw`C:\Vaults\ce-ade`;
  assert.equal(movedSkillsPath(settings, String.raw`C:\Vaults\ce-ade\skills`), String.raw`C:\Vaults\ce-ade\skills-and-plugins\skills`);
  assert.equal(movedSkillsPath(settings, String.raw`C:\Vaults\ce-ade\skills\web\forms`), String.raw`C:\Vaults\ce-ade\skills-and-plugins\skills\web\forms`);
  assert.equal(movedSkillsPath("/home/me/config", "/home/me/config/skills"), "/home/me/config/skills-and-plugins/skills");
  for (const other of [settings, String.raw`C:\Vaults\ce-ade\skills-and-plugins\skills`, String.raw`C:\Repos\skills`]) {
    assert.equal(movedSkillsPath(settings, other), null);
  }
});

test("saved tabs for shared skills move once and project skills stay with their project", () => {
  const tab = { kind: "skill", root: String.raw`C:\Vaults\ce-ade\skills`, path: "web/SKILL.md", pinned: true };
  const moved = migrateSkillTab(tab);
  assert.deepEqual(moved, { ...tab, root: String.raw`C:\Vaults\ce-ade\skills-and-plugins\skills` });
  assert.equal(migrateSkillTab(moved), moved);
  assert.equal(migrateSkillTab({ ...tab, root: "/home/me/skills" }).root, "/home/me/skills-and-plugins/skills");
  const project = { kind: "skill", root: String.raw`C:\Repos\skills`, path: ".ce-ade/skills/web/SKILL.md" };
  assert.equal(migrateSkillTab(project), project);
  for (const other of [null, "skill", { kind: "file", root: "/x/skills", path: "a" }, { kind: "skill", root: 1, path: "a" }]) {
    assert.equal(migrateSkillTab(other), other);
  }
});
