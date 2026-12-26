import { readState, writeState } from "../../../lib/workspace-state";

export const PROJECTS_TAB_VIEW_KEY = "projects-tab-view";

export type ProjectsTabLayout = "tree" | "dashboard" | "board";
export type ProjectsBoardGroup = "status" | "project" | "provider";

export type ProjectsTabView = {
  view: ProjectsTabLayout;
  boardGroup: ProjectsBoardGroup;
  layoutVersion?: number;
};

const LAYOUT_VERSION = 2;

const DEFAULT_PROJECTS_TAB_VIEW: ProjectsTabView = {
  view: "dashboard",
  boardGroup: "status",
  layoutVersion: LAYOUT_VERSION,
};

export function projectsTabSnapshot() {
  return readState<Partial<ProjectsTabView>>(PROJECTS_TAB_VIEW_KEY, DEFAULT_PROJECTS_TAB_VIEW);
}

export function readProjectsTabView(saved = projectsTabSnapshot()): ProjectsTabView {
  const chosen = saved.layoutVersion === LAYOUT_VERSION;
  return {
    view: chosen && (saved.view === "tree" || saved.view === "board" || saved.view === "dashboard")
      ? saved.view : DEFAULT_PROJECTS_TAB_VIEW.view,
    boardGroup: saved.boardGroup === "project" || saved.boardGroup === "provider"
      ? saved.boardGroup : DEFAULT_PROJECTS_TAB_VIEW.boardGroup,
    layoutVersion: chosen ? LAYOUT_VERSION : saved.layoutVersion,
  };
}

const listeners = new Set<() => void>();

export function subscribeProjectsTabView(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function writeProjectsTabView(view: Partial<ProjectsTabView>) {
  const saved = readState<Record<string, unknown>>(PROJECTS_TAB_VIEW_KEY, {});
  writeState(PROJECTS_TAB_VIEW_KEY, { ...saved, ...view, layoutVersion: LAYOUT_VERSION });
  for (const listener of listeners) listener();
}
