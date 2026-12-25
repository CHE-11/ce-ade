import { create } from "zustand";

type Level = "info" | "success" | "skip" | "error";
export type CompletionExchange = {
  instructions: string;
  prompt: string;
  maxOutputTokens: number;
  outcome?: string;
  response?: string;
  insertion?: string;
  removed?: string;
};
export type LogEntry = { id: number; root: string; time: number; message: string; level: Level; repeats: number; stats?: CompletionStats; exchange?: CompletionExchange };
// Separate bounded, session-only histories. Clearing one never affects the other.
function createExchangeLog() {
  let sequence = 0;

  const useEntries = create<LogEntry[]>(() => []);

  function start(root: string, message: string, level: Level = "info", exchange?: CompletionExchange, stats?: CompletionStats) {
    const id = ++sequence;
    useEntries.setState(lines => {
      const last = lines.at(-1);
      const time = Date.now();
      if (level === "skip" && last?.root === root && last.message === message && time - last.time < 2000) {
        return [...lines.slice(0, -1), { ...last, time, repeats: last.repeats + 1 }];
      }
      return [...lines.slice(-199), { id, root, time, message, level, repeats: 1, stats, exchange }];
    }, true);
    return id;
  }

  // Update only the original row. A late response must never restore a cleared prompt.
  function finish(id: number, outcome: string, level: Level, response?: string, insertion?: string, removed?: string) {
    useEntries.setState(lines => lines.map(line =>
      line.id === id && line.exchange && !line.exchange.outcome
        ? { ...line, level, exchange: { ...line.exchange, outcome, response, insertion, removed } }
        : line
    ), true);
  }

  function clear(root: string) {
    useEntries.setState(lines => lines.filter(line => line.root !== root), true);
  }

  return { useEntries, start, finish, clear };
}

export const {
  useEntries: useCompletionLog, start: logCompletion, finish: finishCompletion, clear: clearCompletionLog,
} = createExchangeLog();

// Focus ranks all projects in one request, so it has no active-project filter.
export const focusLog = createExchangeLog();
export const worktreeNameLog = createExchangeLog();

/** Best-effort removal of credentials from text shown in logs. */
export function redactLogText(text: string) {
  return text
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, "[redacted]")
    .replace(/((?:authorization|api[_-]?key|token|secret|password)["']?\s*[:=]\s*)(?:(?:Bearer|Basic)\s+)?(?:"[^"]*"|'[^']*'|[^\s,;}]+)/gi, "$1[redacted]")
    .replace(/\bBearer\s+[\w.~+/=-]{8,}/gi, "Bearer [redacted]")
    .replace(/\b(?:sk|pk|rk|vck|vcp|gh[pousr]|github_pat|glpat|xox[abprs]|hf|npm)[-_][\w-]{8,}/g, "[redacted]")
    .replace(/\b(?:AKIA[A-Z0-9]{16}|AIza[\w-]{30,}|eyJ[\w-]+\.[\w-]+\.[\w-]+)/g, "[redacted]");
}

// SDK errors can include the entire request body. Only expose known categories.
export function completionFailure(error: unknown) {
  const status = (error as { statusCode?: number } | null)?.statusCode;
  const message = error instanceof Error ? error.name + " " + error.message : String(error);
  if (status === 429) return "Rate limited (429)";
  if (status === 401 || status === 403 || /gateway key|api key/i.test(message)) return "Check the gateway key and model access in AI Chat settings";
  if (status === 402) return "Check gateway credits (402)";
  if (status === 404) return "Model unavailable (404)";
  if (/timeout|timed out|AbortError/i.test(message)) return "Request timed out";
  if (/offline|network|fetch|could not reach/i.test(message)) return "Cannot reach the gateway";
  return typeof status === "number" ? `Gateway error (${status})` : "Request failed. Check the gateway and model settings";
}
export type CompletionStats = {
  mode: "Automatic" | "Manual" | "Cached";
  contextMs: number;
  delayMs: number;
  rulesMs: number;
  setupMs?: number;
  generationMs?: number;
  processingMs?: number;
  totalMs?: number;
  shownMs?: number;
  state?: string;
  partial?: boolean;
};

export function updateCompletion(id: number, patch: Partial<CompletionStats>) {
  useCompletionLog.setState(lines => lines.map(line => line.id === id && line.stats
    ? { ...line, stats: { ...line.stats, ...patch } } : line), true);
}

export function completionSummary(lines: LogEntry[]) {
  const rows = lines.flatMap(line => line.stats ? [line.stats] : []);
  const shown = rows.flatMap(row => row.shownMs === undefined ? [] : [row.shownMs]).sort((a,b) => a-b);
  const cached = rows.filter(row => row.mode === "Cached").length;
  const accepted = rows.filter(row => row.state === "Accepted" && row.shownMs !== undefined).length;
  const middle = Math.floor(shown.length / 2);
  const median = shown.length ? Math.round((shown[middle] + shown[Math.floor((shown.length-1)/2)]) / 2) : undefined;
  return { median, accepted, shown: shown.length, cached, requests: rows.length - cached };
}
