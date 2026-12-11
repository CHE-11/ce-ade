import type { MentionHit, MentionKind } from "../../../types/workbench";
import { mediaInfo } from "./agent-media";
import { fileName } from "./paths";

export type MentionFilterId = "file" | "dir" | "open" | "recent" | "image" | "skill";

export type MentionFilter = {
  id: MentionFilterId;
  /** Words accepted before the `:`. The first is the one inserted. */
  aliases: string[];
  label: string;
  hint: string;
  /** Kind passed to the index search. Absent for filters answered from local state. */
  kind?: MentionKind;
};

export const MENTION_FILTERS: MentionFilter[] = [
  { id: "file", aliases: ["file", "files"], label: "Files", hint: "Files only", kind: "files" },
  { id: "dir", aliases: ["dir", "dirs", "folder", "folders"], label: "Folders", hint: "Folders only", kind: "folders" },
  { id: "open", aliases: ["open", "tab", "tabs"], label: "Open files", hint: "Files open in the editor" },
  { id: "recent", aliases: ["recent"], label: "Recent files", hint: "Files you opened lately" },
  { id: "image", aliases: ["image", "images", "media"], label: "Images and videos", hint: "Attach an image or video" },
  { id: "skill", aliases: ["skill", "skills"], label: "Skills", hint: "Use a skill for this message" },
];

export function mentionFilter(id: MentionFilterId) {
  return MENTION_FILTERS.find((filter) => filter.id === id) ?? MENTION_FILTERS[0];
}

export type ParsedMention = {
  /** Index of the `@`. */
  start: number;
  query: string;
  filter: MentionFilterId | null;
};

/** The `@` token that ends at the caret. `@/name` and `@dir:name` both list folders. */
export function parseMention(before: string): ParsedMention | null {
  const match = /(^|\s)@([^\s@]*)$/.exec(before);
  if (!match) return null;
  const raw = match[2];
  const start = before.length - raw.length - 1;
  if (raw.startsWith("/")) return { start, query: raw.slice(1).replace(/\/+$/, ""), filter: "dir" };
  const prefixed = /^([a-z]+):(.*)$/i.exec(raw);
  if (prefixed) {
    const word = prefixed[1].toLowerCase();
    const filter = MENTION_FILTERS.find((item) => item.aliases.includes(word));
    if (filter) return { start, query: filter.id === "dir" ? prefixed[2].replace(/\/+$/, "") : prefixed[2], filter: filter.id };
  }
  return { start, query: raw, filter: null };
}

/** Filters listed with a bare `@`: all of them before anything is typed, then the ones whose name starts with the query. */
export function suggestFilters(query: string): MentionFilter[] {
  const needle = query.toLowerCase();
  if (!needle) return MENTION_FILTERS;
  if (/[/:.\\]/.test(needle)) return [];
  return MENTION_FILTERS.filter((filter) => filter.aliases.some((alias) => alias.startsWith(needle)));
}

/** Higher is better. Null when `text` does not contain the letters of `query` in order. */
export function localScore(text: string, query: string): number | null {
  const needle = query.trim().toLowerCase();
  if (!needle) return 0;
  const haystack = text.toLowerCase();
  const name = fileName(text).toLowerCase();
  if (name.startsWith(needle)) return 3000 - name.length;
  const inName = name.indexOf(needle);
  if (inName >= 0) return 2000 - inName;
  const inPath = haystack.indexOf(needle);
  if (inPath >= 0) return 1000 - inPath;
  let from = 0;
  for (const char of needle) {
    const at = haystack.indexOf(char, from);
    if (at < 0) return null;
    from = at + 1;
  }
  return 100;
}

/** Ranks `paths` against `query`, keeping their order for ties. */
export function rankPaths(paths: string[], query: string, limit: number): MentionHit[] {
  const ranked: { path: string; score: number; order: number }[] = [];
  paths.forEach((path, order) => {
    const score = localScore(path, query);
    if (score != null) ranked.push({ path, score, order });
  });
  ranked.sort((left, right) => right.score - left.score || left.order - right.order);
  return ranked.slice(0, limit).map((item) => ({ path: item.path, score: item.score, indices: [], folder: false }));
}

