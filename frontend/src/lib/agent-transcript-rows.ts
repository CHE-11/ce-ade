import type { TranscriptItem } from "./stores/agents";
import { isAskQuestionTool } from "./agent-questions-match.mjs";
import { codeModeLabel } from "./code-mode";

export const TRANSCRIPT_VIRTUAL_THRESHOLD = 40;
export const TRANSCRIPT_OVERSCAN = 6;

export type TranscriptActivityItem = Extract<TranscriptItem, { kind: "tool" | "thought" }>;

export type TranscriptGroup =
  | { kind: "item"; key: string; item: TranscriptItem; index: number; showCompletionNote: boolean }
  | { kind: "activity"; key: string; items: TranscriptActivityItem[] }
  | {
      kind: "run";
      key: string;
      groupKey: string;
      userIndex: number;
      summaryIndex: number;
      lastIndex: number;
      endIndex: number;
      hasResult: boolean;
      hasSummary: boolean;
      detailCount: number;
    };

/** Use the same boundary for completion and rendering. A pre-tool update isn't a reply. */
export function finalReplyIndex(items: readonly TranscriptItem[], turnId: string, end = items.length) {
  for (let i = end - 1; i >= 0; i--) {
    const item = items[i];
    if (item.turnId === turnId && startupWarning(item)) continue;
    if (item.turnId !== turnId || item.kind === "user" || item.kind === "result" ||
        item.kind === "tool" || item.kind === "plan" || item.kind === "permission") break;
    if (item.kind === "message" && item.text.trim()) return i;
  }
  return -1;
}

export function savedFinalReply(live: readonly TranscriptItem[], saved: readonly TranscriptItem[], turnId: string) {
  const reply = saved[finalReplyIndex(saved, "history")];
  if (reply?.kind !== "message") return;
  const history = [...saved].reverse();
  const start = history.findIndex(item => item.kind === "user");
  const prompt = history[start];
  const current = live.filter(item => item.turnId === turnId).reverse();
  const tool = current.find(item => item.kind === "tool");
  if (tool) {
    const tail = start < 0 ? history : history.slice(0, start);
    if (!tail.some(item => item.kind === "tool" && item.id === tool.id)) return;
  } else {
    const user = current.find(item => item.kind === "user");
    if (prompt?.kind !== "user" || user?.kind !== "user" || !user.text.trim() ||
        (prompt.text.trim() !== user.text.trim() && !prompt.text.trim().endsWith("\n" + user.text.trim()))) return;
    if (live.some(item => item.turnId !== turnId && (item.id === prompt.id ||
        (item.kind === "user" && item.text.trim() === user.text.trim())))) return;
  }
  if (live.some(item => item.turnId === turnId && item.kind === "message" && item.text.trim() === reply.text.trim())) return;
  return reply.text;
}

/** Groups a transcript the same way the chat view does: live turns stay open, finished turns collapse. */
export function startupWarning(item: TranscriptItem) {
  if (item.kind !== "tool" || item.status !== "failed") return null;
  const server = /^mcp__(.+)__startup$/i.exec(item.title.trim())?.[1];
  return server ? `MCP server "${server}" failed to start. Its tools are unavailable.` : null;
}

/** Thoughts and ordinary tools fold together. Questions and startup warnings stay visible. */
export function collapsibleActivity(item: TranscriptItem): item is TranscriptActivityItem {
  if (item.kind === "thought") return true;
  if (item.kind !== "tool" || item.images?.length || startupWarning(item) || isAskQuestionTool(item)) return false;
  return true;
}

export function activitySummary(items: readonly TranscriptActivityItem[]) {
  const tools = items.filter((item) => item.kind === "tool");
  const thoughts = items.length - tools.length;
  const parts: string[] = [];
  if (thoughts) parts.push(`${thoughts} thought${thoughts === 1 ? "" : "s"}`);
  if (tools.length) parts.push(`${tools.length} tool call${tools.length === 1 ? "" : "s"}`);
  return parts.join(" · ");
}

function activityContinues(group: Extract<TranscriptGroup, { kind: "activity" }>, item: TranscriptItem): item is TranscriptActivityItem {
  return collapsibleActivity(item) && item.turnId === group.items[0]?.turnId;
}

