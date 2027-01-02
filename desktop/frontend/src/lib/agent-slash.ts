import { allModes } from "./agent-modes";
import { workModeOf } from "./agent-work-modes";
import { fencedCodeRanges } from "./markdown-fences";
import type { Skill } from "./stores/skills";

export type SlashModeId = string;

export type SlashCommand = {
  kind: "mode" | "skill" | "request";
  /** Characters typed after `/`. */
  id: string;
  label: string;
  hint: string;
  skillId?: string;
  skillFolder?: string;
  skillScope?: Skill["scope"];
};

/** Command id for a skill name. Empty when the name has no letters or digits. */
export function skillSlashId(name: string) {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

export const planCommand: SlashCommand = {
  kind: "request", id: "plan", label: "Plan", hint: "Ask for a plan without switching modes.",
};

/** Work modes reserve their names before assigning one command per skill. */
export function slashCommands(skills: Skill[]): SlashCommand[] {
  const commands: SlashCommand[] = allModes().filter((mode) => mode.slash && mode.slash !== "plan" && !mode.hidden).map((mode) => {
    const view = workModeOf(mode.id);
    return { kind: "mode", id: mode.slash!, label: view.label, hint: view.hint };
  });
  commands.unshift(planCommand);
  const taken = new Set(commands.map((command) => command.id));
  // Installed copies keep their short commands even if the Library is listed first.
  const available = skills
    .filter((skill) => skill.hasSkillFile && !skill.error)
    .sort((a, b) => Number(a.scope === "library") - Number(b.scope === "library"));
  const names = available.map((skill) => skillSlashId(skill.name) || skillSlashId(skill.folder));
  const reserved = new Set(names);
  for (const [index, skill] of available.entries()) {
    const base = names[index];
    if (!base) continue;
    let id = base;
    if (taken.has(id)) {
      // Preserve the first (project-first) binding and other skills' short names.
      const qualified = skillSlashId(skill.folder) || base;
      id = qualified;
      for (let n = 2; taken.has(id) || reserved.has(id); n++) id = `${qualified}-${n}`;
    }
    taken.add(id);
    const folder = skill.scope === "library" ? `Every project/${skill.folder}` : skill.folder;
    const hint = skill.description.trim() || "Included with this message.";
    commands.push({
      kind: "skill",
      id,
      skillId: skill.id,
      skillFolder: skill.folder,
      skillScope: skill.scope,
      label: skill.name.trim(),
      hint: folder.includes("/") || id !== base ? `${folder} · ${hint}` : hint,
    });
  }
  return commands;
}

/** Keep assigned IDs so a selected mention resolves to the same skill on send. */
export function skillMentionCommands(commands: SlashCommand[]) {
  const seen = new Set<string>();
  // slashCommands already places project skills before Library copies.
  return commands.filter(command => {
    if (command.skillScope !== "project" && command.skillScope !== "library") return false;
    const name = (command.label.trim() || command.id).toLowerCase();
    if (seen.has(name)) return false;
    seen.add(name);
    return true;
  });
}

export type SkillFolderMention = {
  kind: "skillFolder";
  key: string;
  scope: Skill["scope"];
  path: string;
  tokens: string[];
};

/** Group after assigning unique command IDs across all scopes. */
export function skillFolderMentions(commands: SlashCommand[]) {
  const folders = new Map<string, SkillFolderMention>();
  for (const { skillFolder, skillScope: scope, id } of commands) {
    if (!scope || !skillFolder) continue;
    let path = "";
    for (const part of skillFolder.split("/").slice(0, -1)) {
      path = path ? `${path}/${part}` : part;
      const key = `skillFolder:${scope}:${path}`;
      let folder = folders.get(key);
      if (!folder) {
        folder = { kind: "skillFolder", key, scope, path, tokens: [] };
        folders.set(key, folder);
      }
      folder.tokens.push(`@skill:${id}`);
    }
  }
  return [...folders.values()];
}

export function filterSlashCommands(commands: SlashCommand[], query: string) {
  const needle = query.trim().toLowerCase();
  const matched = needle ? commands.filter((command) => command.id.includes(needle) || command.label.toLowerCase().includes(needle) || command.skillFolder?.toLowerCase().includes(needle)) : commands;
  return matched.slice(0, 12);
}

/** Mode and skills named in `text` by `/name` or `@skill:name`. The last mode wins. */
export function slashEffects(text: string, skills: Skill[]): { mode: SlashModeId | null; skills: Skill[] } {
  const byId = new Map(slashCommands(skills).map((command) => [command.id, command]));
  let mode: SlashModeId | null = null;
  const picked: Skill[] = [];
  const seen = new Set<string>();
  const code = fencedCodeRanges(text);
  for (const match of text.matchAll(/(?:^|\s)(\/|@skills?:)([a-z0-9-]+)/gi)) {
    const start = match.index + match[0].length - match[1].length - match[2].length;
    if (code.some((range) => start >= range.start && start < range.end)) continue;
    const command = byId.get(match[2].toLowerCase());
    if (!command) continue;
    if (match[1] !== "/" && command.kind !== "skill") continue;
    if (command.kind === "mode") mode = allModes().find((item) => item.slash === command.id)?.id ?? command.id;
    else if (command.skillId && !seen.has(command.skillId)) {
      const skill = skills.find((item) => item.id === command.skillId);
      if (!skill) continue;
      seen.add(command.skillId);
      picked.push(skill);
    }
  }
  return { mode, skills: picked };
}
