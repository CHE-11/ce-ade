import { scaledPx, subscribeZoom } from "./zoom";

export const EXPLORER_METRICS_KEY = "ce-ade.explorer-metrics";

export const DEFAULT_EXPLORER_ROW_HEIGHT = 22;
export const MIN_EXPLORER_ROW_HEIGHT = 16;
export const MAX_EXPLORER_ROW_HEIGHT = 40;

export const DEFAULT_EXPLORER_PADDING = 8;
export const MIN_EXPLORER_PADDING = 0;
export const MAX_EXPLORER_PADDING = 24;

export const DEFAULT_EXPLORER_TEXT_SIZE = 13;
export const MIN_EXPLORER_TEXT_SIZE = 8;
export const MAX_EXPLORER_TEXT_SIZE = 18;

export type ExplorerMetrics = {
  rowHeight: number;
  padding: number;
  textSize: number;
};

export const DEFAULT_EXPLORER_METRICS: ExplorerMetrics = {
  rowHeight: DEFAULT_EXPLORER_ROW_HEIGHT,
  padding: DEFAULT_EXPLORER_PADDING,
  textSize: DEFAULT_EXPLORER_TEXT_SIZE,
};

/** Nested rows step in by this many pixels before zoom. */
const EXPLORER_INDENT = 12;

let applied: ExplorerMetrics = { ...DEFAULT_EXPLORER_METRICS };

function paintExplorerMetrics(metrics: ExplorerMetrics, zoom?: number) {
  const root = document.documentElement;
  root.style.setProperty("--explorer-row-height", scaledPx(metrics.rowHeight, zoom));
  root.style.setProperty("--explorer-padding", scaledPx(metrics.padding, zoom));
  root.style.setProperty("--explorer-text-size", scaledPx(metrics.textSize, zoom));
  root.style.setProperty("--explorer-indent", scaledPx(EXPLORER_INDENT, zoom));
}

function clampMetric(value: unknown, min: number, max: number, fallback: number) {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.round(number)));
}

export function explorerMetricsFrom(input: Partial<ExplorerMetrics> | null | undefined): ExplorerMetrics {
  return {
    rowHeight: clampMetric(input?.rowHeight, MIN_EXPLORER_ROW_HEIGHT, MAX_EXPLORER_ROW_HEIGHT, DEFAULT_EXPLORER_ROW_HEIGHT),
    padding: clampMetric(input?.padding, MIN_EXPLORER_PADDING, MAX_EXPLORER_PADDING, DEFAULT_EXPLORER_PADDING),
    textSize: clampMetric(input?.textSize, MIN_EXPLORER_TEXT_SIZE, MAX_EXPLORER_TEXT_SIZE, DEFAULT_EXPLORER_TEXT_SIZE),
  };
}

export function readExplorerMetrics(): ExplorerMetrics {
  try {
    const raw = localStorage.getItem(EXPLORER_METRICS_KEY);
    if (!raw) {
      return { ...DEFAULT_EXPLORER_METRICS };
    }
    return explorerMetricsFrom(JSON.parse(raw) as Partial<ExplorerMetrics>);
  } catch {
    return { ...DEFAULT_EXPLORER_METRICS };
  }
}

export function applyExplorerMetrics(metrics: Partial<ExplorerMetrics> | null | undefined) {
  const next = explorerMetricsFrom(metrics);
  applied = next;
  paintExplorerMetrics(next);
  return next;
}

applied = readExplorerMetrics();
paintExplorerMetrics(applied);
subscribeZoom((zoom) => paintExplorerMetrics(applied, zoom));

export function publishExplorerMetrics(metrics: Partial<ExplorerMetrics> | null | undefined) {
  const next = applyExplorerMetrics(metrics);
  try {
    localStorage.setItem(EXPLORER_METRICS_KEY, JSON.stringify(next));
  } catch {
    // Ignore quota and private-mode failures; the size still applies for this session.
  }
  return next;
}

export function explorerMetricsFromSettings(settings: {
  explorerRowHeight?: number;
  explorerPadding?: number;
  explorerTextSize?: number;
} | null | undefined): ExplorerMetrics {
  return explorerMetricsFrom({
    rowHeight: settings?.explorerRowHeight,
    padding: settings?.explorerPadding,
    textSize: settings?.explorerTextSize,
  });
}

export function sameExplorerMetrics(left: ExplorerMetrics, right: ExplorerMetrics) {
  return left.rowHeight === right.rowHeight && left.padding === right.padding && left.textSize === right.textSize;
}
