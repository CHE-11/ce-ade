import type { AgentHistoryCursor } from "../../../../types/git";
import type { SessionState, TranscriptItem } from "../stores/agents";

// Keep the newest page boundary when a user scrolls back. Dropping an arbitrary
// prefix on the next streamed event would leave a gap before the saved cursor.
export function retainTail(session: Pick<SessionState, "pageBoundary" | "older">, items: TranscriptItem[], limit: number) {
  if (items.length <= limit) return { items };
  const boundary = session.pageBoundary;
  if (boundary) {
    const start = items.indexOf(boundary.first);
    if (start >= items.length - limit) {
      return { items: items.slice(start), older: boundary.cursor, pageBoundary: undefined };
    }
  }
  return { items: items.slice(-limit), older: null, pageBoundary: undefined };
}

export type HistoryBoundary = { first: TranscriptItem; cursor: AgentHistoryCursor };

// Account once when a page arrives. Entries hold weak references via the item
// array key, so deleting a conversation also releases its estimate.
const sizes = new WeakMap<TranscriptItem[], number>();
function estimate(items: TranscriptItem[]) {
  const known = sizes.get(items);
  if (known !== undefined) return known;
  let bytes = items.length * 384;
  for (const item of items) {
    if ("text" in item) bytes += item.text.length * 2;
    if (item.kind === "tool") bytes += JSON.stringify(item).length * 2;
  }
  sizes.set(items, bytes);
  return bytes;
}

export function inactiveHistories(
  states: Record<string, SessionState>, protectedKeys: Set<string>, recent: Map<string, number>,
  maxChats = 8, maxBytes = 16 * 1024 * 1024,
) {
  const candidates: [string, number][] = [];
  for (const [key, state] of Object.entries(states)) {
    if (protectedKeys.has(key) || !state.recordId || !state.historyLoaded || !state.items.length ||
        state.readingHistory || state.readingOlder || state.running || state.queue.length ||
        state.rewind || state.synced || state.error || state.items.some(row => row.turnId !== "history")) continue;
    candidates.push([key, estimate(state.items)]);
  }
  candidates.sort(([a], [b]) => (recent.get(b) ?? 0) - (recent.get(a) ?? 0));
  const expired: string[] = [];
  for (const [key, bytes] of candidates) {
    if (maxChats <= 0 || bytes > maxBytes) expired.push(key);
    else { maxChats--; maxBytes -= bytes; }
  }
  return expired;
}
