import { relativeTo } from "./paths";
import { transcriptPrompt } from "./transcript-prompt";
import { KNOWLEDGE_AGENT_SESSION } from "./knowledge-vault";

export { KNOWLEDGE_AGENT_SESSION };

export type KnowledgeSkill = {
  folder: string;
  name: string;
  description: string;
  path: string;
  enabled: boolean;
};

export type KnowledgeRule = {
  name: string;
  path: string;
  text: string;
};

export type KnowledgeChatItem =
  | { kind: "user"; id: string; text: string }
  | { kind: "message"; id: string; text: string }
  | { kind: "thought"; id: string; text: string }
  | { kind: "tool"; id: string; title: string; status: string }
  | { kind: "error"; id: string; text: string };

export function parseSkillMarkdown(text: string, folder: string, path: string): KnowledgeSkill {
  const source = text.replace(/^\uFEFF/, "");
  let name = folder.split("/").pop() || folder;
  let description = "";
  let enabled = true;
  if (source.startsWith("---")) {
    const end = source.indexOf("\n---", 3);
    const header = end >= 0 ? source.slice(3, end) : "";
    for (const line of header.split(/\r?\n/)) {
      const match = /^(name|description|enabled)\s*:\s*(.*)$/.exec(line.trim());
      if (!match) continue;
      const value = match[2].trim().replace(/^["']|["']$/g, "");
      if (match[1] === "name" && value) name = value;
      if (match[1] === "description") description = value;
      if (match[1] === "enabled") enabled = !/^(false|no|off|0)$/i.test(value);
    }
  }
  return { folder, name, description, path, enabled };
}

export function skillsCatalogPrompt(skills: readonly KnowledgeSkill[]) {
  const sent = skills.filter(skill => skill.enabled);
  if (!sent.length) return "";
  const blocks = sent.map(skill => [`### ${skill.name}`, skill.description || "No description.", `SKILL.md: ${skill.path}`].join("\n"));
  return `Skills from the user. Each one is a folder with a SKILL.md. When a skill's description fits the task, read its SKILL.md first, then read other files in that folder only as needed.\n\n${blocks.join("\n\n")}\n\n<!-- end of skills -->`;
}

export function writingDirective(input: { root: string; notePath: string | null; noteText: string | null; files: readonly string[] }) {
  const note = input.notePath ? relativeTo(input.root, input.notePath) ?? input.notePath : "";
  const files = input.files.map(path => relativeTo(input.root, path) ?? path).filter(Boolean);
  const lines = [
    "You are the knowledge vault assistant. Help the user write, read, and learn.",
    "Edit Markdown notes in this vault when the user asks for a change. Read a file again before you change it.",
    "Keep wiki links, tags, headings, and frontmatter unless the change requires otherwise.",
    "Do not run builds, installs, or coding refactors unless the user asks.",
    `Vault: ${input.root}`,
  ];
  if (note) lines.push(`Current note: ${note}`);
  if (files.length) lines.push(`Attached files:\n${files.map(path => `- ${path}`).join("\n")}`);
  if (input.noteText != null && note) lines.push(`Current note text:\n${input.noteText}`);
  return lines.join("\n");
}

export function composeKnowledgePrompt(input: {
  text: string;
  skills: readonly KnowledgeSkill[];
  root: string;
  notePath: string | null;
  noteText: string | null;
  files: readonly string[];
}) {
  const skills = skillsCatalogPrompt(input.skills);
  const directive = "<!-- ce-ade-mode -->\n" + writingDirective(input) + "\n<!-- /ce-ade-mode -->";
  return [skills, directive, input.text.trim()].filter(Boolean).join("\n\n");
}

export function knowledgeRulePaths(root: string, notePath: string | null, files: readonly string[]) {
  const paths = new Set<string>();
  if (notePath) paths.add(relativeTo(root, notePath) ?? notePath);
  for (const path of files) paths.add(relativeTo(root, path) ?? path);
  return [...paths];
}

function contentText(content: unknown): string {
  if (!content) return "";
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map(contentText).join("");
  if (typeof content === "object" && "text" in content && typeof (content as { text?: unknown }).text === "string") {
    return (content as { text: string }).text;
  }
  return "";
}

export function applyKnowledgeEvent(items: KnowledgeChatItem[], event: { turnId: string; message?: { method?: string; params?: { update?: Record<string, unknown> } } }): KnowledgeChatItem[] {
  const update = event.message?.params?.update;
  if (!update || typeof update !== "object") return items;
  const kind = update.sessionUpdate;
  if (kind === "agent_message" || kind === "agent_message_chunk" || kind === "agent_thought_chunk") {
    const text = contentText(update.content);
    if (!text) return items;
    const itemKind = kind === "agent_thought_chunk" ? "thought" : "message";
    const last = items[items.length - 1];
    if (last && last.kind === itemKind) {
      const next = items.slice();
      next[next.length - 1] = { ...last, text: kind === "agent_message" ? text : last.text + text };
      return next;
    }
    return [...items, { kind: itemKind, id: itemKind + "-" + items.length, text }];
  }
  if (kind === "tool_call" || kind === "tool_call_update") {
    const id = typeof update.toolCallId === "string" ? update.toolCallId : "";
    if (!id) return items;
    const title = typeof update.title === "string" ? update.title : "Tool call";
    const status = typeof update.status === "string" ? update.status : "pending";
    const index = items.findIndex(item => item.kind === "tool" && item.id === id);
    if (index >= 0) {
      const previous = items[index];
      if (previous.kind !== "tool") return items;
      const next = items.slice();
      next[index] = { kind: "tool", id, title: typeof update.title === "string" ? update.title : previous.title, status: typeof update.status === "string" ? update.status : previous.status };
      return next;
    }
    return [...items, { kind: "tool", id, title, status }];
  }
  if (kind === "ce_ade_blocked" && typeof update.reason === "string") {
    return [...items, { kind: "error", id: "blocked-" + items.length, text: update.reason }];
  }
  return items;
}

export function historyChatItems(raw: unknown): KnowledgeChatItem[] {
  const entries = raw && typeof raw === "object" && Array.isArray((raw as { entries?: unknown }).entries) ? (raw as { entries: unknown[] }).entries : [];
  const items: KnowledgeChatItem[] = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const kind = typeof record.kind === "string" ? record.kind : "";
    const text = typeof record.text === "string" ? record.text : "";
    const id = typeof record.id === "string" && record.id ? record.id : kind + "-" + items.length;
    if (kind === "user" && text.trim()) {
      const shown = transcriptPrompt(text).text.trim() || text.trim();
      items.push({ kind: "user", id, text: shown });
    }
    else if (kind === "thought" && text.trim()) items.push({ kind: "thought", id, text: text.trim() });
    else if ((kind === "message" || kind === "assistant") && text.trim()) items.push({ kind: "message", id, text: text.trim() });
    else if (kind === "tool") items.push({ kind: "tool", id, title: typeof record.title === "string" && record.title ? record.title : "Tool call", status: typeof record.status === "string" ? record.status : "completed" });
  }
  return items;
}