/** Image and video hits from a wider file search. */
export function mediaHits(hits: MentionHit[], limit: number) {
  return hits.filter((hit) => !hit.folder && mediaInfo(hit.path)).slice(0, limit);
}

export type MentionSpan = { token: string; start: number; end: number };

function mentionTokenPattern() {
  return /(^|\s)@([^\s@]+)/g;
}

/** Completed `@path` tokens. `start` is the `@`. */
export function mentionSpans(text: string): MentionSpan[] {
  const spans: MentionSpan[] = [];
  for (const match of text.matchAll(mentionTokenPattern())) {
    const start = (match.index ?? 0) + match[1].length;
    spans.push({ token: match[2], start, end: start + match[2].length + 1 });
  }
  return spans;
}

export type ComposerPart = { kind: "text"; text: string } | { kind: "mention"; token: string };

/**
 * Splits composer text into words and mention chips.
 * The token that contains `caret` stays text so the mention menu can keep editing it.
 * Pass null when nothing is being edited and every token should be a chip.
 */
export function composerParts(text: string, caret: number | null): ComposerPart[] {
  const parts: ComposerPart[] = [];
  let cursor = 0;
  for (const span of mentionSpans(text)) {
    if (caret != null && caret >= span.start && caret <= span.end) continue;
    if (span.start > cursor) parts.push({ kind: "text", text: text.slice(cursor, span.start) });
    parts.push({ kind: "mention", token: span.token });
    cursor = span.end;
  }
  if (cursor < text.length) parts.push({ kind: "text", text: text.slice(cursor) });
  return parts;
}

/** Drops one `@token` and a single neighboring space so the sentence does not keep a double gap. */
export function removeMentionSpan(text: string, start: number, end: number): { text: string; caret: number } {
  let from = start;
  let to = end;
  const spaceBefore = from > 0 && text[from - 1] === " ";
  const spaceAfter = to < text.length && text[to] === " ";
  if (spaceBefore && (spaceAfter || to === text.length)) from -= 1;
  else if (spaceAfter) to += 1;
  return { text: text.slice(0, from) + text.slice(to), caret: from };
}

/**
 * The browser deleted a chip and left the spaces around it.
 * Returns the cleaned sentence when `next` is `previous` with exactly one mention token removed.
 */
export function tidyMentionDeletion(previous: string, next: string): { text: string; caret: number } | null {
  if (previous === next) return null;
  const matches = mentionSpans(previous).filter((span) => previous.slice(0, span.start) + previous.slice(span.end) === next);
  if (matches.length !== 1) return null;
  const span = matches[0];
  return removeMentionSpan(previous, span.start, span.end);
}

export function mentionTokenLabel(token: string) {
  const skill = /^skill:/i.test(token);
  if (skill) {
    const name = token.slice(token.indexOf(":") + 1);
    return { label: name || "skill", title: `@${token}`, path: token, folder: false, skill: true };
  }
  const folder = token.endsWith("/");
  const path = folder ? token.slice(0, -1) : token;
  const name = fileName(path) || path;
  return { label: folder ? `${name}/` : name, title: folder ? `${path}/` : path, path, folder, skill: false };
}

/** Composer text with mention tokens shown as file names, for a one-line preview. */
export function displayMentions(text: string) {
  return text.replace(mentionTokenPattern(), (_match, lead: string, token: string) => `${lead}${mentionTokenLabel(token).label}`);
}

/** Whole-file context that a composer `@token` stands for, or null for selections and browser elements. */
export function contextMentionToken(item: { page?: unknown; text: string | null; startLine: number | null; endLine: number | null; path: string; folder?: boolean }) {
  if (item.page || item.text != null || item.startLine != null || item.endLine != null) return null;
  const path = item.path.replace(/[\\/]+$/, "");
  return item.folder ? `${path}/` : path;
}
