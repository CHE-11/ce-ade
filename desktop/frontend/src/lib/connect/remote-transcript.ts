import type { History, Live } from "../../../../../companion/src/lib/daemon";
import type { TranscriptItem } from "../stores/agents";

const toolTitles = new Map([
  ["read", "Read"], ["edit", "Edit"], ["delete", "Delete"], ["move", "Move"],
  ["search", "Search"], ["execute", "Run command"], ["fetch", "Fetch"],
]);

function userItem(id: string, turnId: string, text: string, meta: Pick<Live, "ruleCount" | "skillCount">): TranscriptItem {
  return { kind: "user", id, turnId, text, context: [], media: [], at: 0, ruleCount: meta.ruleCount, skillCount: meta.skillCount ?? undefined };
}

export function remoteTranscript(history: History | undefined, live: Live | undefined): TranscriptItem[] {
  const items: TranscriptItem[] = [];
  history?.history.forEach((row, offset) => {
    const id = `history-${row.index ?? history.before + offset}`;
    // Older Agents cannot tell which part of a flattened reply was the summary.
    const turnId = row.index === undefined ? id : "history";
    if (row.user) items.push(userItem(id, turnId, row.text, row));
    else if (!row.parts) items.push({ kind: "message", id, turnId, text: row.text });
    else row.parts.forEach((part, i) => {
      const base = { id: `${id}-${i}`, turnId };
      switch (part.kind) {
        case "message": items.push({ ...base, kind: "message", text: part.text }); break;
        case "thought": items.push({ ...base, kind: "thought", text: "Thinking details stay on the Agent." }); break;
        case "tool": items.push({ ...base, kind: "tool", toolKind: part.toolKind, status: part.status,
          title: toolTitles.get(part.toolKind) ?? "Tool call", locations: [], content: [], rawInput: undefined, rawOutput: undefined }); break;
      }
    });
  });
  if (live && live.turn === history?.turn) {
    items.push(userItem(`${live.turn}-prompt`, live.turn, live.prompt, live));
    if (live.text) items.push({ kind: "message", id: live.turn, turnId: live.turn, text: live.text });
  }
  return items;
}
