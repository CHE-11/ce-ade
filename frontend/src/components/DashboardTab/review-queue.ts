import type { AgentQuestionRequest } from "../../../../types/agents";
import type { AgentPermissionRequest } from "../../lib/stores/agents";

export type ReviewChat = {
  /** Folder the request came from. A terminal task can wait without a chat. */
  project: string | null;
  projectId: string | null;
  projectName: string;
  agent: string | null;
  agentLabel: string;
  session: string | null;
  title: string;
};

type Shared = { id: string; since: number; chat: ReviewChat };
export type ApprovalReview = Shared & { kind: "approval"; request: AgentPermissionRequest };
export type QuestionReview = Shared & { kind: "question"; request: AgentQuestionRequest };
export type ReviewItem = ApprovalReview | QuestionReview;

/** An answered request keeps its place for a while. Then the next one cannot slide under the pointer. */
export type QueueEntry = { item: ReviewItem; outcome?: string; goneAt?: number };

export const HOLD_MS = 1200;

/** Oldest first, so a new request never pushes the others down. */
export function orderReviews(items: ReviewItem[]) {
  return [...items].sort((left, right) => left.since - right.since || left.id.localeCompare(right.id));
}

/** Adds new requests at the end and marks the ones that are no longer pending. */
export function mergeQueue(shown: readonly QueueEntry[], items: readonly ReviewItem[], outcomes: ReadonlyMap<string, string>, now: number): QueueEntry[] {
  const pending = new Map(items.map((item) => [item.id, item]));
  const next = shown.map((entry): QueueEntry => {
    const live = pending.get(entry.item.id);
    if (live) return { item: live };
    if (entry.goneAt !== undefined) return entry;
    return { item: entry.item, goneAt: now, outcome: outcomes.get(entry.item.id) ?? "No longer waiting" };
  });
  const known = new Set(shown.map((entry) => entry.item.id));
  for (const item of items) if (!known.has(item.id)) next.push({ item });
  return next;
}

export function releaseQueue(shown: readonly QueueEntry[], now: number) {
  return shown.filter((entry) => entry.goneAt === undefined || now - entry.goneAt < HOLD_MS);
}

function count(total: number, name: string) {
  return total ? [`${total} ${name}${total === 1 ? "" : "s"}`] : [];
}

/** One plain line about what is waiting, such as "2 commands and 1 question are waiting on you". */
export function reviewHeadline(items: readonly ReviewItem[], isCommand: (item: ApprovalReview) => boolean) {
  const approvals = items.filter((item): item is ApprovalReview => item.kind === "approval");
  const commands = approvals.filter(isCommand).length;
  const parts = [
    ...count(commands, "command"),
    ...count(approvals.length - commands, "approval"),
    ...count(items.length - approvals.length, "question"),
  ];
  if (!parts.length) return "Nothing is waiting on you";
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0];
  return `${list} ${items.length === 1 ? "is" : "are"} waiting on you`;
}

/** "Just now", "4m", "2h 5m", "3d". */
export function waitLabel(ms: number) {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

/** Elapsed time of a running turn, to the second. */
export function elapsedLabel(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}
