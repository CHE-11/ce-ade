import { scaledPx, subscribeZoom } from "./zoom";

export const STATUS_BAR_METRICS_KEY = "ce-ade.status-bar-metrics";

export const DEFAULT_STATUS_BAR_TEXT_SIZE = 11;
export const MIN_STATUS_BAR_TEXT_SIZE = 8;
export const MAX_STATUS_BAR_TEXT_SIZE = 18;

export const DEFAULT_STATUS_BAR_GAP = 0;
export const MIN_STATUS_BAR_GAP = 0;
export const MAX_STATUS_BAR_GAP = 24;

export type StatusBarMetrics = {
  textSize: number;
  groupGap: number;
  taskGap: number;
};

export const DEFAULT_STATUS_BAR_METRICS: StatusBarMetrics = {
  textSize: DEFAULT_STATUS_BAR_TEXT_SIZE,
  groupGap: DEFAULT_STATUS_BAR_GAP,
  taskGap: DEFAULT_STATUS_BAR_GAP,
};

let applied: StatusBarMetrics = { ...DEFAULT_STATUS_BAR_METRICS };

function paintStatusBarMetrics(metrics: StatusBarMetrics, zoom?: number) {
  const root = document.documentElement;
  root.style.setProperty("--status-bar-text-size", scaledPx(metrics.textSize, zoom));
  root.style.setProperty("--status-bar-group-gap", scaledPx(metrics.groupGap, zoom));
  root.style.setProperty("--status-bar-task-gap", scaledPx(metrics.taskGap, zoom));
}

function clampMetric(value: unknown, min: number, max: number, fallback: number) {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.round(number)));
}

export function statusBarMetricsFrom(input: Partial<StatusBarMetrics> | null | undefined): StatusBarMetrics {
  return {
    textSize: clampMetric(input?.textSize, MIN_STATUS_BAR_TEXT_SIZE, MAX_STATUS_BAR_TEXT_SIZE, DEFAULT_STATUS_BAR_TEXT_SIZE),
    groupGap: clampMetric(input?.groupGap, MIN_STATUS_BAR_GAP, MAX_STATUS_BAR_GAP, DEFAULT_STATUS_BAR_GAP),
    taskGap: clampMetric(input?.taskGap, MIN_STATUS_BAR_GAP, MAX_STATUS_BAR_GAP, DEFAULT_STATUS_BAR_GAP),
  };
}

export function readStatusBarMetrics(): StatusBarMetrics {
  try {
    const raw = localStorage.getItem(STATUS_BAR_METRICS_KEY);
    if (!raw) {
      return { ...DEFAULT_STATUS_BAR_METRICS };
    }
    return statusBarMetricsFrom(JSON.parse(raw) as Partial<StatusBarMetrics>);
  } catch {
    return { ...DEFAULT_STATUS_BAR_METRICS };
  }
}

export function applyStatusBarMetrics(metrics: Partial<StatusBarMetrics> | null | undefined) {
  const next = statusBarMetricsFrom(metrics);
  applied = next;
  paintStatusBarMetrics(next);
  return next;
}

applied = readStatusBarMetrics();
paintStatusBarMetrics(applied);
subscribeZoom((zoom) => paintStatusBarMetrics(applied, zoom));

export function publishStatusBarMetrics(metrics: Partial<StatusBarMetrics> | null | undefined) {
  const next = applyStatusBarMetrics(metrics);
  try {
    localStorage.setItem(STATUS_BAR_METRICS_KEY, JSON.stringify(next));
  } catch {
    // Ignore quota and private-mode failures; the size still applies for this session.
  }
  return next;
}

export function statusBarMetricsFromSettings(settings: {
  statusBarTextSize?: number;
  statusBarGroupGap?: number;
  statusBarTaskGap?: number;
} | null | undefined): StatusBarMetrics {
  return statusBarMetricsFrom({
    textSize: settings?.statusBarTextSize,
    groupGap: settings?.statusBarGroupGap,
    taskGap: settings?.statusBarTaskGap,
  });
}

export function sameStatusBarMetrics(left: StatusBarMetrics, right: StatusBarMetrics) {
  return left.textSize === right.textSize && left.groupGap === right.groupGap && left.taskGap === right.taskGap;
}
