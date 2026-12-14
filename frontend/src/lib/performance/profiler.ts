import { stallReport, summarize } from "./benchmarks";
// Opt in with localStorage.setItem("ce-ade.profile", "1") and reload.
// Keep timing data only. No file paths, typed text or session contents.
type Sample = { kind: string; at: number; ms: number };
const samples: Sample[] = [];
let cursor = 0;
let overwritten = 0;
let capacity = 16384;
let startedAt = 0;
export const profiling = typeof window !== "undefined" && (() => {
  try { return localStorage.getItem("ce-ade.profile") === "1"; } catch { return false; }
})();

export function sample(kind: string, at: number, ms = performance.now() - at) {
  if (!profiling || at < startedAt) return;
  if (samples.length === capacity) overwritten++;
  samples[cursor] = { kind, at, ms };
  cursor = (cursor + 1) % capacity;
}

export function profileSnapshot() {
  return [...samples.slice(cursor), ...samples.slice(0, cursor)];
}

export function installProfiler(resources: () => Record<string, number>) {
  if (!profiling) return;
  let last = 0;
  Object.assign(window, {
    ceAdeProfile: profileSnapshot,
    ceAdeStalls: (threshold?: number, period?: number, tolerance?: number) =>
      stallReport(profileSnapshot(), threshold, period, tolerance),
    ceAdeReset: (limit = 16384) => {
      if (!Number.isInteger(limit) || limit < 1 || limit > 262144) throw new RangeError("Expected 1 to 262144 samples");
      startedAt = performance.now();
      capacity = limit;
      samples.length = cursor = overwritten = 0;
      last = 0;
    },
    ceAdeSummary: (hz: number) => ({ ...summarize(profileSnapshot(), hz), capacity, overwritten, resources: resources() }),
  });
  const frame = (now: number) => {
    if (last && !document.hidden) sample("frame", last, now - last);
    last = now;
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  document.addEventListener("visibilitychange", () => { last = 0; });
  for (const type of ["keydown", "input", "pointerdown"]) {
    window.addEventListener(type, event => {
      const at = event.timeStamp;
      sample(type + ".queue", at);
      requestAnimationFrame(() => setTimeout(() => sample(type + ".afterFrame", at), 0));
    }, true);
  }
  for (const type of ["longtask", "long-animation-frame", "event"]) {
    if (!PerformanceObserver.supportedEntryTypes.includes(type)) continue;
    new PerformanceObserver(list => {
      for (const entry of list.getEntries()) sample(type + "." + entry.name, entry.startTime, entry.duration);
    }).observe({ type, durationThreshold: 16 } as PerformanceObserverInit);
  }
}
