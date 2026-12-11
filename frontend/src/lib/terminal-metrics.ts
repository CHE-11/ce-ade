import { scaledPx, subscribeZoom } from "./zoom";

export const TERMINAL_METRICS_KEY = "ce-ade.terminal-metrics";
export const TERMINAL_METRICS_EVENT = "ce-ade-terminal-metrics";

export const DEFAULT_TERMINAL_FONT_SIZE = 13;
export const MIN_TERMINAL_FONT_SIZE = 8;
export const MAX_TERMINAL_FONT_SIZE = 24;

/** Line height as a percent of the font size. 100 is the terminal's normal spacing. */
export const DEFAULT_TERMINAL_LINE_HEIGHT = 100;
export const MIN_TERMINAL_LINE_HEIGHT = 100;
export const MAX_TERMINAL_LINE_HEIGHT = 200;
export const TERMINAL_LINE_HEIGHT_STEP = 10;

export type TerminalMetrics = {
  fontSize: number;
  lineHeight: number;
};

export const DEFAULT_TERMINAL_METRICS: TerminalMetrics = {
  fontSize: DEFAULT_TERMINAL_FONT_SIZE,
  lineHeight: DEFAULT_TERMINAL_LINE_HEIGHT,
};

let applied: TerminalMetrics = { ...DEFAULT_TERMINAL_METRICS };

function clampMetric(value: unknown, min: number, max: number, fallback: number, step = 1) {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) {
    return fallback;
  }
  const rounded = step > 1 ? Math.round(number / step) * step : Math.round(number);
  return Math.min(max, Math.max(min, rounded));
}

export function terminalMetricsFrom(input: Partial<TerminalMetrics> | null | undefined): TerminalMetrics {
  return {
    fontSize: clampMetric(input?.fontSize, MIN_TERMINAL_FONT_SIZE, MAX_TERMINAL_FONT_SIZE, DEFAULT_TERMINAL_FONT_SIZE),
    lineHeight: clampMetric(
      input?.lineHeight,
      MIN_TERMINAL_LINE_HEIGHT,
      MAX_TERMINAL_LINE_HEIGHT,
      DEFAULT_TERMINAL_LINE_HEIGHT,
      TERMINAL_LINE_HEIGHT_STEP,
    ),
  };
}

export function currentTerminalMetrics() {
  return applied;
}

export function readTerminalMetrics(): TerminalMetrics {
  try {
    const raw = localStorage.getItem(TERMINAL_METRICS_KEY);
    if (!raw) {
      return { ...DEFAULT_TERMINAL_METRICS };
    }
    return terminalMetricsFrom(JSON.parse(raw) as Partial<TerminalMetrics>);
  } catch {
    return { ...DEFAULT_TERMINAL_METRICS };
  }
}

function paintTerminalMetrics(metrics: TerminalMetrics, zoom?: number) {
  const root = document.documentElement;
  root.style.setProperty("--terminal-font-size", scaledPx(metrics.fontSize, zoom));
  // Line height is a ratio of the font size, so zooming the font scales the gap with it.
  root.style.setProperty("--terminal-line-height", String(metrics.lineHeight / 100));
}

export function applyTerminalMetrics(metrics: Partial<TerminalMetrics> | null | undefined) {
  const next = terminalMetricsFrom(metrics);
  applied = next;
  paintTerminalMetrics(next);
  window.dispatchEvent(new CustomEvent<TerminalMetrics>(TERMINAL_METRICS_EVENT, { detail: next }));
  return next;
}

function publishAppliedTerminalMetrics(zoom?: number) {
  paintTerminalMetrics(applied, zoom);
  window.dispatchEvent(new CustomEvent<TerminalMetrics>(TERMINAL_METRICS_EVENT, { detail: applied }));
}

applied = readTerminalMetrics();
publishAppliedTerminalMetrics();
subscribeZoom((zoom) => publishAppliedTerminalMetrics(zoom));

export function publishTerminalMetrics(metrics: Partial<TerminalMetrics> | null | undefined) {
  const next = applyTerminalMetrics(metrics);
  try {
    localStorage.setItem(TERMINAL_METRICS_KEY, JSON.stringify(next));
  } catch {
    // Ignore quota and private-mode failures; the size still applies for this session.
  }
  return next;
}

export function terminalMetricsFromSettings(settings: {
  terminalFontSize?: number;
  terminalLineHeight?: number;
} | null | undefined): TerminalMetrics {
  return terminalMetricsFrom({
    fontSize: settings?.terminalFontSize,
    lineHeight: settings?.terminalLineHeight,
  });
}

export function sameTerminalMetrics(left: TerminalMetrics, right: TerminalMetrics) {
  return left.fontSize === right.fontSize && left.lineHeight === right.lineHeight;
}
