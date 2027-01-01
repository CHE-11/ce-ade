import { profiling, sample } from "../performance/profiler";
import { runWhenIdle } from "../input-gate";

type Refresh = "visible" | "focus";
type Job = { due: number; delay: number; work: () => unknown; refresh?: Refresh };
const jobs = new Set<Job>();
let timer = 0;
let cancelIdle: (() => void) | undefined;

// Reserve one idle turn at a time, even when every deadline expired while
// hidden. Other checks can start while a slow native request is in flight.
function arm() {
  window.clearTimeout(timer);
  if (document.hidden || !jobs.size) {
    cancelIdle?.();
    cancelIdle = undefined;
    return;
  }
  if (cancelIdle) return;
  let due = Infinity;
  for (const job of jobs) due = Math.min(due, job.due);
  if (Number.isFinite(due)) timer = window.setTimeout(wake, Math.max(0, due - performance.now()));
}

function wake() {
  window.clearTimeout(timer);
  if (!document.hidden) cancelIdle = runWhenIdle(dispatch);
}

function dispatch() {
  cancelIdle = undefined;
  if (document.hidden) return;
  const now = performance.now();
  let next: Job | undefined;
  for (const job of jobs) {
    if (job.due <= now && (!next || job.due < next.due)) next = job;
  }
  if (next) {
    next.due = Infinity;
    void execute(next);
  }
  arm();
}

async function execute(job: Job) {
  const started = profiling ? performance.now() : 0;
  try {
    await job.work();
  } catch (error) {
    console.error(error);
  } finally {
    if (profiling) sample("reconcile." + (job.work.name || job.delay), started);
    if (jobs.has(job)) {
      job.due = performance.now() + job.delay;
      arm();
    }
  }
}

function resume(event: Event) {
  if (!document.hidden) {
    const now = performance.now();
    for (const job of jobs) {
      if (!job.refresh || job.due === Infinity) continue;
      if (event.type === "visibilitychange" || job.refresh === "focus") {
        job.due = Math.min(job.due, now);
      }
    }
  }
  arm();
}

export function reconcile(work: Job["work"], delay: number, refresh?: Refresh) {
  const job: Job = { work, delay, refresh, due: performance.now() + delay };
  if (!jobs.size) {
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("focus", resume);
  }
  jobs.add(job);
  arm();
  return () => {
    jobs.delete(job);
    if (!jobs.size) {
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("focus", resume);
    }
    arm();
  };
}
