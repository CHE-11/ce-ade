import { profiling, sample } from "./profiler";

// Keys are private to the correlation map. Snapshots expose only numeric data.
type Trace = { serial: number; at: number; marks: Record<string, number> };
const traces = new Map<string, Trace>();
let serial = 0;

export function beginTurnTrace(id: string) {
  if (!profiling || traces.has(id)) return;
  if (traces.size >= 256) traces.delete(traces.keys().next().value!);
  traces.set(id, { serial: ++serial, at: performance.now(), marks: {} });
}

export function markTurn(id: string, stage: string, value?: number) {
  const trace = traces.get(id);
  if (!trace || stage in trace.marks) return;
  const elapsed = value ?? performance.now() - trace.at;
  trace.marks[stage] = elapsed;
  if (value === undefined) sample("agent." + stage, trace.at, elapsed);
}

export function timedAgentRead<T>(kind: "list" | "history", read: () => Promise<T>) {
  if (!profiling) return read();
  const at = performance.now();
  return read().finally(() => sample("agent." + kind, at));
}

if (profiling) Object.assign(window, {
  ceAdeTurns: () => Array.from(traces.values(), t => ({ serial: t.serial, ...t.marks })),
});
