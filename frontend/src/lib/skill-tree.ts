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
