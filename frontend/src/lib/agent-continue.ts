import { formatChatTranscript } from "./agent-mentions";
import { selectableAgents } from "./agent-models";

const USAGE_MARKERS = [
  "rate limit",
  "rate_limit",
  "ratelimit",
  "too many requests",
  "429",
  "quota",
  "usage limit",
  "usage exceeded",
  "out of credits",
  "insufficient credits",
  "insufficient_quota",
  "credit balance",
  "resource exhausted",
  "resource_exhausted",
  "limit exceeded",
];

const CONTEXT_MARKERS = ["context window", "context length", "context_length", "too many tokens"];

export const CONTINUE_AFTER_USAGE =
  "Continue this conversation. The previous provider stopped because its usage ran out. Use the prior conversation as context and finish the unfinished work.";

/** True when a provider stopped because its quota, credits, or rate limit ran out. */
export function isUsageExhausted(message: string | null | undefined) {
  const lower = (message ?? "").toLowerCase();
  if (!lower) return false;
  if (CONTEXT_MARKERS.some((marker) => lower.includes(marker))) return false;
  return USAGE_MARKERS.some((marker) => lower.includes(marker));
}

/** Next enabled provider after `current`, following Settings order and wrapping once. */
export function nextContinueAgent(
  current: string,
  known: readonly string[],
  enabledAgents: readonly string[] | null | undefined,
  order: readonly string[] | null | undefined,
  tried: readonly string[] = [],
) {
  const ordered = selectableAgents(known, enabledAgents, order);
  const blocked = new Set([current, ...tried].map((name) => name.trim().toLowerCase()).filter(Boolean));
  if (!ordered.length) return null;
  const start = ordered.findIndex((name) => name.trim().toLowerCase() === current.trim().toLowerCase());
  const rotated = start >= 0 ? [...ordered.slice(start + 1), ...ordered.slice(0, start)] : ordered;
  return rotated.find((name) => !blocked.has(name.trim().toLowerCase())) ?? null;
}

export function conversationContext(session: { continuedContext?: string; items: readonly { kind: string; text?: string }[] }) {
  const transcript = formatChatTranscript(session.items);
  return [session.continuedContext, transcript].filter(Boolean).join("\n\n").slice(-16000);
}

export function hasConversation(session: { continuedContext?: string; items: readonly { kind: string }[] } | null | undefined) {
  return Boolean(session?.continuedContext || session?.items.some((item) => item.kind === "user" || item.kind === "message"));
}
