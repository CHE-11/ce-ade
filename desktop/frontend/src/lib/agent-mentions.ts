import type { MentionHit, MentionKind } from "../../../types/workbench";
import { mediaInfo } from "./agent-media";
import { pathMentionToken } from "./agent-context";
import { fencedCodeRanges } from "./markdown-fences";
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
  { id: "skill", aliases: ["skill", "skills"], label: "Skills", hint: "Add a skill or a folder of skills" },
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
  if (fencedCodeRanges(before).some((range) => start >= range.start && start < range.end)) return null;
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
  if (/[/:.\\]/.test(needle)) return [];
  return MENTION_FILTERS.filter(filter => filter.aliases.some(alias => alias.startsWith(needle)));
}

function compactText(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function splitTokens(value: string) {
  const tokens: string[] = [];
  let current = "";
  const chars = [...value];
  for (let index = 0; index < chars.length; index += 1) {
    const char = chars[index];
    if (!/[a-z0-9]/i.test(char)) {
      if (current) tokens.push(current.toLowerCase());
      current = "";
      continue;
    }
    const prev = chars[index - 1] ?? "";
    const next = chars[index + 1] ?? "";
    const camel = /[a-z]/.test(prev) && /[A-Z]/.test(char);
    const acronymEnd = /[A-Z]/.test(prev) && /[A-Z]/.test(char) && /[a-z]/.test(next);
    const digitEdge = Boolean(prev) && /\d/.test(prev) !== /\d/.test(char) && /[a-z0-9]/i.test(prev);
    if (current && (camel || acronymEnd || digitEdge)) {
      tokens.push(current.toLowerCase());
      current = "";
    }
    current += char;
  }
  if (current) tokens.push(current.toLowerCase());
  return tokens;
}

function isSubsequence(haystack: string, needle: string) {
  let index = 0;
  for (const char of haystack) {
    if (char === needle[index]) index += 1;
    if (index === needle.length) return true;
  }
  return needle.length === 0;
}

function tokensAlign(query: string[], candidate: string[]) {
  if (query.length === 0 || candidate.length === 0) return false;
  let cursor = 0;
  for (const token of query) {
    let found = -1;
    for (let index = cursor; index < candidate.length; index += 1) {
      const item = candidate[index];
      if (item === token || item.startsWith(token) || (token.length >= 3 && item.includes(token))) {
        found = index;
        break;
      }
    }
    if (found < 0) return false;
    cursor = found + 1;
  }
  return true;
}

function editDistanceAtMost(left: string, right: string, max: number) {
  if (!left || !right || Math.abs(left.length - right.length) > max) return false;
  const rows = left.length;
  const cols = right.length;
  let prev = Array.from({ length: cols + 1 }, (_, index) => index);
  for (let i = 1; i <= rows; i += 1) {
    const current = [i];
    let rowMin = i;
    for (let j = 1; j <= cols; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      const value = Math.min(prev[j] + 1, current[j - 1] + 1, prev[j - 1] + cost);
      current[j] = value;
      rowMin = Math.min(rowMin, value);
    }
    if (rowMin > max) return false;
    prev = current;
  }
  const distance = prev[cols];
  return distance > 0 && distance <= max;
}

/** Higher is better. Null when `text` does not match `query`. */
export function localScore(text: string, query: string): number | null {
  return query.trim() ? scoreLabel(indexLabel(text), indexQuery(query)) : 0;
}

function indexQuery(query: string) {
  const needle = query.trim().toLowerCase();
  return { needle, compactQuery: compactText(needle), queryTokens: splitTokens(query.trim()) };
}

function indexLabel(text: string) {
  const haystack = text.toLowerCase();
  const name = fileName(text);
  const nameLower = name.toLowerCase();
  const stem = nameLower.replace(/\.[^.]+$/, "") || nameLower;
  const compactName = compactText(name);
  const compactStem = compactText(stem);
  const compactPath = compactText(text);
  const nameTokens = splitTokens(name);
  const pathTokens = name === text ? nameTokens : splitTokens(text);
  return { haystack, name, nameLower, stem, compactName, compactStem, compactPath, nameTokens, pathTokens };
}

function scoreLabel(label: ReturnType<typeof indexLabel>, query: ReturnType<typeof indexQuery>) {
  const { haystack, name, nameLower, stem, compactName, compactStem, compactPath, nameTokens, pathTokens } = label;
  const { needle, compactQuery, queryTokens } = query;

  if (needle.startsWith(".") && compactQuery) {
    const ext = nameLower.includes(".") ? nameLower.slice(nameLower.lastIndexOf(".") + 1) : "";
    if (ext === compactQuery) return 8600 - name.length;
    if (ext.startsWith(compactQuery)) return 8200 - name.length;
  }

  if (!compactQuery) {
    if (nameLower.includes(needle) || haystack.includes(needle)) return 1000;
    return null;
  }

  if (nameLower === needle) return 10000 - name.length;
  if (stem === needle) return 9600 - name.length;
  if (compactName === compactQuery || compactStem === compactQuery) return 9200 - name.length;
  if (nameLower.startsWith(needle)) return 8800 - name.length;
  if (stem.startsWith(needle)) return 8500 - name.length;
  if (compactStem.startsWith(compactQuery)) return 8200 - name.length;
  if (compactName.startsWith(compactQuery)) return 8000 - name.length;
  if (tokensAlign(queryTokens, nameTokens)) return 7600 - name.length;
  const inName = nameLower.indexOf(needle);
  if (inName >= 0) return 7200 - inName;
  if (compactStem.includes(compactQuery)) return 7000 - name.length;
  if (compactName.includes(compactQuery)) return 6800 - name.length;
  if (tokensAlign(queryTokens, pathTokens)) return 6400 - name.length;
  const inPath = haystack.indexOf(needle);
  if (inPath >= 0) return 6000 - inPath;
  if (compactPath.includes(compactQuery)) return 5600 - name.length;

  const acronym = nameTokens.map((token) => token[0] ?? "").join("");
  if (compactQuery.length >= 2 && (acronym.startsWith(compactQuery) || acronym.includes(compactQuery))) {
    return 5200 - name.length;
  }

  if (isSubsequence(compactName, compactQuery)) return 3600 - name.length;
  if (isSubsequence(compactPath, compactQuery) || isSubsequence(haystack, needle)) return 3000 - name.length;

  if (compactQuery.length >= 4) {
    const max = compactQuery.length >= 8 ? 2 : 1;
    if (editDistanceAtMost(compactQuery, compactStem, max) || nameTokens.some((token) => editDistanceAtMost(compactQuery, token, max))) {
      return 1800 - name.length;
    }
  }
  return null;
}

/** Keep the original two-part token readable while preserving the label for saved chats. */
export function chatMentionToken(agent: string, session: string, title?: string, recordId = "") {
  const suffix = title ? `:${encodeURIComponent(recordId)}:${encodeURIComponent(title)}` : "";
  return `chat:${encodeURIComponent(agent)}:${encodeURIComponent(session)}${suffix}`;
}

export function parseChatMention(token: string) {
  if (!/^chat:/i.test(token)) return null;
  const rest = token.slice(token.indexOf(":") + 1);
  const split = rest.indexOf(":");
  if (split <= 0 || split === rest.length - 1) return null;
  try {
    const [agent, session, , title] = rest.split(":").map(decodeURIComponent);
    return session ? { agent, session, ...(title && { title }) } : null;
  } catch {
    return null;
  }
}

/** User and assistant text from a chat, clipped to the latest part when it is long. */
export function formatChatTranscript(items: readonly { kind: string; text?: string }[], limit = 16000) {
  const lines: string[] = [];
  let length = 0;
  for (let i = items.length - 1; i >= 0 && length < limit; i--) {
    const item = items[i];
    if (item.kind !== "user" && item.kind !== "message") continue;
    const text = item.text?.trim() ?? "";
    if (!text) continue;
    const label = item.kind === "user" ? "User" : "Assistant";
    const line = `${label}:\n${text.slice(-limit)}`;
    length += line.length + (lines.length ? 2 : 0);
    lines.push(line);
  }
  return lines.reverse().join("\n\n").slice(-limit);
}

/** Shared labels are indexed once for the open menu. */
export function indexMentionLabels<T>(items: T[], labelsOf: (item: T) => string[]) {
  const labels = new Map<string, ReturnType<typeof indexLabel>>();
  const rows = items.map(item => Array.from(new Set(labelsOf(item)), text => {
    const existing = labels.get(text);
    if (existing) return existing;
    const label = indexLabel(text);
    labels.set(text, label);
    return label;
  }));
  return (query: string) => {
    const parsed = indexQuery(query);
    return rows.map(row => {
      if (!parsed.needle) return 0;
      let best: number | null = null;
      for (const label of row) {
        const score = scoreLabel(label, parsed);
        if (score != null && (best == null || score > best)) best = score;
      }
      return best;
    });
  };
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
  return /(^|\s)@("(?:\\.|[^"\\\r\n])*"|[^\s@]+)/g;
}

