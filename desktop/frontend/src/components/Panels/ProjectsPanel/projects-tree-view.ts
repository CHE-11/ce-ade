import { readState, writeState } from "../../../lib/workspace-state";

export const PROJECTS_TREE_VIEW_KEY = "projects-tree-view";

/** `split` keeps file tabs under Open tabs. `flat` lists file tabs and chats together. */
export type TabsLayout = "split" | "flat";
/** Keep the persisted `provider` key for the By Harness layout. */
export type AgentsLayout = "provider" | "computer" | "flat";
export type ChatSort = "recent" | "creation" | "name" | "nameDesc" | "tab" | "manual";

export type ProjectsTreeView = {
  computerView: "selector" | "flat" | "grouped";
  allComputers: boolean;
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
  projectSort: "alphabetical" | "recent" | "manual";
  manualProjectOrder: string[];
  chatSort: ChatSort;
  manualChatOrder: Record<string, string[]>;
  runningFirst: boolean;
  editedProjectsOnly: boolean;
  needsAttentionOnly: boolean;
};

const DEFAULT_PROJECTS_TREE_VIEW: ProjectsTreeView = {
  computerView: "selector",
  allComputers: false,
  tabs: "split",
  agents: "flat",
  agentsOnly: true,
  hideTerminals: true,
  showFocus: true,
  focusEnabled: true,
  focusCollapsed: true,
  focusHeight: 150,
  focusModel: "",
  focusAttentionOnly: false,
  focusIgnoredUntil: {},
  chatDetails: false,
  alternatingRows: false,
  projectSort: "alphabetical",
  manualProjectOrder: [],
  chatSort: "tab",
  manualChatOrder: {},
  runningFirst: false,
  editedProjectsOnly: false,
  needsAttentionOnly: false,
};

/** Older saves and unknown values fall back to the current tree. */
export function projectsTreeSnapshot() {
  return readState<Partial<ProjectsTreeView> & { recentFirst?: boolean }>(PROJECTS_TREE_VIEW_KEY, DEFAULT_PROJECTS_TREE_VIEW);
}

export function readProjectsTreeView(saved = projectsTreeSnapshot()): ProjectsTreeView {
  return {
    computerView: saved.computerView === "flat" || saved.computerView === "grouped"
      ? saved.computerView : DEFAULT_PROJECTS_TREE_VIEW.computerView,
    allComputers: saved.allComputers === true,
    tabs: saved.tabs === "flat" ? "flat" : DEFAULT_PROJECTS_TREE_VIEW.tabs,
    agents: saved.agents === "provider" || saved.agents === "computer" || saved.agents === "flat"
      ? saved.agents : DEFAULT_PROJECTS_TREE_VIEW.agents,
    agentsOnly: saved.agentsOnly !== false,
    hideTerminals: typeof saved.hideTerminals === "boolean"
      ? saved.hideTerminals
      : saved.agentsOnly === true ? true : DEFAULT_PROJECTS_TREE_VIEW.hideTerminals,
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
    alternatingRows: saved.alternatingRows === true,
    projectSort: saved.projectSort === "manual" || saved.projectSort === "recent" ? saved.projectSort
      : saved.projectSort === undefined && saved.recentFirst === true ? "recent" : DEFAULT_PROJECTS_TREE_VIEW.projectSort,
    manualProjectOrder: Array.isArray(saved.manualProjectOrder)
      ? [...new Set(saved.manualProjectOrder.filter(id => typeof id === "string"))] : [],
    chatSort: saved.chatSort === "recent" || saved.chatSort === "tab" || saved.chatSort === "manual"
      || saved.chatSort === "creation" || saved.chatSort === "name" || saved.chatSort === "nameDesc"
      ? saved.chatSort : DEFAULT_PROJECTS_TREE_VIEW.chatSort,
    manualChatOrder: Object.fromEntries(Object.entries(saved.manualChatOrder ?? {})
      .filter(([, order]) => Array.isArray(order) && order.every(key => typeof key === "string"))
      .map(([project, order]) => [project, [...new Set(order)]])),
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
  if (next.projectSort === undefined && next.recentFirst === true) next.projectSort = "recent";
  delete next.recentFirst;
  delete next.chatAge;
  delete next.pinnedFirst;
  writeState(PROJECTS_TREE_VIEW_KEY, next);
  for (const listener of listeners) listener();
}
