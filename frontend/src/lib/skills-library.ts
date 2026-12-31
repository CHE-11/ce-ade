import { dirName, joinPath, relativeTo } from "./paths";

/** Shared skills inside the settings folder. Older builds kept them in `skills`, next to `ce-ade.json`. */
const LIBRARY = "skills-and-plugins/skills";
const SHARED_SKILLS = /[\\/]skills-and-plugins[\\/]skills$/;

/** The parent of a legacy skills folder is App Config, not the shared library. */
export function libraryProjectRoot(shared: string) {
  return SHARED_SKILLS.test(shared) ? dirName(shared) : shared;
}

/** Where a path saved under the older shared skills folder is now. Null when it was somewhere else. */
export function movedSkillsPath(settingsFolder: string, path: string) {
  const inner = relativeTo(joinPath(settingsFolder, "skills"), path);
  return inner === null ? null : joinPath(joinPath(settingsFolder, LIBRARY), inner);
}

/** Points a shared skill's saved tab at the current library. Project skills are saved under their project. */
export function migrateSkillTab(value: unknown) {
  if (!value || typeof value !== "object" || !("kind" in value) || value.kind !== "skill") return value;
  if (!("root" in value) || typeof value.root !== "string" || !("path" in value) || typeof value.path !== "string") return value;
  if (value.path.startsWith(".ce-ade/skills/") || SHARED_SKILLS.test(value.root)) return value;
  return { ...value, root: value.root.replace(/([\\/])skills$/, "$1skills-and-plugins$1skills") };
}