export function groupTranscript(items: readonly TranscriptItem[], start = 0, end = items.length): TranscriptGroup[] {
  const rows: TranscriptGroup[] = [];
  for (let index = start; index < end; index += 1) {
    const item = items[index];
    if (collapsibleActivity(item)) {
      const activity: TranscriptActivityItem[] = [item];
      while (index + 1 < end) {
        const next = items[index + 1];
        if (!collapsibleActivity(next) || next.turnId !== item.turnId) break;
        activity.push(next);
        index += 1;
      }
      if (!activity.some((entry) => entry.kind === "tool")) {
        for (let offset = 0; offset < activity.length; offset += 1) {
          const thought = activity[offset];
          rows.push({ kind: "item", key: thought.id, item: thought, index: index - activity.length + 1 + offset, showCompletionNote: true });
        }
        continue;
      }
      rows.push({ kind: "activity", key: `activity-${item.turnId}-${activity[0].id}`, items: activity });
      continue;
    }
    if (item.kind !== "user") {
      rows.push({ kind: "item", key: item.id, item, index, showCompletionNote: true });
      continue;
    }
    rows.push({ kind: "item", key: item.id, item, index, showCompletionNote: true });
    let endIndex = index + 1;
    while (endIndex < end && items[endIndex].kind !== "user" && items[endIndex].turnId === item.turnId) endIndex += 1;
    const lastIndex = endIndex - 1;
    const result = items[lastIndex];
    if (lastIndex <= index || !result || (result.kind !== "result" && item.turnId !== "history")) continue;
    const hasResult = result.kind === "result";
    const summaryIndex = Math.max(index, finalReplyIndex(items, item.turnId, hasResult ? lastIndex : endIndex));
    const hasSummary = summaryIndex > index && items[summaryIndex]?.kind === "message";
    let detailCount = lastIndex - index - (hasResult ? 1 : 0) - (hasSummary ? 1 : 0);
    for (let i = index + 1; i < endIndex; i++) {
      const warning = items[i];
      if (!startupWarning(warning)) continue;
      rows.push({ kind: "item", key: warning.id, item: warning, index: i, showCompletionNote: false });
      detailCount--;
    }
    const groupKey = hasResult ? `run-${result.id}` : `run-${item.id}`;
    rows.push({
      kind: "run",
      key: groupKey,
      groupKey,
      userIndex: index,
      summaryIndex,
      lastIndex,
      endIndex,
      hasResult,
      hasSummary,
      detailCount,
    });
    index = lastIndex;
  }
  return rows;
}

// A text batch can only replace the last message/thought or append more.
// Keep a weak link so a retained transcript never pins earlier snapshots.
const textParents = new WeakMap<readonly TranscriptItem[], WeakRef<readonly TranscriptItem[]>>();

export function copyForTextBatch(items: TranscriptItem[]) {
  const next = items.slice();
  textParents.set(next, new WeakRef(items));
  return next;
}

// A result can collapse the entire live turn. Reuse only the immutable
// prefix before its user row, even for history replacements and truncation.
export function indexTranscript(items: readonly TranscriptItem[], previous?: {
  items: readonly TranscriptItem[]; rows: TranscriptGroup[];
}) {
  if (previous) {
    const last = previous.rows.at(-1);
    if (textParents.get(items)?.deref() === previous.items && last?.kind === "activity" && last.items[0]?.turnId !== "history") {
      const previousLast = previous.items.at(-1);
      const nextLast = items.at(-1);
      if (items.length === previous.items.length && previousLast && nextLast && previousLast !== nextLast &&
          last.items.at(-1) === previousLast && collapsibleActivity(nextLast) && nextLast.id === previousLast.id) {
        const grouped = last.items.slice();
        grouped[grouped.length - 1] = nextLast;
        const rows = previous.rows.slice();
        rows[rows.length - 1] = { ...last, items: grouped };
        return { items, reused: rows.length - 1, rows };
      }
      if (items.length === previous.items.length + 1 && nextLast && activityContinues(last, nextLast)) {
        const rows = previous.rows.slice();
        rows[rows.length - 1] = { ...last, items: last.items.concat(nextLast) };
        return { items, reused: rows.length - 1, rows };
      }
    }
    if (last?.kind === "item" && last.index === previous.items.length - 1 &&
        last.item.turnId !== "history" && textParents.get(items)?.deref() === previous.items) {
      // Live text never changes grouping before the last item. A new
      // message after a user row can also leave that row intact.
      const appended = items[last.index + 1];
      if (!(appended && collapsibleActivity(last.item) && collapsibleActivity(appended) && appended.turnId === last.item.turnId &&
          (last.item.kind === "tool" || appended.kind === "tool"))) {
        const unchanged = items[last.index] === last.item;
        const reused = previous.rows.length - (unchanged ? 0 : 1);
        const rows = previous.rows.slice();
        for (let i = last.index + (unchanged ? 1 : 0), row = reused; i < items.length; i++, row++) {
          const item = items[i];
          rows[row] = { kind: "item", key: item.id, item, index: i, showCompletionNote: true };
        }
        return { items, reused, rows };
      }
    }
    let same = 0;
    const limit = Math.min(items.length, previous.items.length);
    while (same < limit && items[same] === previous.items[same]) same++;
    for (let i = previous.rows.length - 1; i >= 0; i--) {
      const row = previous.rows[i];
      if (row.kind !== "item" || row.item.kind !== "user" || row.index >= same) continue;
      return { items, reused: i, rows: previous.rows.slice(0, i).concat(groupTranscript(items, row.index)) };
    }
  }
  return { items, reused: 0, rows: groupTranscript(items) };
}

