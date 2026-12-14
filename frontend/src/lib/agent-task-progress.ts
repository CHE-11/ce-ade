import type { TaskProgress } from "../../../types/workbench";

const states = new Set(["starting", "running", "ready", "completed", "failed", "cancelled", "unknown", "stopped", "partial", "restarting", "stopping", "idle"]);

export function taskProgressFrom(value: unknown, depth = 0): TaskProgress | null {
  if (depth > 5 || value == null) return null;
  if (typeof value === "string") {
    try { return taskProgressFrom(JSON.parse(value), depth + 1); } catch { return null; }
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      const task = taskProgressFrom(entry, depth + 1);
      if (task) return task;
    }
    return null;
  }
  if (typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (typeof record.name === "string" && typeof record.state === "string" && states.has(record.state)
    && (typeof record.runId === "number" || record.runId === null)) {
    return {
      name: record.name,
      state: record.state as TaskProgress["state"],
      runId: record.runId,
      exitCode: typeof record.exitCode === "number" ? record.exitCode : null,
      error: typeof record.error === "string" ? record.error : null,
      log: Array.isArray(record.log) ? record.log.filter((line): line is string => typeof line === "string") : [],
    };
  }
  for (const key of ["structuredContent", "content", "text", "result"]) {
    const task = taskProgressFrom(record[key], depth + 1);
    if (task) return task;
  }
  return null;
}
