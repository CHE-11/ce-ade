import { scaledPx, subscribeZoom } from "./zoom";

export const PROJECTS_METRICS_KEY = "ce-ade.projects-metrics";

export const DEFAULT_PROJECTS_ROW_HEIGHT = 22;
export const MIN_PROJECTS_ROW_HEIGHT = 16;
export const MAX_PROJECTS_ROW_HEIGHT = 40;

export const DEFAULT_PROJECTS_PADDING = 8;
export const MIN_PROJECTS_PADDING = 0;
export const MAX_PROJECTS_PADDING = 24;
export const MAX_PROJECT_BOTTOM_PADDING = 20;

/** Matches the file explorer so both trees share one default. */
export const DEFAULT_PROJECTS_TEXT_SIZE = 13;
export const MIN_PROJECTS_TEXT_SIZE = 8;
export const MAX_PROJECTS_TEXT_SIZE = 18;

export type ProjectsMetrics = {
  rowHeight: number;
  padding: number;
  bottomPadding: number;
  textSize: number;
};

export const DEFAULT_PROJECTS_METRICS: ProjectsMetrics = {
  rowHeight: DEFAULT_PROJECTS_ROW_HEIGHT,
  padding: DEFAULT_PROJECTS_PADDING,
  bottomPadding: 0,
  textSize: DEFAULT_PROJECTS_TEXT_SIZE,
};

/** Nested rows step in by the chevron and the gap before it, before zoom. */
const PROJECTS_INDENT = 20;
/** Chevron, gap, icon, and gap, so a note starts where that row's label starts. */
const PROJECTS_LABEL_OFFSET = 38;

let applied: ProjectsMetrics = { ...DEFAULT_PROJECTS_METRICS };

function paintProjectsMetrics(metrics: ProjectsMetrics, zoom?: number) {
  const root = document.documentElement;
  root.style.setProperty("--projects-row-height", scaledPx(metrics.rowHeight, zoom));
  root.style.setProperty("--projects-bottom-padding", scaledPx(metrics.bottomPadding, zoom));
  root.style.setProperty("--projects-padding", scaledPx(metrics.padding, zoom));
  root.style.setProperty("--projects-text-size", scaledPx(metrics.textSize, zoom));
  root.style.setProperty("--projects-indent", scaledPx(PROJECTS_INDENT, zoom));
  root.style.setProperty("--projects-label-offset", scaledPx(PROJECTS_LABEL_OFFSET, zoom));
}

function clampMetric(value: unknown, min: number, max: number, fallback: number) {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.round(number)));
}

export function projectsMetricsFrom(input: Partial<ProjectsMetrics> | null | undefined): ProjectsMetrics {
  return {
    rowHeight: clampMetric(input?.rowHeight, MIN_PROJECTS_ROW_HEIGHT, MAX_PROJECTS_ROW_HEIGHT, DEFAULT_PROJECTS_ROW_HEIGHT),
    bottomPadding: clampMetric(input?.bottomPadding, 0, MAX_PROJECT_BOTTOM_PADDING, 0),
    padding: clampMetric(input?.padding, MIN_PROJECTS_PADDING, MAX_PROJECTS_PADDING, DEFAULT_PROJECTS_PADDING),
    textSize: clampMetric(input?.textSize, MIN_PROJECTS_TEXT_SIZE, MAX_PROJECTS_TEXT_SIZE, DEFAULT_PROJECTS_TEXT_SIZE),
  };
}

export function readProjectsMetrics(): ProjectsMetrics {
  try {
    const raw = localStorage.getItem(PROJECTS_METRICS_KEY);
    if (!raw) {
      return { ...DEFAULT_PROJECTS_METRICS };
    }
    return projectsMetricsFrom(JSON.parse(raw) as Partial<ProjectsMetrics>);
  } catch {
    return { ...DEFAULT_PROJECTS_METRICS };
  }
}

export function applyProjectsMetrics(metrics: Partial<ProjectsMetrics> | null | undefined) {
  const next = projectsMetricsFrom(metrics);
  applied = next;
  paintProjectsMetrics(next);
  return next;
}

applied = readProjectsMetrics();
paintProjectsMetrics(applied);
subscribeZoom((zoom) => paintProjectsMetrics(applied, zoom));

export function publishProjectsMetrics(metrics: Partial<ProjectsMetrics> | null | undefined) {
  const next = applyProjectsMetrics(metrics);
  try {
    localStorage.setItem(PROJECTS_METRICS_KEY, JSON.stringify(next));
  } catch {
    // Ignore quota and private-mode failures; the size still applies for this session.
  }
  return next;
}

export function projectsMetricsFromSettings(settings: {
  projectsRowHeight?: number;
  projectsPadding?: number;
  projectsBottomPadding?: number;
  projectsTextSize?: number;
} | null | undefined): ProjectsMetrics {
  return projectsMetricsFrom({
    rowHeight: settings?.projectsRowHeight,
    padding: settings?.projectsPadding,
    bottomPadding: settings?.projectsBottomPadding,
    textSize: settings?.projectsTextSize,
  });
}

export function sameProjectsMetrics(left: ProjectsMetrics, right: ProjectsMetrics) {
  return left.rowHeight === right.rowHeight && left.padding === right.padding && left.bottomPadding === right.bottomPadding && left.textSize === right.textSize;
}
