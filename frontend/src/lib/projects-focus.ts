import type { TerminalStatus } from "./stores/terminals";

const actions = {
  approval: "Approve",
  question: "Reply",
  plan: "Review plan",
  attention: "Review",
  failure: "Investigate",
  complete: "Review",
} as const;

export type FocusStatus = keyof typeof actions;
export type FocusItem = {
  key: string;
  project: string;
  title: string;
  /** The tree label can include a request summary. Keep it out of the ranking prompt. */
  displayTitle?: string;
  kind: "chat" | "terminal";
  status: FocusStatus;
  open: () => Promise<unknown>;
};

export function focusChatStatus(approval: boolean, question: boolean, kind?: string, finished?: boolean, plan = false): FocusStatus | null {
  if (approval) return "approval";
  if (question) return "question";
  if (plan && kind !== "running") return "plan";
  if (kind === "failure") return "failure";
  if (kind === "attention") return finished ? "complete" : "attention";
  return null;
}

export function focusTerminalStatus(status: TerminalStatus, hasCommand: boolean): FocusStatus | null {
  if (status.startsWith("Failed")) return "failure";
  return hasCommand && status === "Complete" ? "complete" : null;
}

function priority(item: FocusItem) {
  return item.status === "complete" ? 2 : item.status === "failure" ? 1 : 0;
}

export const FOCUS_IGNORE_MS = 60 * 60 * 1000;

export function focusCandidates(items: FocusItem[], attentionOnly = false, ignoredUntil: Record<string, number> = {}, now = Date.now()) {
  const eligible = items.filter(item => item.status !== "complete" || (!attentionOnly && !(ignoredUntil[item.key] > now)));
  return [...new Map(eligible.map(item => [item.key, item])).values()]
    .sort((a, b) => priority(a) - priority(b) || a.key.localeCompare(b.key))
    .slice(0, 60);
}

// The gateway sees only temporary indexes and display metadata. Never serialize navigation keys.
export function focusPrompt(items: FocusItem[]) {
  return JSON.stringify(items.map(({ project, title, kind, status }, id) => ({
    id, project: project.slice(0, 80), title: title.slice(0, 120), kind, status, action: actions[status],
  })));
}

export function focusRows(items: FocusItem[], raw = "") {
  const ranks = new Map<number, number>();
  try {
    const parsed: unknown = JSON.parse(raw || "[]");
    if (Array.isArray(parsed)) {
      for (const row of parsed) {
        const id = row?.id;
        if (Number.isInteger(id) && items[id] && !ranks.has(id) && row.action === actions[items[id].status]) {
          ranks.set(id, ranks.size);
        }
      }
    }
  } catch { /* Keep local ordering on malformed replies. */ }
  const rows = items.map((item, id) => ({ item, action: actions[item.status], rank: ranks.get(id) ?? Infinity }))
    .sort((a, b) => priority(a.item) - priority(b.item) || a.rank - b.rank)
    .slice(0, 5);
  return { rows, local: !ranks.size };
}

export function focusDelay(key: string, previous: string, manual: boolean, lastStart: number, now = Date.now()) {
  if (!key || (!manual && key === previous)) return null;
  return manual || !lastStart ? 0 : Math.max(5000, lastStart + 30000 - now);
}

export function scheduleFocus(
  request: (signal: AbortSignal) => Promise<string>,
  delay: number,
  onStart: () => void,
  onResult: (raw: string) => void,
) {
  const controller = new AbortController();
  const timer = setTimeout(async () => {
    onStart();
    const result = await request(controller.signal).catch(() => "");
    if (!controller.signal.aborted) onResult(result);
  }, delay);
  return () => {
    clearTimeout(timer);
    controller.abort();
  };
}
