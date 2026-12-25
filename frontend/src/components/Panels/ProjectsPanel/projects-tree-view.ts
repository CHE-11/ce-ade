import { readState, writeState } from "../../../lib/workspace-state";

export const PROJECTS_TREE_VIEW_KEY = "projects-tree-view";

/** `split` keeps file tabs under Open tabs. `flat` lists file tabs and chats together. */
export type TabsLayout = "split" | "flat";
/** `provider` nests chats under each agent. `flat` lists every chat together. */
export type AgentsLayout = "provider" | "flat";
export type ChatSort = "recent" | "creation" | "name" | "nameDesc" | "tab";

export type ProjectsTreeView = {
  tabs: TabsLayout;
  agents: AgentsLayout;
  /** Hide file tabs in the projects tree. Editor tabs stay open. */
  agentsOnly: boolean;
  hideTerminals: boolean;
  showFocus: boolean;
  focusEnabled: boolean;
  focusCollapsed: boolean;
  focusHeight: number;
  focusModel: string;
  focusAttentionOnly: boolean;
  focusIgnoredUntil: Record<string, number>;
  chatDetails: boolean;
  alternatingRows: boolean;
  recentFirst: boolean;
  chatSort: ChatSort;
  runningFirst: boolean;
  editedProjectsOnly: boolean;
  needsAttentionOnly: boolean;
};

const DEFAULT_PROJECTS_TREE_VIEW: ProjectsTreeView = {
  tabs: "split",
  agents: "provider",
  agentsOnly: false,
  hideTerminals: false,
  showFocus: true,
  focusEnabled: true,
  focusCollapsed: true,
  focusHeight: 150,
  focusModel: "",
  focusAttentionOnly: false,
  focusIgnoredUntil: {},
  chatDetails: false,
  alternatingRows: true,
  recentFirst: false,
  chatSort: "recent",
  runningFirst: false,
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
    agentsOnly: saved.agentsOnly === true,
    hideTerminals: saved.hideTerminals ?? saved.agentsOnly === true,
    showFocus: saved.showFocus !== false,
    focusEnabled: saved.focusEnabled !== false,
    focusCollapsed: saved.focusCollapsed !== false,
    focusAttentionOnly: saved.focusAttentionOnly === true,
    focusIgnoredUntil: Object.fromEntries(Object.entries(saved.focusIgnoredUntil ?? {})
      .filter(([, until]) => Number.isFinite(until) && until > Date.now())),
    focusModel: typeof saved.focusModel === "string" ? saved.focusModel.trim() : "",
    focusHeight: typeof saved.focusHeight === "number" && Number.isFinite(saved.focusHeight)
      ? Math.max(72, saved.focusHeight) : DEFAULT_PROJECTS_TREE_VIEW.focusHeight,
    chatDetails: saved.chatDetails === true,
    alternatingRows: saved.alternatingRows !== false,
    recentFirst: saved.recentFirst === true,
    chatSort: saved.chatSort === "tab" || saved.chatSort === "creation" || saved.chatSort === "name" || saved.chatSort === "nameDesc"
      ? saved.chatSort : DEFAULT_PROJECTS_TREE_VIEW.chatSort,
    runningFirst: saved.runningFirst === true,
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
  const next: Record<string, unknown> = { ...saved, ...view };
  delete next.chatAge;
  delete next.pinnedFirst;
  writeState(PROJECTS_TREE_VIEW_KEY, next);
  for (const listener of listeners) listener();
}
