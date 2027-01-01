import { readState, writeState } from "../../lib/workspace-state";
import type { Measure, Period } from "./insights";

/** Saved by the Projects tab before the Dashboard had its own. The key stays so that choice still loads. */
export const DASHBOARD_VIEW_KEY = "projects-tab-view";

export type DashboardLayout = "dashboard" | "board" | "insights";
export type DashboardBoardGroup = "status" | "project" | "provider";

export const DASHBOARD_METRICS = [
  { id: "turns", label: "Turns" },
  { id: "time", label: "Agent time" },
  { id: "tokens", label: "Tokens" },
] as const satisfies readonly { id: Measure; label: string }[];

export type DashboardView = {
  view: DashboardLayout;
  boardGroup: DashboardBoardGroup;
  /** Days and unit shown in Insights. */
  period: Period;
  measure: (typeof DASHBOARD_METRICS)[number]["id"];
  /** Provider limits start each provider's CLI to read them, so they load only while shown. */
  showLimits: boolean;
  layoutVersion?: number;
};

const LAYOUT_VERSION = 2;
const LAYOUTS: readonly unknown[] = ["dashboard", "board", "insights"] satisfies DashboardLayout[];
const GROUPS: readonly unknown[] = ["status", "project", "provider"] satisfies DashboardBoardGroup[];
const PERIODS: readonly unknown[] = [7, 30, 90] satisfies Period[];
const MEASURES = DASHBOARD_METRICS.map(({ id }) => id);

const DEFAULT_DASHBOARD_VIEW: DashboardView = {
  view: "dashboard",
  boardGroup: "status",
  period: 7,
  measure: "turns",
  showLimits: true,
  layoutVersion: LAYOUT_VERSION,
};

export function dashboardSnapshot() {
  return readState<Partial<DashboardView>>(DASHBOARD_VIEW_KEY, DEFAULT_DASHBOARD_VIEW);
}

export function readDashboardView(saved = dashboardSnapshot()): DashboardView {
  const chosen = saved.layoutVersion === LAYOUT_VERSION;
  const known = <T>(value: T | undefined, allowed: readonly unknown[], fallback: T) => allowed.includes(value) ? value as T : fallback;
  return {
    view: chosen ? known(saved.view, LAYOUTS, DEFAULT_DASHBOARD_VIEW.view) : DEFAULT_DASHBOARD_VIEW.view,
    boardGroup: known(saved.boardGroup, GROUPS, DEFAULT_DASHBOARD_VIEW.boardGroup),
    period: known(saved.period, PERIODS, DEFAULT_DASHBOARD_VIEW.period),
    measure: known(saved.measure, MEASURES, DEFAULT_DASHBOARD_VIEW.measure),
    showLimits: typeof saved.showLimits === "boolean" ? saved.showLimits : DEFAULT_DASHBOARD_VIEW.showLimits,
    layoutVersion: chosen ? LAYOUT_VERSION : saved.layoutVersion,
  };
}

const listeners = new Set<() => void>();

export function subscribeDashboardView(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function writeDashboardView(view: Partial<DashboardView>) {
  const saved = readState<Record<string, unknown>>(DASHBOARD_VIEW_KEY, {});
  writeState(DASHBOARD_VIEW_KEY, { ...saved, ...readDashboardView(saved), ...view, layoutVersion: LAYOUT_VERSION });
  for (const listener of listeners) listener();
}
