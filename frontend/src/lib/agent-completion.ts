import type { TranscriptItem } from "./stores/agents";

export function completionNote(items: readonly TranscriptItem[], resultIndex: number): string | null {
  const ending = items[resultIndex];
  if (ending?.kind !== "result") return null;
  if (ending.result.status !== "done" && ending.result.status !== "cancelled") return null;
  if (ending.result.status === "cancelled") return "This turn was cancelled. Some work may be incomplete.";
  let lastActivity: TranscriptItem | undefined;
  let failedTool = false;
  for (let index = resultIndex - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item.turnId !== ending.turnId) continue;
    if (item.kind === "user" || item.kind === "result") break;
    if (item.kind === "message" && !item.text.trim()) continue;
    lastActivity ??= item;
    if (item.kind === "tool" && item.status === "failed") failedTool = true;
  }
  if (lastActivity?.kind === "message") return null;
  return failedTool
    ? "This turn ended without a final summary. One or more tools reported a failure; review their results above before continuing."
    : "This turn ended without a final summary. Review the tool results above for completed work and check outcomes.";
}
