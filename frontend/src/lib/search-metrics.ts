import { scaledPx, subscribeZoom } from "./zoom";

export const SEARCH_METRICS_KEY = "ce-ade.search-metrics";

/** Compact search result rows are 22px tall. */
export const DEFAULT_SEARCH_ROW_HEIGHT = 22;
export const MIN_SEARCH_ROW_HEIGHT = 14;
export const MAX_SEARCH_ROW_HEIGHT = 40;

/** Gap between the icon, name, and path. Horizontal padding is 1.5 times this. */
export const DEFAULT_SEARCH_SPACING = 4;
export const MIN_SEARCH_SPACING = 0;
export const MAX_SEARCH_SPACING = 16;

/** Result and input text. */
export const DEFAULT_SEARCH_TEXT_SIZE = 12;
export const MIN_SEARCH_TEXT_SIZE = 8;
export const MAX_SEARCH_TEXT_SIZE = 18;

export type SearchMetrics = {
  rowHeight: number;
  spacing: number;
  textSize: number;
};

export const DEFAULT_SEARCH_METRICS: SearchMetrics = {
  rowHeight: DEFAULT_SEARCH_ROW_HEIGHT,
  spacing: DEFAULT_SEARCH_SPACING,
  textSize: DEFAULT_SEARCH_TEXT_SIZE,
};

/** Extra inset for a file nested under a project, before zoom. */
const SEARCH_INDENT = 10;

let applied: SearchMetrics = { ...DEFAULT_SEARCH_METRICS };

function paintSearchMetrics(metrics: SearchMetrics, zoom?: number) {
  const root = document.documentElement;
  root.style.setProperty("--search-row-height", scaledPx(metrics.rowHeight, zoom));
  root.style.setProperty("--search-spacing", scaledPx(metrics.spacing, zoom));
  root.style.setProperty("--search-text-size", scaledPx(metrics.textSize, zoom));
  root.style.setProperty("--search-icon-size", scaledPx(metrics.textSize + 2, zoom));
  root.style.setProperty("--search-indent", scaledPx(SEARCH_INDENT, zoom));
}

function clampMetric(value: unknown, min: number, max: number, fallback: number) {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.round(number)));
}

export function searchMetricsFrom(input: Partial<SearchMetrics> | null | undefined): SearchMetrics {
  return {
    rowHeight: clampMetric(input?.rowHeight, MIN_SEARCH_ROW_HEIGHT, MAX_SEARCH_ROW_HEIGHT, DEFAULT_SEARCH_ROW_HEIGHT),
    spacing: clampMetric(input?.spacing, MIN_SEARCH_SPACING, MAX_SEARCH_SPACING, DEFAULT_SEARCH_SPACING),
    textSize: clampMetric(input?.textSize, MIN_SEARCH_TEXT_SIZE, MAX_SEARCH_TEXT_SIZE, DEFAULT_SEARCH_TEXT_SIZE),
  };
}

export function readSearchMetrics(): SearchMetrics {
  try {
    const raw = localStorage.getItem(SEARCH_METRICS_KEY);
    if (!raw) {
      return { ...DEFAULT_SEARCH_METRICS };
    }
    return searchMetricsFrom(JSON.parse(raw) as Partial<SearchMetrics>);
  } catch {
    return { ...DEFAULT_SEARCH_METRICS };
  }
}

export function applySearchMetrics(metrics: Partial<SearchMetrics> | null | undefined) {
  const next = searchMetricsFrom(metrics);
  applied = next;
  paintSearchMetrics(next);
  return next;
}

applied = readSearchMetrics();
paintSearchMetrics(applied);
subscribeZoom((zoom) => paintSearchMetrics(applied, zoom));

export function publishSearchMetrics(metrics: Partial<SearchMetrics> | null | undefined) {
  const next = applySearchMetrics(metrics);
  try {
    localStorage.setItem(SEARCH_METRICS_KEY, JSON.stringify(next));
  } catch {
    // Ignore quota and private-mode failures; the size still applies for this session.
  }
  return next;
}

export function searchMetricsFromSettings(settings: {
  searchRowHeight?: number;
  searchSpacing?: number;
  searchTextSize?: number;
} | null | undefined): SearchMetrics {
  return searchMetricsFrom({
    rowHeight: settings?.searchRowHeight,
    spacing: settings?.searchSpacing,
    textSize: settings?.searchTextSize,
  });
}

export function sameSearchMetrics(left: SearchMetrics, right: SearchMetrics) {
  return left.rowHeight === right.rowHeight && left.spacing === right.spacing && left.textSize === right.textSize;
}
