import type { AgentHistoryCursor } from "../../../../types/git";
import type { AgentSession } from "../../../../types/agents";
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

export type ProjectSnapshot = { at: number; states: Record<string, SessionState>; sessions: AgentSession[]; agent: string };

/**
 * Keeps the last chat of every recent project before a second chat of any. Each snapshot lists its most recent chat first.
 * The last chat of the newest project always stays, so switching back is immediate.
 */
export function trimSnapshots(snapshots: Map<string, ProjectSnapshot>, maxProjects = 12, maxBytes = 64 * 1024 * 1024) {
  for (const key of [...snapshots.keys()].slice(0, -maxProjects)) snapshots.delete(key);
  const projects = [...snapshots.values()].reverse().map(({ states }) => ({ states, chats: Object.entries(states) }));
  const depth = Math.max(0, ...projects.map(({ chats }) => chats.length));
  for (let place = 0; place < depth; place++) {
    for (const [index, { states, chats }] of projects.entries()) {
      if (!chats[place]) continue;
      const [key, { items }] = chats[place];
      const bytes = estimate(items);
      if (bytes <= maxBytes || (index === 0 && place === 0)) maxBytes -= bytes;
      else delete states[key];
    }
  }
}

/** Keeps the rows that a second read did not change, so they are not rendered again. */
export function reuseItems(shown: TranscriptItem[], read: TranscriptItem[]) {
  if (!shown.length || read === shown) return read;
  const byId = new Map(shown.map(item => [item.id, item]));
  const items = read.map(item => {
    const known = byId.get(item.id);
    return known && JSON.stringify(known) === JSON.stringify(item) ? known : item;
  });
  return items.length === shown.length && items.every((item, index) => item === shown[index]) ? shown : items;
}
