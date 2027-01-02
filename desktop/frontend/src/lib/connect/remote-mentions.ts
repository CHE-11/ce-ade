import type { Daemon } from "../../../../../companion/src/lib/daemon";
import type { MentionHit } from "../../../../types/workbench";
import type { SlashCommand } from "../agent-slash";
import type { readSkillBody } from "../workbench-client";

type PickedSkill = { token: string; folder: string; name: string };
export type RemoteDraft = { text: string; skills: PickedSkill[] };

/** Bind a picker action to a folder now. Never resolve typed or pasted text against the library on send. */
export function pickedLibrarySkills(commands: SlashCommand[], tokens: string[]): PickedSkill[] {
  const picked = new Set(tokens);
  return commands.flatMap(command => {
    const token = "skill:" + command.id;
    return command.skillScope === "library" && command.skillFolder && picked.has("@" + token)
      ? [{ token, folder: command.skillFolder, name: command.label }] : [];
  });
}

export function remainingSkills(skills: PickedSkill[], spans: { token: string }[]) {
  const present = new Set(spans.map(span => span.token));
  const kept = new Map<string, PickedSkill>();
  for (const skill of skills) if (present.has(skill.token)) kept.set(skill.token, skill);
  return [...kept.values()];
}

/** Use the Agent's existing skill group format without sending Controller paths or sibling files. */
export async function remotePrompt({ text, skills }: RemoteDraft, read: typeof readSkillBody) {
  if (!skills.length) return text;
  const intro = "The user invoked these skills for this message. Follow the instructions below. Only the included text is available from the Controller.";
  const end = "<!-- end of skills -->";
  const blocks = [intro];
  const encoder = new TextEncoder();
  let size = encoder.encode([intro, end, text].join("\n\n")).length;
  for (const skill of skills) {
    const data = await read(null, "library", skill.folder).catch(() => null);
    if (!data || data.name.trim() !== skill.name) {
      throw Error(`Could not load ${skill.name}. Remove its mention or select the skill again.`);
    }
    const block = [`### ${skill.name}`, "Folder: Controller (text only)", data.description, data.body]
      .filter(Boolean).join("\n").replaceAll(end, "&lt;!-- end of skills --&gt;");
    size += encoder.encode(block).length + 2;
    if (size > 64 * 1024) throw Error("Message and selected skills exceed 64 KiB. Remove a skill or shorten the message.");
    blocks.push(block);
  }
  return [...blocks, end, text].join("\n\n");
}

/** The Agent searches for literal substrings. The popover indexes Unicode characters, not UTF-16 units. */
function matchIndices(path: string, query: string) {
  if (!query) return [];
  const offset = path.toLowerCase().lastIndexOf(query.toLowerCase());
  if (offset < 0) return [];
  const start = [...path.slice(0, offset)].length;
  return [...query].map((_, index) => start + index);
}

export async function remoteMentionHits(client: Pick<Daemon, "call">, workspace: string, query: string, limit: number): Promise<MentionHit[]> {
  // The Agent requires a nonempty search term. Browse the directory for @ and folder clicks.
  const entries = !query || query.endsWith("/")
    ? await client.call("entries", { workspace, path: query.slice(0, -1) })
    : (await client.call("search", { workspace, query, content: false })).matches;
  const files = entries.filter(entry => !entry.directory);
  const folders = entries.filter(entry => entry.directory);
  const fileCount = Math.max(Math.ceil(limit / 2), limit - folders.length);
  return [...files.slice(0, fileCount), ...folders].slice(0, limit).map(({ path, directory }) => ({
    path, folder: !!directory, score: 0, indices: matchIndices(path, query),
  }));
}
