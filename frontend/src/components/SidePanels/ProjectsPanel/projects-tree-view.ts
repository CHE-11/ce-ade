import { readState, writeState } from "../../../lib/workspace-state";

export const PROJECTS_TREE_VIEW_KEY = "projects-tree-view";

/** `split` keeps file tabs under Open tabs. `flat` lists file tabs and chats together. */
export type TabsLayout = "split" | "flat";
/** `provider` nests chats under each agent. `flat` lists every chat together. */
export type AgentsLayout = "provider" | "flat";

export type ProjectsTreeView = {
  tabs: TabsLayout;
  agents: AgentsLayout;
  chatAge: "all" | "30" | "90";
  /** Hide file tabs in the projects tree. Editor tabs stay open. */
  agentsOnly: boolean;
  hideTerminals: boolean;
  showFocus: boolean;
  focusCollapsed: boolean;
  focusHeight: number;
  focusModel: string;
  focusAttentionOnly: boolean;
  focusIgnoredUntil: Record<string, number>;
  chatDetails: boolean;
  pinnedFirst: boolean;
  recentFirst: boolean;
  runningFirst: boolean;
  /** Show the All Projects folder when two or more projects are open. */
  showAllProjects: boolean;
  hideGroupChats: boolean;
  editedProjectsOnly: boolean;
  needsAttentionOnly: boolean;
};

const DEFAULT_PROJECTS_TREE_VIEW: ProjectsTreeView = {
  tabs: "split",
  agents: "provider",
  chatAge: "all",
  agentsOnly: false,
  hideTerminals: false,
  showFocus: true,
  focusCollapsed: true,
  focusHeight: 150,
  focusModel: "",
  focusAttentionOnly: false,
  focusIgnoredUntil: {},
  chatDetails: false,
  pinnedFirst: false,
  recentFirst: false,
  runningFirst: false,
  showAllProjects: true,
  hideGroupChats: false,
  editedProjectsOnly: false,
  needsAttentionOnly: false,
};

/** Older saves and unknown values fall back to the current tree. */
export function projectsTreeSnapshot() {
  return readState<Partial<ProjectsTreeView>>(PROJECTS_TREE_VIEW_KEY, DEFAULT_PROJECTS_TREE_VIEW);
}

export function readProjectsTreeView(saved = projectsTreeSnapshot()): ProjectsTreeView {
  return {
    tabs: saved.tabs === "flat" ? "flat" : DEFAULT_PROJECTS_TREE_VIEW.tabs,
    agents: saved.agents === "flat" ? "flat" : DEFAULT_PROJECTS_TREE_VIEW.agents,
    chatAge: saved.chatAge === "30" || saved.chatAge === "90" ? saved.chatAge : "all",
    agentsOnly: saved.agentsOnly === true,
    hideTerminals: saved.hideTerminals ?? saved.agentsOnly === true,
    showFocus: saved.showFocus !== false,
    focusCollapsed: saved.focusCollapsed !== false,
    focusAttentionOnly: saved.focusAttentionOnly === true,
    focusIgnoredUntil: Object.fromEntries(Object.entries(saved.focusIgnoredUntil ?? {})
      .filter(([, until]) => Number.isFinite(until) && until > Date.now())),
    focusModel: typeof saved.focusModel === "string" ? saved.focusModel.trim() : "",
    focusHeight: typeof saved.focusHeight === "number" && Number.isFinite(saved.focusHeight)
      ? Math.max(72, saved.focusHeight) : DEFAULT_PROJECTS_TREE_VIEW.focusHeight,
    chatDetails: saved.chatDetails === true,
    pinnedFirst: saved.pinnedFirst === true,
    recentFirst: saved.recentFirst === true,
    runningFirst: saved.runningFirst === true,
    showAllProjects: saved.showAllProjects !== false,
    hideGroupChats: saved.hideGroupChats === true,
    editedProjectsOnly: saved.editedProjectsOnly === true,
    needsAttentionOnly: saved.needsAttentionOnly === true,
  };
}

const listeners = new Set<() => void>();

export function subscribeProjectsTreeView(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function writeProjectsTreeView(view: Partial<ProjectsTreeView>) {
  const saved = readState<Record<string, unknown>>(PROJECTS_TREE_VIEW_KEY, {});
  writeState(PROJECTS_TREE_VIEW_KEY, { ...saved, ...view });
  for (const listener of listeners) listener();
}
