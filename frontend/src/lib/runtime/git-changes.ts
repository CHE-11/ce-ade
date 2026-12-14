import { runWhenIdle } from "../input-gate";

// The native watcher already batches writes. Start promptly after a quiet
// period, but keep the old scan budget during sustained filesystem activity.
export function gitChanges(check: () => Promise<"retry" | undefined>) {
  let timer: number | undefined;
  let cancel: (() => void) | undefined;
  let nextStart = 0;
  let generation = 0;
  let running = false;
  let pending = false;

  function schedule() {
    pending = true;
    if (running || timer !== undefined || cancel) return;
    timer = window.setTimeout(() => {
      timer = undefined;
      cancel = runWhenIdle(run);
    }, Math.max(100, nextStart - performance.now()));
  }

  async function run() {
    cancel = undefined;
    running = true;
    pending = false;
    const started = generation;
    nextStart = performance.now() + 1200;
    try {
      if (await check() === "retry" && started === generation) pending = true;
    } finally {
      running = false;
      if (pending) schedule();
    }
  }

  function reset() {
    generation++;
    pending = false;
    nextStart = 0;
    window.clearTimeout(timer);
    timer = undefined;
    cancel?.();
    cancel = undefined;
  }

  return { schedule, reset };
}
