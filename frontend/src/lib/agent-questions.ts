import type { AgentQuestionRequest } from "../../../types/agents";
import { isAskQuestionTool } from "./agent-questions-match.mjs";

export { isAskQuestionTool };

function projectPathKey(path: string): string {
  const slashed = path.replaceAll("\\", "/").replace(/\/+$/, "");
  const nodeWin =
    typeof globalThis !== "undefined" &&
    (globalThis as { process?: { platform?: string } }).process?.platform === "win32";
  const windows = typeof navigator !== "undefined" ? /windows/i.test(navigator.userAgent) : nodeWin;
  return windows ? slashed.toLowerCase() : slashed;
}

function sameProjectPath(left: string, right: string): boolean {
  return projectPathKey(left) === projectPathKey(right);
}

type QuestionToolItem = { kind: "tool"; title: string; status: string; rawInput?: unknown; rawOutput?: unknown };

export type QuestionTranscriptItem = QuestionToolItem | { kind: string };

function isQuestionToolItem(item: QuestionTranscriptItem): item is QuestionToolItem {
  return item.kind === "tool" && "title" in item && "status" in item;
}

export type QuestionSummary = {
  title: string | null;
  status: "waiting" | "answered" | "skipped" | "failed";
  items: { question: string; answers: string[] }[];
  note?: string;
};

export function cleanOptionLabel(label: string): { label: string; recommended: boolean } {
  const trimmed = label.trim();
  const lower = trimmed.toLowerCase();
  const tag = "(recommended)";
  if (lower.startsWith(tag)) {
    const rest = trimmed.slice(tag.length).replace(/^[\s:-]+/, "").trim();
    return { label: rest, recommended: true };
  }
  if (lower.endsWith(tag)) {
    const head = trimmed.slice(0, trimmed.length - tag.length).replace(/[\s-]+$/, "").trim();
    return { label: head, recommended: true };
  }
  return { label: trimmed, recommended: false };
}

export function questionForSession(
  pending: Record<string, AgentQuestionRequest>,
  params: {
    project: string | null;
    agent: string;
    sessionName: string;
    turnId: string | null;
    active: { agent: string; name: string };
    items?: readonly QuestionTranscriptItem[];
  },
): AgentQuestionRequest | null {
  const list = Object.values(pending);
  if (list.length === 0) return null;

  if (params.turnId) {
    const exactTurn = list.find((q) => q.turnId === params.turnId);
    if (exactTurn) return exactTurn;
  }

  if (params.project) {
    const exactTarget = list.find(
      (q) =>
        q.project &&
        sameProjectPath(q.project, params.project!) &&
        q.agent === params.agent &&
        q.session === params.sessionName,
    );
    if (exactTarget) return exactTarget;
  }

  // Fallback when the backend could not disambiguate multiple running turns.
  if (params.turnId) {
    const hasPendingQuestionTool = Boolean(
      params.items?.some(
        (item) =>
          isQuestionToolItem(item) &&
          (item.status === "pending" || item.status === "in_progress") &&
          isAskQuestionTool(item),
      ),
    );
    const isActiveSession = params.active.agent === params.agent && params.active.name === params.sessionName;
    const unrouted = list.find(
      (q) =>
        q.turnId === null &&
        (!q.project || !params.project || sameProjectPath(q.project, params.project)) &&
        (hasPendingQuestionTool || isActiveSession),
    );
    if (unrouted) return unrouted;
  }

  return null;
}

function parseJsonPayload(value: unknown, depth = 0): Record<string, unknown> | null {
  if (depth > 5 || value == null) return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return null;
    try {
      return parseJsonPayload(JSON.parse(trimmed), depth + 1);
    } catch {
      return null;
    }
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      const parsed = parseJsonPayload(entry, depth + 1);
      if (parsed) return parsed;
    }
    return null;
  }
  if (typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (typeof record.status === "string" || Array.isArray(record.answers) || Array.isArray(record.questions)) {
    return record;
  }
  for (const key of ["structuredContent", "content", "text", "result"]) {
    if (key in record) {
      const nested = parseJsonPayload(record[key], depth + 1);
      if (nested) return nested;
    }
  }
  return null;
}

function unwrapInput(rawInput: unknown): Record<string, unknown> | null {
  if (!rawInput || typeof rawInput !== "object") return null;
  const record = rawInput as Record<string, unknown>;
  if (Array.isArray(record.questions) || typeof record.title === "string") return record;
  for (const key of ["arguments", "input", "args"]) {
    const nested = record[key];
    if (nested && typeof nested === "object" && !Array.isArray(nested)) {
      const inner = nested as Record<string, unknown>;
      if (Array.isArray(inner.questions) || typeof inner.title === "string") return inner;
    }
  }
  return record;
}

export function questionSummaryFrom(
  item: { title: string; status: string; rawInput?: unknown; rawOutput?: unknown },
  text?: string,
): QuestionSummary | null {
  if (!isAskQuestionTool(item)) return null;
  const input = unwrapInput(item.rawInput);
  const title = typeof input?.title === "string" && input.title.trim() ? input.title.trim() : null;
  const inputQuestions = Array.isArray(input?.questions)
    ? input.questions
        .map((entry) => (entry && typeof entry === "object" ? (entry as Record<string, unknown>).question : null))
        .filter((value): value is string => typeof value === "string" && Boolean(value.trim()))
        .map((value) => value.trim())
    : [];

  const output = parseJsonPayload(item.rawOutput) ?? parseJsonPayload(text);
  if (output && output.status === "skipped") {
    return {
      title,
      status: "skipped",
      items: inputQuestions.map((question) => ({ question, answers: [] })),
    };
  }

  if (output && Array.isArray(output.answers)) {
    const items = output.answers
      .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === "object"))
      .map((entry) => {
        const question = typeof entry.question === "string" ? entry.question.trim() : "";
        const selected = Array.isArray(entry.selected)
          ? entry.selected.filter((value): value is string => typeof value === "string" && Boolean(value.trim()))
          : [];
        const other = typeof entry.other === "string" && entry.other.trim() ? entry.other.trim() : null;
        const answers = other ? [...selected, `Other: ${other}`] : selected;
        return { question, answers };
      })
      .filter((entry) => entry.question || entry.answers.length > 0);
    const note = typeof output.note === "string" && output.note.trim() ? output.note.trim() : undefined;
    return {
      title,
      status: "answered",
      items,
      note,
    };
  }

  if (item.status === "failed") {
    return {
      title,
      status: "failed",
      items: inputQuestions.map((question) => ({ question, answers: [] })),
    };
  }

  return {
    title,
    status: item.status === "completed" ? "answered" : "waiting",
    items: inputQuestions.map((question) => ({ question, answers: [] })),
  };
}
