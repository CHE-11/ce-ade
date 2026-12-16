import type { AppSettings } from "../../../types/git";
import { scaledPx, subscribeZoom } from "./zoom";

export type SkillsMetrics = {
  rowHeight: number;
  headerSize: number;
  descriptionSize: number;
};

export const DEFAULT_SKILLS_METRICS: SkillsMetrics = { rowHeight: 44, headerSize: 13, descriptionSize: 11 };
export const SKILLS_ROW_RANGE = { min: 24, max: 80 };
export const SKILLS_FONT_RANGE = { min: 8, max: 24 };

function metric(value: number | undefined, { min, max }: typeof SKILLS_ROW_RANGE, fallback: number) {
  if (!value || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

export function skillsMetricsFrom(input: Partial<SkillsMetrics>): SkillsMetrics {
  return {
    rowHeight: metric(input.rowHeight, SKILLS_ROW_RANGE, DEFAULT_SKILLS_METRICS.rowHeight),
    headerSize: metric(input.headerSize, SKILLS_FONT_RANGE, DEFAULT_SKILLS_METRICS.headerSize),
    descriptionSize: metric(input.descriptionSize, SKILLS_FONT_RANGE, DEFAULT_SKILLS_METRICS.descriptionSize),
  };
}

export function skillsMetricsFromSettings(settings: AppSettings) {
  return skillsMetricsFrom({
    rowHeight: settings.skillsRowHeight,
    headerSize: settings.skillsHeaderSize,
    descriptionSize: settings.skillsDescriptionSize,
  });
}

export function sameSkillsMetrics(left: SkillsMetrics, right: SkillsMetrics) {
  return left.rowHeight === right.rowHeight && left.headerSize === right.headerSize && left.descriptionSize === right.descriptionSize;
}

let applied = DEFAULT_SKILLS_METRICS;

export function readSkillsMetrics() {
  return applied;
}

export function applySkillsMetrics(metrics: SkillsMetrics, zoom?: number) {
  applied = metrics;
  const style = document.documentElement.style;
  style.setProperty("--skills-row-height", scaledPx(metrics.rowHeight, zoom));
  style.setProperty("--skills-header-size", scaledPx(metrics.headerSize, zoom));
  style.setProperty("--skills-description-size", scaledPx(metrics.descriptionSize, zoom));
}

applySkillsMetrics(applied);
subscribeZoom((zoom) => applySkillsMetrics(applied, zoom));