export function estimateTranscriptHeight(row: TranscriptGroup, expanded: boolean) {
  if (row.kind === "run") return expanded ? 96 + Math.max(0, row.detailCount) * 56 : 96;
  if (row.kind === "activity") return row.items.length === 1 && row.items[0]?.kind === "tool" ? 44 : 30;
  switch (row.item.kind) {
    case "user":
      return 72;
    case "message":
      return 88;
    case "thought":
      return 28;
    case "tool":
      return 44;
    case "plan":
      return 64;
    case "permission":
      return 28;
    case "result":
      return 36;
    default:
      return 48;
  }
}

export function transcriptWindow(
  heights: readonly number[],
  scrollTop: number,
  viewport: number,
  overscan = TRANSCRIPT_OVERSCAN,
  gap = 0,
) {
  if (heights.length === 0) return { start: 0, end: 0, padTop: 0, padBottom: 0 };
  const stride = (index: number) => heights[index] + (index < heights.length - 1 ? gap : 0);
  let offset = 0;
  let start = 0;
  while (start < heights.length && offset + stride(start) < scrollTop) {
    offset += stride(start);
    start += 1;
  }
  let end = start;
  let visible = offset;
  while (end < heights.length && visible < scrollTop + viewport) {
    visible += stride(end);
    end += 1;
  }
  start = Math.max(0, start - overscan);
  end = Math.min(heights.length, end + overscan);
  let padTop = 0;
  for (let index = 0; index < start; index += 1) padTop += stride(index);
  let padBottom = 0;
  for (let index = end; index < heights.length; index += 1) padBottom += stride(index);
  return { start, end, padTop, padBottom };
}

export function transcriptOffset(heights: readonly number[], index: number, gap = 0) {
  let offset = 0;
  const end = Math.max(0, Math.min(index, heights.length));
  for (let row = 0; row < end; row += 1) offset += heights[row] + gap;
  return offset;
}

export function toolLabel(item: Extract<TranscriptItem, { kind: "tool" }>) {
  const warning = startupWarning(item);
  if (warning) return warning;
  const input = item.rawInput && typeof item.rawInput === "object" ? item.rawInput as Record<string, unknown> : {};
  if (isAskQuestionTool(item)) {
    const rawTitle = typeof input.title === "string" && input.title.trim() ? input.title.trim() : null;
    if (rawTitle) return rawTitle;
    const count = Array.isArray(input.questions) ? input.questions.length : 0;
    return count === 1 ? "Clarifying question" : "Clarifying questions";
  }
  const codeMode = codeModeLabel(item);
  if (codeMode) return codeMode;
  const title = item.title.trim();
  const name = title && !/^tool( call)?$/i.test(title)
    ? title
    : typeof input.name === "string" && input.name.trim() ? input.name.trim()
    : item.toolKind && item.toolKind !== "other" ? item.toolKind[0].toUpperCase() + item.toolKind.slice(1)
    : "Tool call";
  const target = [input.command, input.cmd, input.file_path, input.path, input.pattern, input.query, input.url, item.locations[0]?.path]
    .find((value): value is string => typeof value === "string" && Boolean(value.trim()));
  return target && !name.includes(target) ? name + " · " + target : name;
}

