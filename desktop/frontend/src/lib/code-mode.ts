import type { TranscriptItem } from "./stores/agents";

const TOOL = /(?:^|[.:_]|__)(codemode_(search|describe|execute|resume))$/i;

type ToolLike = {
  title?: string;
  rawInput?: unknown;
};

function inputOf(item: ToolLike) {
  return item.rawInput && typeof item.rawInput === "object" ? item.rawInput as Record<string, unknown> : {};
}

export function codeModeToolName(item: ToolLike) {
  const input = inputOf(item);
  for (const value of [item.title, input.name, input.tool, input.toolName]) {
    if (typeof value !== "string") continue;
    const match = value.trim().match(TOOL);
    if (match) return match[1].toLowerCase();
  }
  return null;
}

export function codeModeLabel(item: ToolLike) {
  const name = codeModeToolName(item);
  if (!name) return null;
  const action = name.slice("codemode_".length);
  const input = inputOf(item);
  const detail = [input.query, input.path, input.executionId, input.code]
    .find((value): value is string => typeof value === "string" && Boolean(value.trim()));
  const clipped = detail?.trim().split(/\r?\n/, 1)[0]?.slice(0, 80);
  return clipped ? `Code Mode · ${action} · ${clipped}` : `Code Mode · ${action}`;
}

export function codeModeCalls(items: readonly TranscriptItem[], turnId?: string) {
  return items.filter((item): item is Extract<TranscriptItem, { kind: "tool" }> =>
    item.kind === "tool" && (!turnId || item.turnId === turnId) && Boolean(codeModeToolName(item)));
}

export function lastTurnId(session: { running: { turnId: string } | null; items: readonly { turnId: string }[] }) {
  if (session.running) return session.running.turnId;
  for (let i = session.items.length - 1; i >= 0; i -= 1) {
    if (session.items[i].turnId) return session.items[i].turnId;
  }
  return null;
}
