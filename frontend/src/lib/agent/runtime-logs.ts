import type { AgentLog } from "../../../../types/agents";

/** Keep the transcript's turn grouping and reuse untouched turns across updates. */
export function filterRuntimeLogs(logs: Record<string, AgentLog[]>, runtime: AgentLog["runtime"], mode: "show" | "clear") {
  const keep = (line: AgentLog) => mode === "show" ? line.runtime === runtime : line.runtime !== runtime;
  const result: Record<string, AgentLog[]> = {};
  for (const [id, lines] of Object.entries(logs)) {
    const retained = lines.every(keep) ? lines : lines.filter(keep);
    if (retained.length) result[id] = retained;
  }
  return result;
}
