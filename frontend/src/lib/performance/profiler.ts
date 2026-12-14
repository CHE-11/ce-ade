import { stallReport, summarize } from "./benchmarks";
// Opt in with localStorage.setItem("ce-ade.profile", "1") and reload.
// Keep timing data only. No file paths, typed text or session contents.
type Sample = { kind: string; at: number; ms: number };
const samples: Sample[] = [];
let cursor = 0;
export const profiling = typeof window !== "undefined" && (() => {
  try { return localStorage.getItem("ce-ade.profile") === "1"; } catch { return false; }
})();

export function sample(kind: string, at: number, ms = performance.now() - at) {
  if (!profiling) return;
  samples[cursor] = { kind, at, ms };
  cursor = (cursor + 1) % 16384;
}

export function profileSnapshot() {
  return [...samples.slice(cursor), ...samples.slice(0, cursor)];
}

export function installProfiler(resources: () => Record<string, number>) {
  if (!profiling) return;
  Object.assign(window, {
    ceAdeProfile: profileSnapshot,
    ceAdeStalls: (threshold?: number, period?: number, tolerance?: number) =>
      stallReport(profileSnapshot(), threshold, period, tolerance),
    ceAdeSummary: (hz: number) => ({ ...summarize(profileSnapshot(), hz), resources: resources() }),
  });
  let last = 0;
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
