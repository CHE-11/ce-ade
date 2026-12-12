import {
  DEFAULT_EXPLORER_METRICS,
  explorerMetricsFrom,
  type ExplorerMetrics,
} from "./explorer-metrics";
import {
  DEFAULT_PROJECTS_METRICS,
  projectsMetricsFrom,
  type ProjectsMetrics,
} from "./projects-metrics";

export type TreeMetrics = {
  rowHeight: number;
  padding: number;
  textSize: number;
};

/** Shared look for the projects tree and the file explorer. */
export const DEFAULT_TREE_METRICS: TreeMetrics = {
  rowHeight: DEFAULT_EXPLORER_METRICS.rowHeight,
  padding: DEFAULT_EXPLORER_METRICS.padding,
  textSize: DEFAULT_EXPLORER_METRICS.textSize,
};

const LEGACY_PROJECTS_TEXT_SIZE = 12;

function pickSharedMetric(
  projects: number,
  explorer: number,
  projectsDefault: number,
  explorerDefault: number,
  sharedDefault: number,
) {
  if (projects === explorer) {
    return projects;
  }
  const projectsCustom = projects !== projectsDefault;
  const explorerCustom = explorer !== explorerDefault;
  if (projectsCustom && !explorerCustom) {
    return projects;
  }
  if (explorerCustom && !projectsCustom) {
    return explorer;
  }
  if (projectsCustom && explorerCustom) {
    return explorer;
  }
  return sharedDefault;
}

/** One style for both trees. Matching values stay. A customized side wins over a default side. */
export function unifyTreeMetrics(projects: TreeMetrics, explorer: TreeMetrics): TreeMetrics {
  return {
    rowHeight: pickSharedMetric(
      projects.rowHeight,
      explorer.rowHeight,
      DEFAULT_PROJECTS_METRICS.rowHeight,
      DEFAULT_EXPLORER_METRICS.rowHeight,
      DEFAULT_TREE_METRICS.rowHeight,
    ),
    padding: pickSharedMetric(
      projects.padding,
      explorer.padding,
      DEFAULT_PROJECTS_METRICS.padding,
      DEFAULT_EXPLORER_METRICS.padding,
      DEFAULT_TREE_METRICS.padding,
    ),
    textSize: pickSharedMetric(
      projects.textSize,
      explorer.textSize,
      LEGACY_PROJECTS_TEXT_SIZE,
      DEFAULT_EXPLORER_METRICS.textSize,
      DEFAULT_TREE_METRICS.textSize,
    ),
  };
}

export function sharedTreeMetrics(metrics: Partial<TreeMetrics> | null | undefined): TreeMetrics {
  return explorerMetricsFrom(projectsMetricsFrom(metrics));
}

export function sharedTreeMetricsFromSettings(settings: {
  projectsRowHeight?: number;
  projectsPadding?: number;
  projectsTextSize?: number;
  explorerRowHeight?: number;
  explorerPadding?: number;
  explorerTextSize?: number;
} | null | undefined): TreeMetrics {
  const projects = projectsMetricsFrom({
    rowHeight: settings?.projectsRowHeight,
    padding: settings?.projectsPadding,
    textSize: settings?.projectsTextSize,
  });
  const explorer = explorerMetricsFrom({
    rowHeight: settings?.explorerRowHeight,
    padding: settings?.explorerPadding,
    textSize: settings?.explorerTextSize,
  });
  return sharedTreeMetrics(unifyTreeMetrics(projects, explorer));
}

export function asProjectsMetrics(metrics: TreeMetrics): ProjectsMetrics {
  return projectsMetricsFrom(metrics);
}

export function asExplorerMetrics(metrics: TreeMetrics): ExplorerMetrics {
  return explorerMetricsFrom(metrics);
}
