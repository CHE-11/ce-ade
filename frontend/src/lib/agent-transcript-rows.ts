import type { TranscriptItem } from "./stores/agents";

export const TRANSCRIPT_VIRTUAL_THRESHOLD = 40;
export const TRANSCRIPT_OVERSCAN = 6;

export type TranscriptGroup =
  | { kind: "item"; key: string; item: TranscriptItem; index: number; showCompletionNote: boolean }
  | { kind: "activity"; key: string; items: Extract<TranscriptItem, { kind: "tool" }>[] }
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

/** Groups a transcript the same way the chat view does: live turns stay open, finished turns collapse. */
export function groupTranscript(items: readonly TranscriptItem[], start = 0, end = items.length): TranscriptGroup[] {
  const rows: TranscriptGroup[] = [];
  for (let index = start; index < end; index += 1) {
    const item = items[index];
    if (item.kind === "tool") {
      const activity = [item];
      while (index + 1 < end && items[index + 1]?.kind === "tool" && items[index + 1].turnId === item.turnId) {
        activity.push(items[++index] as typeof item);
      }
      rows.push({ kind: "activity", key: `activity-${item.turnId}-${item.id}`, items: activity });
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
    let summaryIndex = hasResult ? lastIndex - 1 : lastIndex;
    while (summaryIndex > index) {
      const candidate = items[summaryIndex];
      if (candidate.kind === "message" && candidate.text.trim()) break;
      summaryIndex -= 1;
    }
    const hasSummary = summaryIndex > index && items[summaryIndex]?.kind === "message";
    const detailCount = lastIndex - index - (hasResult ? 1 : 0) - (hasSummary ? 1 : 0);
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

// A result can collapse the entire live turn. Reuse only the immutable
// prefix before its user row, even for history replacements and truncation.
export function indexTranscript(items: readonly TranscriptItem[], previous?: {
  items: readonly TranscriptItem[]; rows: TranscriptGroup[];
}) {
  if (previous) {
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
  if (row.kind === "activity") return row.items.length === 1 ? 44 : 30;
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
  const input = item.rawInput && typeof item.rawInput === "object" ? item.rawInput as Record<string, unknown> : {};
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
  for (let index = 0; index < rows.length; index += 1) {
    const haystack = searchable(items, rows[index], caseSensitive);
    if (haystack.includes(needle)) matches.push(index);
  }
  return matches;
}
