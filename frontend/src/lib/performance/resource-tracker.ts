import { useEffect } from "react";
import { profiling } from "./profiler";

const counts = new Map<string, number>();
export function resourceSnapshot() { return Object.fromEntries(counts); }

export function acquire(key: string) {
  counts.set(key, (counts.get(key) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (counts.get(key) ?? 1) - 1;
    if (left) counts.set(key, left);
    else counts.delete(key);
  };
}

export function useViewMetrics(kind: "agent" | "browser" | "terminal" | "code", visible: boolean) {
  useEffect(() => profiling ? acquire(kind + ".mounted") : undefined, [kind]);
  useEffect(() => profiling && visible ? acquire(kind + ".visible") : undefined, [kind, visible]);
}
