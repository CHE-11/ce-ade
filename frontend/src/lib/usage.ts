import { invoke } from "@tauri-apps/api/core";
import { useEffect, useSyncExternalStore } from "react";
import { clearInteractionMetrics, interactionMetrics, type InteractionKind, type InteractionMetric } from "./interaction-metrics";

export type ProcessUsage = {
  pid: number;
  name: string;
  cpuPercent: number | null;
  residentBytes: number | null;
};

export type NativeUsage = {
  pid: number;
  debug: boolean;
  systemCpuPercent: number | null;
  systemMemoryUsed: number | null;
  systemMemoryTotal: number | null;
  appGpuPercent: number | null;
  systemGpuPercent: number | null;
  gpuNote: string;
  gpuDisabledByEnvironment: boolean;
  processes: ProcessUsage[];
  note: string;
};

export type UsageSample = {
  time: number;
  native: NativeUsage | null;
  nativeError: string | null;
  intervalMs: number;
  frameStalls: number;
  longestFrameMs: number;
  longTasks: number | null;
  heapBytes: number | null;
  roundTripMs: number;
  interactions: Partial<Record<InteractionKind, InteractionMetric>>;
  renderer: string;
};

type UsageState = {
  paused: boolean;
  collecting: boolean;
  samples: UsageSample[];
  errors: { time: number; message: string }[];
};

let state: UsageState = { paused: false, collecting: false, samples: [], errors: [] };
const listeners = new Set<() => void>();
let viewers = 0;
let stop: (() => void) | null = null;
let pending: Promise<NativeUsage> | null = null;

function publish(patch: Partial<UsageState>) {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const idleSubscribe = () => () => {};
const snapshot = () => state;
let renderer: string | null = null;

function graphicsRenderer() {
  if (renderer !== null) return renderer;
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("webgl");
  if (!context) return renderer = "WebGL unavailable; compositor status unknown";
  const debug = context.getExtension("WEBGL_debug_renderer_info");
  renderer = String(context.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? context.RENDERER));
  context.getExtension("WEBGL_lose_context")?.loseContext();
  return renderer;
}

function start() {
  let cancelled = false;
  let timer = 0;
  let frame = 0;
  let previousFrame = 0;
  let started = performance.now();
  let frameStalls = 0;
  let longestFrameMs = 0;
  let longTasks = 0;
  let observer: PerformanceObserver | null = null;
  try {
    if (typeof PerformanceObserver !== "undefined" && PerformanceObserver.supportedEntryTypes.includes("longtask")) {
      observer = new PerformanceObserver((list) => { longTasks += list.getEntries().length; });
      observer.observe({ entryTypes: ["longtask"] });
    }
  } catch { observer = null; }

  const tick = (now: number) => {
    if (previousFrame > 0) {
      const gap = now - previousFrame;
      longestFrameMs = Math.max(longestFrameMs, gap);
      if (gap > 50) frameStalls += 1;
    }
    previousFrame = now;
    frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);

  const recordError = (message: string) => {
    publish({ errors: [...state.errors.slice(-19), { time: Date.now(), message: message.slice(0, 400) }] });
  };
  const onError = (event: ErrorEvent) => recordError(event.message || "Unhandled window error");
  const onRejection = (event: PromiseRejectionEvent) => recordError(event.reason instanceof Error ? event.reason.message : "Unhandled promise rejection");
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);

  const poll = async () => {
    if (cancelled) return;
    if (pending) {
      timer = window.setTimeout(() => { void poll(); }, 250);
      return;
    }
    const sent = performance.now();
    let native: NativeUsage | null = null;
    let nativeError: string | null = null;
    try {
      pending = invoke<NativeUsage>("usage_snapshot");
      native = await pending;
    } catch (error) {
      nativeError = String(error).slice(0, 400);
    } finally {
      pending = null;
    }
    if (cancelled) return;
    const now = performance.now();
    const memory = (performance as Performance & { memory?: { usedJSHeapSize?: number } }).memory;
    const heap = memory?.usedJSHeapSize;
    const sample: UsageSample = {
      time: Date.now(), native, nativeError, intervalMs: now - started,
      frameStalls, longestFrameMs, longTasks: observer ? longTasks : null,
      heapBytes: typeof heap === "number" && Number.isFinite(heap) ? heap : null,
      roundTripMs: now - sent,
      interactions: interactionMetrics(),
      renderer: graphicsRenderer(),
    };
    publish({ samples: [...state.samples.slice(-119), sample] });
    started = now;
    frameStalls = 0;
    longestFrameMs = 0;
    longTasks = 0;
    timer = window.setTimeout(() => { void poll(); }, 2000);
  };
  void poll();
  return () => {
    cancelled = true;
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    observer?.disconnect();
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
  };
}

function reconcile() {
  const shouldCollect = viewers > 0 && !state.paused && document.visibilityState === "visible";
  if (shouldCollect && !stop) {
    stop = start();
    publish({ collecting: true });
  } else if (!shouldCollect && stop) {
    stop();
    stop = null;
    publish({ collecting: false });
  }
}

export function setUsagePaused(paused: boolean) {
  publish({ paused });
  reconcile();
}

export function clearUsageHistory() {
  clearInteractionMetrics();
  publish({ samples: [], errors: [] });
}

export function useUsage(visible: boolean) {
  const value = useSyncExternalStore(visible ? subscribe : idleSubscribe, snapshot);
  useEffect(() => {
    if (!visible) return;
    viewers += 1;
    if (viewers === 1) document.addEventListener("visibilitychange", reconcile);
    reconcile();
    return () => {
      viewers -= 1;
      if (viewers === 0) document.removeEventListener("visibilitychange", reconcile);
      reconcile();
    };
  }, [visible]);
  return value;
}

export function appCpu(sample: UsageSample) {
  const rows = sample.native?.processes;
  return rows?.some((row) => row.cpuPercent !== null)
    ? rows.reduce((total, row) => total + (row.cpuPercent ?? 0), 0)
    : null;
}
