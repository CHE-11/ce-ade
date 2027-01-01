import DiffWorker from "../workers/diff.worker?worker";
import type { fileChangeView, Mark } from "./diff-kernel";
import type { DiffRow } from "./line-diff";
import { profiling, sample } from "./performance/profiler";

export type DiffResults = { review: DiffRow[]; stats: { additions:number; deletions:number }; gutter: Mark[]; card: ReturnType<typeof fileChangeView>; stash: DiffRow[] };
export type DiffRequest = { kind: keyof DiffResults; left: string; right: string };

type Job = { request: DiffRequest; accept: (value: unknown) => void; fail: () => void };
type Slot = { worker: Worker; job?: Job; timer?: number };
const slots = new Set<Slot>();
const waiting = new Set<Job>();

function release(slot: Slot) {
  window.clearTimeout(slot.timer);
  slot.worker.onmessage = slot.worker.onerror = slot.worker.onmessageerror = null;
  slot.worker.terminate();
  slot.job = undefined;
  slots.delete(slot);
}

function pump() {
  while (waiting.size) {
    let slot = Array.from(slots).find(item => !item.job);
    if (!slot && slots.size >= 2) return;
    const job = waiting.values().next().value!;
    waiting.delete(job);
    try {
      if (!slot) {
        slot = { worker: new DiffWorker() };
        slots.add(slot);
      }
      start(slot, job);
    } catch (error) {
      if (slot) release(slot);
      console.error(error);
      job.fail();
    }
  }
}

function start(slot: Slot, job: Job) {
  window.clearTimeout(slot.timer);
  slot.job = job;
  const at = profiling ? performance.now() : 0;
  const worker = slot.worker;
  worker.onmessage = event => {
    if (slot.job !== job) return;
    window.clearTimeout(slot.timer);
    if (profiling) sample("diff." + job.request.kind, at);
    worker.onmessage = worker.onerror = worker.onmessageerror = null;
    slot.job = undefined;
    slot.timer = window.setTimeout(() => release(slot), 30000);
    try { job.accept(event.data); } finally { pump(); }
  };
  worker.onerror = worker.onmessageerror = () => {
    if (slot.job !== job) return;
    release(slot);
    try { job.fail(); } finally { pump(); }
  };
  if (job.request.kind === "review" || job.request.kind === "stats") {
    slot.timer = window.setTimeout(() => {
      if (slot.job !== job) return;
      release(slot);
      try { job.fail(); } finally { pump(); }
    }, 8000);
  }
  worker.postMessage(job.request);
}

// Each worker owns one comparison. Termination interrupts even a synchronous
// diff, without waiting for the obsolete computation to process a message.
export function requestDiff<K extends keyof DiffResults>(
  kind: K, left: string, right: string, accept: (result: DiffResults[K]) => void, fail: () => void,
) {
  const job: Job = { request: { kind, left, right }, accept: value => accept(value as DiffResults[K]), fail };
  if (kind === "review") {
    const background = [...waiting].filter(item => item.request.kind === "stats");
    for (const item of background) waiting.delete(item);
    waiting.add(job);
    for (const item of background) waiting.add(item);
  } else waiting.add(job);
  pump();
  return () => {
    if (waiting.delete(job)) return;
    for (const slot of slots) {
      if (slot.job !== job) continue;
      release(slot);
      pump();
      break;
    }
  };
}