export function transcriptItemText(item: TranscriptItem) {
  if (item.kind === "user" || item.kind === "message" || item.kind === "thought") return item.text;
  if (item.kind === "tool") return toolLabel(item);
  if (item.kind === "plan") return item.entries.map((entry) => entry.content).join("\n");
  if (item.kind === "permission") return item.title;
  if (item.kind === "result") return item.result.message ?? item.prompt;
  return "";
}

const searchText = new WeakMap<TranscriptGroup, { raw: string; lower: string }>();

function searchable(items: readonly TranscriptItem[], row: TranscriptGroup, sensitive: boolean) {
  let text = searchText.get(row);
  if (!text) {
    const raw = rowText(items, row);
    text = { raw, lower: raw.toLowerCase() };
    // Avoid duplicating very large tool output in the cache.
    if (raw.length <= 16384) searchText.set(row, text);
  }
  return sensitive ? text.raw : text.lower;
}

function rowText(items: readonly TranscriptItem[], row: TranscriptGroup) {
  return row.kind === "item"
    ? transcriptItemText(row.item)
    : row.kind === "activity"
      ? row.items.map(transcriptItemText).join("\n")
      : items.slice(row.userIndex + 1, row.endIndex).map(transcriptItemText).join("\n");
}

/** First display row whose text contains the query. Used to scroll a virtualized transcript to a find match. */
export function findTranscriptRow(items: readonly TranscriptItem[], rows: readonly TranscriptGroup[], query: string, caseSensitive: boolean) {
  const needle = caseSensitive ? query : query.toLowerCase();
  if (!needle) return -1;
  for (let index = 0; index < rows.length; index += 1) {
    const haystack = searchable(items, rows[index], caseSensitive);
    if (haystack.includes(needle)) return index;
  }
  return -1;
}

/** Display rows whose text contains the query, in transcript order. */
export function findTranscriptMatches(items: readonly TranscriptItem[], rows: readonly TranscriptGroup[], query: string, caseSensitive: boolean) {
  const needle = caseSensitive ? query : query.toLowerCase();
  if (!needle) return [];
  const matches: number[] = [];
  appendMatches(items, rows, needle, caseSensitive, 0, matches);
  return matches;
}

function appendMatches(items: readonly TranscriptItem[], rows: readonly TranscriptGroup[], needle: string,
  caseSensitive: boolean, start: number, matches: number[]) {
  for (let index = start; index < rows.length; index += 1) {
    const haystack = searchable(items, rows[index], caseSensitive);
    if (haystack.includes(needle)) matches.push(index);
  }
}

/** One query per mounted transcript. Carry the shortest unchanged prefix
 * across commits, including frames skipped by the find overlay. */
export function createTranscriptSearch() {
  let last: ReturnType<typeof indexTranscript> | undefined;
  let prefix = 0;
  let cached: { needle: string; sensitive: boolean; matches: number[] } | undefined;
  return {
    commit(index: ReturnType<typeof indexTranscript>, previous?: ReturnType<typeof indexTranscript>) {
      if (last === index) return;
      prefix = last === previous ? Math.min(prefix, index.reused) : 0;
      last = index;
    },
    match(index: ReturnType<typeof indexTranscript>, query: string, sensitive: boolean) {
      if (index !== last) return findTranscriptMatches(index.items, index.rows, query, sensitive);
      const needle = sensitive ? query : query.toLowerCase();
      if (!needle) return [];
      const same = cached && cached.needle === needle && cached.sensitive === sensitive ? cached : undefined;
      const start = same ? prefix : 0;
      if (same && start === index.rows.length && (same.matches.at(-1) ?? -1) < start) return same.matches;
      const matches = same ? same.matches.slice() : [];
      while (matches.length && matches[matches.length - 1] >= start) matches.pop();
      appendMatches(index.items, index.rows, needle, sensitive, start, matches);
      prefix = index.rows.length;
      cached = { needle, sensitive, matches };
      return matches;
    },
  };
}
