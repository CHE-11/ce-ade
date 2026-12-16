import type { Skill } from "./stores/skills";

type SkillFolder = { kind: "folder"; name: string; path: string; children: SkillNode[]; skills: Skill[] };
export type SkillNode = { kind: "skill"; skill: Skill } | SkillFolder;

/** Build one scope before filtering so toggles include hidden descendants. */
export function skillTree(skills: Skill[]) {
  const roots: SkillNode[] = [];
  const groups = new Map<string, SkillFolder>();
  for (const skill of skills) {
    let children = roots;
    let path = "";
    for (const name of skill.folder.split("/").slice(0, -1)) {
      path = path ? `${path}/${name}` : name;
      let group = groups.get(path);
      if (!group) {
        group = { kind: "folder", name, path, children: [], skills: [] };
        groups.set(path, group);
        children.push(group);
      }
      group.skills.push(skill);
      children = group.children;
    }
    children.push({ kind: "skill", skill });
  }
  return roots;
}

export function skillGroupChecked(skills: Skill[]): boolean | "mixed" {
  if (!skills.some((skill) => skill.enabled)) return false;
  return skills.every((skill) => skill.enabled) ? true : "mixed";
}

/** Count skill files, excluding the diagnostic rows for empty directories. */
export function skillCounts(skills: Skill[]) {
  const files = skills.filter((skill) => skill.hasSkillFile);
  return {
    total: files.length,
    enabled: files.filter((skill) => skill.scope !== "library" && skill.enabled && !skill.error).length,
  };
}

/** Copy complete skill folders in order, including descendants hidden by filters. */
export async function copyLibrarySkills(selection: Skill[], destination: Skill[], copy: (folder: string) => Promise<unknown>) {
  const existing = new Set(destination.map((skill) => skill.folder));
  let copied = 0;
  let skipped = 0;
  const failures: string[] = [];
  for (const skill of selection) {
    if (!skill.hasSkillFile || existing.has(skill.folder)) {
      skipped++;
      continue;
    }
    try {
      await copy(skill.folder);
      copied++;
    } catch (error) {
      failures.push(`${skill.folder} — ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { copied, skipped, failures };
}