/** Completed `@path` tokens. `start` is the `@`. */
export function mentionSpans(text: string): MentionSpan[] {
  const spans: MentionSpan[] = [];
  if (!text.includes("@")) return spans;
  const code = fencedCodeRanges(text);
  for (const match of text.matchAll(mentionTokenPattern())) {
    const start = (match.index ?? 0) + match[1].length;
    if (code.some((range) => start >= range.start && start < range.end)) continue;
    spans.push({ token: match[2], start, end: start + match[2].length + 1 });
  }
  return spans;
}

// Track the expanded @ characters across edits, even when two tokens are identical.
export function movePlainMentions(starts: Set<number>, previous: string, next: string, caret: number | null) {
  if (!starts.size || previous === next) return starts;
  const delta = next.length - previous.length;
  let prefix = 0;
  const limit = Math.min(previous.length, next.length, caret == null ? next.length : caret - Math.max(0, delta));
  while (prefix < limit && previous[prefix] === next[prefix]) prefix++;
  let suffix = next.length;
  while (suffix > prefix && suffix - delta > prefix && previous[suffix - delta - 1] === next[suffix - 1]) suffix--;
  const moved = new Set<number>();
  for (const start of starts) {
    if (start < prefix) moved.add(start);
    else if (start + delta >= suffix) moved.add(start + delta);
  }
  return moved;
}

