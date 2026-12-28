import type { MentionHit } from "../../../types/workbench";
import { pathMentionToken } from "./agent-context";
import { mentionSpans, parseMention, type ParsedMention } from "./agent-mentions";
import { slashCommands, slashEffects } from "./agent-slash";
import type { KnowledgeSkill } from "./knowledge-agent";
import { isAbsolutePath, relativeTo } from "./paths";
import type { Skill } from "./stores/skills";

export type KnowledgePath = { path: string; folder: boolean };

/** Vault skills in the shape the shared mention and slash helpers read. */
function asSkill(skill: KnowledgeSkill): Skill {
  return {
    id: skill.path,
    scope: "project",
    folder: skill.folder,
    path: skill.path.replace(/[\\/]SKILL\.md$/i, ""),
    name: skill.name,
    description: skill.description,
    creator: null,
    importSource: null,
    userCreated: true,
    enabled: skill.enabled,
    hasSkillFile: true,
    error: null,
  };
}

/** `/name` and `@skill:name` choices. Work modes do not apply to the vault chat. */
export function knowledgeSkillCommands(skills: readonly KnowledgeSkill[]) {
  return slashCommands(skills.map(asSkill)).filter(command => command.kind === "skill");
}

/** Skills named in the message. A named skill is used even when it is turned off. */
export function mentionedKnowledgeSkills(text: string, skills: readonly KnowledgeSkill[]) {
  const named = new Set(slashEffects(text, skills.map(asSkill)).skills.map(skill => skill.id));
  return skills.filter(skill => named.has(skill.path));
}

/** Files and folders named with `@path`, in order and without repeats. */
export function mentionedKnowledgePaths(text: string): KnowledgePath[] {
  const found = new Map<string, KnowledgePath>();
  for (const { token } of mentionSpans(text)) {
    if (/^(skills?|chat):/i.test(token)) continue;
    // A filter can be typed and sent without picking a suggestion.
    const filter = token.includes(":") ? parseMention("@" + token) : null;
    let label = filter?.filter ? filter.query : token;
    if (token.startsWith('"')) {
      try {
        label = JSON.parse(token) as string;
      } catch {
        continue;
      }
    }
    const path = label.replace(/[\\/]+$/, "");
    if (path && !found.has(path)) found.set(path, { path, folder: filter?.filter === "dir" || path !== label });
  }
  return [...found.values()];
}

/** The `@` text at the caret. Note names often have spaces, so the text after a space still counts. */
export function parseKnowledgeMention(before: string): ParsedMention | null {
  const plain = parseMention(before);
  if (plain) return plain;
  const match = /(?:^|\s)@([^\s@"]+)( [^@"\r\n]*)$/.exec(before);
  if (!match || match[1].length + match[2].length > 120) return null;
  const first = parseMention(before.slice(0, before.length - match[2].length));
  return first && { ...first, query: first.query + match[2] };
}

/** With a space in the query, only literal matches count. Otherwise Enter could pick a loose match instead of sending the sentence. */
export function matchesSpacedQuery(label: string, query: string) {
  return !query.includes(" ") || label.toLowerCase().includes(query.toLowerCase());
}

/** Vault items whose name is exactly the mentioned one. A full name wins over one that leaves out the extension. */
export function pathsNamed(item: KnowledgePath, hits: readonly MentionHit[]): KnowledgePath[] {
  const wanted = item.path.replaceAll("\\", "/").toLowerCase();
  const ends = (path: string) => path === wanted || path.endsWith("/" + wanted);
  const choices = hits.filter(hit => !item.folder || hit.folder);
  const full = choices.filter(hit => ends(hit.path.toLowerCase()));
  const named = full.length ? full : choices.filter(hit => !hit.folder && ends(hit.path.toLowerCase().replace(/\.[^./]+$/, "")));
  return named.map(hit => ({ path: hit.path, folder: hit.folder }));
}

/** Token for a dropped item. Paths inside the vault are stored relative to it. */
export function knowledgePathToken(root: string, item: KnowledgePath) {
  const relative = isAbsolutePath(item.path) ? relativeTo(root, item.path) : item.path.replaceAll("\\", "/");
  return pathMentionToken(relative || item.path, item.folder);
}