export type ComposerPart = { kind: "text"; text: string } | { kind: "mention"; token: string };

/**
 * Splits composer text into words and mention chips.
 * The token that contains `caret` stays text so the mention menu can keep editing it.
 * Pass null when nothing is being edited and every token should be a chip.
 */
export function composerParts(text: string, caret: number | null, spans = mentionSpans(text), plainStarts?: ReadonlySet<number>): ComposerPart[] {
  const parts: ComposerPart[] = [];
  let cursor = 0;
  for (const span of spans) {
    if (plainStarts?.has(span.start) || (caret != null && caret >= span.start && caret <= span.end)) continue;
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
  if (next.length >= previous.length || !previous.includes("@")) return null;
  const matches = mentionSpans(previous).filter((span) => previous.slice(0, span.start) + previous.slice(span.end) === next);
  if (matches.length !== 1) return null;
  const span = matches[0];
  return removeMentionSpan(previous, span.start, span.end);
}

export function mentionTokenLabel(token: string) {
  if (token.startsWith('"') && token.endsWith('"')) {
    try {
      token = JSON.parse(token);
    } catch {
      // Keep manually typed, incomplete escapes literal.
    }
  }
  const chat = parseChatMention(token);
  if (chat) {
    return {
      label: chat.title || chat.session || "Chat",
      title: `${chat.agent} · ${chat.session}`,
      path: token,
      folder: false,
      skill: false,
      chat: true,
      agent: chat.agent,
      session: chat.title ? "" : chat.session,
    };
  }
  const skill = /^skill:/i.test(token);
  if (skill) {
    const name = token.slice(token.indexOf(":") + 1);
    return { label: name || "skill", title: `@${token}`, path: token, folder: false, skill: true, chat: false, agent: "", session: "" };
  }
  const folder = token.endsWith("/");
  const path = folder ? token.slice(0, -1) : token;
  const name = fileName(path) || path;
  return { label: folder ? `${name}/` : name, title: folder ? `${path}/` : path, path, folder, skill: false, chat: false, agent: "", session: "" };
}

/** Composer text with mention tokens shown as file names, for a one-line preview. */
export function displayMentions(text: string) {
  return text.replace(mentionTokenPattern(), (_match, lead: string, token: string) => `${lead}${mentionTokenLabel(token).label}`);
}

/** Whole-file context that a composer `@token` stands for, or null for selections and browser elements. */
export function contextMentionToken(item: {
  page?: unknown;
  chat?: { agent: string; session: string; project?: string; mention?: boolean };
  text: string | null;
  startLine: number | null;
  endLine: number | null;
  path: string;
  folder?: boolean;
}) {
  if (item.chat?.mention) return item.path;
  if (item.chat) return item.chat.project ? null : chatMentionToken(item.chat.agent, item.chat.session);
  if (item.page || item.text != null || item.startLine != null || item.endLine != null) return null;
  return pathMentionToken(item.path, item.folder);
}
