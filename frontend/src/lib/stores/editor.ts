import { visualGroupIds } from "../editor-group-order";
import { DEFAULT_SIDEKICK_VIEW, migrateViewTab, type SidekickView } from "../sidekick-navigation";
import { migrateSkillTab } from "../skills-library";
import { create } from "zustand";
import { useCallback, useSyncExternalStore } from "react";
import { resourceSubscriptions } from "../runtime/resource-subscriptions";
import { beginInteraction } from "../interaction-metrics";
import type { LineEnding, TextEncoding } from "../../../../types/workbench";
import { BROWSER_TAB_LIMIT, browserAddress, clampBrowserZoom, newBrowserKey } from "../browser-address";
import { fileName, isAbsolutePath, projectKey, projectOwner, sameProject } from "../paths";
import { editorPathForFile } from "./projects";
import { isEditorTool, TOOL_LABELS, type EditorToolId } from "./layout";
import { dropViewState, moveViewState } from "../monaco/view-state";
import { beforeWorkspaceFlush, flushWorkspaceState, readState, writeState } from "../workspace-state";
import { closeTerminalSession, handoffTerminalSession } from "../terminal-session";
import { useTerminals } from "./terminals";

import { planFileName } from "../agent-plan";

/** Pinned tabs sit first in their group and survive Close Others, Close All, and Ctrl+W. */
type TabBase = { id: string; pinned?: boolean };
export type FileTab = TabBase & { kind: "file"; path: string; preview: boolean };
export type ChangesTab = TabBase & { kind: "changes"; mode: "git" | "turn" | "workspace"; slot?:string; repo?: string; turn?: string; target?: string; nonce: number };
export type DiffTab = TabBase & {
  kind: "diff";
  /** Repository folder. `path` is relative to it. */
  repo: string;
  path: string;
  previousPath: string | null;
  status: string;
  preview: boolean;
};
export type GraphTab = TabBase & { kind: "graph"; repo: string };
export type PrsTab = TabBase & { kind: "prs"; repo: string; focus: number | null; nonce: number };
export type StashTab = TabBase & { kind: "stash"; repo: string; stashId: string; label: string; path: string | null };
export type SettingsSection =
  | "app"
  | "appearance"
  | "chat-mode"
  | "editor"
  | "runner"
  | "chat"
  | "aichat"
  | "agent-providers"
  | "agents"
  | "notifications"
  | "mcp"
  | "git"
  | "browser";
export type SettingsEditorTab = TabBase & { kind: "settings"; section: SettingsSection };
export type DocsSection = "home";
export type SettingsRequest =
  | { kind: "settings"; section: SettingsSection }
  | { kind: "docs"; section: DocsSection }
  | { kind: "shortcuts" };
export type ModesRequest = { modeId?: string; nonce: number };
export type DocsEditorTab = TabBase & { kind: "docs"; section: DocsSection };
export type ShortcutsEditorTab = TabBase & { kind: "shortcuts" };
export type PlanEditorTab = TabBase & { kind: "plan"; agent: string; session: string };
/** Window-scoped API chats persist their drafts in the chat store, outside project layouts. */
export type ChatEditorTab = TabBase & { kind: "apiChat"; key: string; title: string; canClose?: () => boolean | void | Promise<boolean | void> };
export type AgentEditorTab = TabBase & { kind: "agent"; agent: string; session: string };
export type BrowserEditorTab = TabBase & { kind: "browser"; key: string; url: string; title: string; zoom?: number };
/** An interactive shell. `program` is the menu id or executable to start. `shell` is empty until the process starts. */
export type TerminalEditorTab = TabBase & {
  kind: "terminal";
  key: string;
  cwd: string;
  title: string;
  shell: string;
  program: string;
  exited: boolean;
  exitCode: number | null;
  /** A task or command moved here from the terminal panel. */
  hasCommand: boolean;
  used?: boolean;
};
/** A sidebar tool opened beside the rail. Each open is its own tab; the side panel stays mounted. */
export type ViewEditorTab = TabBase & { kind: "view"; tool: EditorToolId; sidekickView?: SidekickView; key: string };
/** A file in the shared skills folder, outside the project. `root` is that folder; `path` is relative to it. */
export type SkillEditorTab = TabBase & { kind: "skill"; root: string; path: string };
export type Tab =
  | FileTab
  | DiffTab
  | ChangesTab
  | GraphTab
  | PrsTab
  | StashTab
  | SettingsEditorTab
  | DocsEditorTab
  | ShortcutsEditorTab
  | AgentEditorTab
  | ChatEditorTab
  | BrowserEditorTab
  | TerminalEditorTab
  | ViewEditorTab
  | PlanEditorTab
  | SkillEditorTab;
type TabDraft = Tab extends infer T ? (T extends Tab ? Omit<T, "id"> : never) : never;

export type Group = { id: string; tabs: string[]; active: string | null };

/** A row splits left/right. A column splits above/below. At most four groups. */
export type SplitNode =
  | { kind: "group"; id: string }
  | { kind: "split"; id: string; orientation: "row" | "column"; ratio: number; first: SplitNode; second: SplitNode };

export type SplitDirection = "left" | "right" | "up" | "down";

export const MAX_GROUPS = 4;

export type DocStatus = "loading" | "ready" | "error" | "binary" | "tooLarge" | "image" | "pdf";

export type DocState = {
  path: string;
  status: DocStatus;
  error: string | null;
  encoding: TextEncoding;
  eol: LineEnding;
  mtimeMs: number;
  dirty: boolean;
  /** The file changed on disk while it had unsaved edits. */
  diskChanged: boolean;
  deleted: boolean;
  /** The last save was refused because the file changed on disk. */
  conflict: boolean;
  language: string;
};

export type RevealRequest = { tabId: string; line: number; column: number; endColumn?: number; nonce: number };

export type CursorInfo = { line: number; column: number; selected: number };

type OpenOptions = { preview?: boolean; group?: string; line?: number; column?: number; endColumn?: number; background?: boolean; index?: number };

type EditorStore = {
  project: string | null;
  tabs: Record<string, Tab>;
  groups: Group[];
  tree: SplitNode;
  activeGroup: string;
  docs: Record<string, DocState>;
  recent: string[];
  reveal: RevealRequest | null;
  cursor: CursorInfo | null;
  setProject: (project: string | null, initialDocs?: Record<string, DocState>) => void;
  openFile: (path: string, options?: OpenOptions) => string;
  openChanges: (input: Pick<ChangesTab, "mode" | "slot" | "repo" | "turn" | "target">, group?: string) => string;
  openDiff: (repo: string, file: { path: string; previousPath?: string | null; status: string }, options?: OpenOptions) => string;
  openGraph: (repo: string) => string;
  openPrs: (repo: string, focus: number | null) => string;
  openStash: (repo: string, stashId: string, label: string, path: string | null) => string;
  settingsRequest: SettingsRequest | null;
  openSettings: (section: SettingsSection) => void;
  openDocs: (section: DocsSection) => void;
  openShortcuts: () => void;
  modesRequest: ModesRequest | null;
  openModes: (modeId?: string) => void;
  /** Focuses the tab for a file under the settings skills folder, or opens one. */
  openSkillFile: (root: string, path: string) => string;
  /** Points skill file tabs at `to` after `from` (a file or folder) was renamed or moved. */
  renameSkillFiles: (root: string, from: string, to: string, toRoot?: string) => void;
  /** Closes skill file tabs for `path` and everything under it. */
  closeSkillFiles: (root: string, path: string) => void;
  /** Opens another copy of a sidebar tool as an editor tab. The sidebar is left alone. */
  selectSidekick: (id: string, view: SidekickView) => void;
  openView: (tool: EditorToolId, options?: { group?: string; index?: number }) => string;
  /** Opens another browser tab. An empty address starts blank. Returns "" when the address is refused or 12 tabs are already open. */
  openBrowser: (url: string, options?: OpenOptions) => string;
  /** Updates the page, title, or zoom of one browser tab. Returns false when the address is refused. */
  setBrowser: (tabId: string, patch: { url?: string; title?: string; zoom?: number }) => boolean;
  /** Opens another shell in `cwd`. `shell` is a menu id or a program name. Returns "" when the folder is blank or 12 terminals are already open. */
  openTerminal: (cwd: string, options?: OpenOptions & { shell?: string; title?: string; index?: number; shellName?: string } & Partial<Pick<TerminalEditorTab, "exited" | "exitCode" | "hasCommand">>) => string;
  /** Records the shell that started, or that it exited. */
  restartTerminal: (tabId: string) => void;
  setTerminal: (tabId: string, patch: { shell?: string; exited?: boolean; exitCode?: number | null; used?: boolean }) => void;
  /** Focuses the session's tab, or opens one. A session has at most one tab. */
  openPlan: (agent: string, session: string) => string;
  openApiChat: (key: string, title: string, canClose?: ChatEditorTab["canClose"], replaceKey?: string, group?: string) => string;
  openAgent: (agent: string, session: string, options?: OpenOptions) => string;
  /** Points an agent tab at another session, or focuses the tab that already shows it. */
  retargetAgent: (tabId: string, agent: string, session: string) => void;
  followQueuedProvider: (project: string, agent: string, name: string, nextAgent: string, nextName: string) => void;
  activate: (tabId: string, groupId?: string) => void;
  focusGroup: (groupId: string) => void;
  keepOpen: (tabId: string) => void;
  pinTab: (tabId: string, pinned: boolean) => void;
  closeTabs: (tabIds: string[]) => void;
  /** Removes tabs from a project that is not the one open in the editor. */
  dropSavedTabs: (projectPath: string, tabIds: string[]) => void;
  /** Bumps when a saved project's tabs change, so the projects tree reloads them. */
  savedRevision: number;
  moveTab: (tabId: string, toGroup: string, index?: number) => void;
  /** Copies the active file into a new pane on the right. Agent, settings, documentation, browser, and terminal tabs move instead. */
  splitRight: () => string | null;
  /** Moves `tabId` into a new pane on `direction` of `groupId`. A file or diff that is the only tab there is copied, so the pane stays open. */
  splitWith: (groupId: string, direction: SplitDirection, tabId: string) => string | null;
  setSplitRatio: (splitId: string, ratio: number, persistChange?: boolean) => void;
  setDoc: (path: string, patch: Partial<DocState>) => void;
  dropDoc: (path: string) => void;
  renamePath: (from: string, to: string) => void;
  setCursor: (cursor: CursorInfo | null) => void;
  consumeReveal: (nonce: number) => void;
};

const FIRST_GROUP = "g1";
const GROUP_IDS = ["g1", "g2", "g3", "g4"];
const RECENT_LIMIT = 60;

function stateKey(project: string) {
  return `editor:${projectKey(project)}`;
}

export function tabIdentity(tab: TabDraft | Tab) {
  switch (tab.kind) {
    case "file":
      return `file:${tab.path}`;
    case "changes": return tab.mode==="workspace" ? JSON.stringify(["workspace",tab.repo,tab.slot]) : "changes";
    case "diff":
      return `diff:${projectKey(tab.repo)}:${tab.path}`;
    case "graph":
      return `graph:${projectKey(tab.repo)}`;
    case "prs":
      return `prs:${projectKey(tab.repo)}`;
    case "stash":
      return `stash:${projectKey(tab.repo)}:${tab.stashId}`;
    case "settings":
      return "settings";
    case "docs":
      return "docs";
    case "shortcuts":
      return "shortcuts";
    case "plan":
      return `plan:${tab.agent}:${tab.session}`;
    case "apiChat":
      return `apiChat:${tab.key}`;
    case "agent":
      return `agent:${tab.agent}:${tab.session}`;
    case "browser":
      return `browser:${tab.key}`;
    case "terminal":
      return `terminal:${tab.key}`;
    case "view":
      return `view:${tab.tool}:${tab.key}`;
    case "skill":
      return `skill:${tab.root}\u0000${tab.path}`;
  }
}

function insidePath(path: string, parent: string) {
  return path === parent || path.startsWith(`${parent}/`);
}

export function tabTitle(tab: Tab) {
  switch (tab.kind) {
    case "file":
      return fileName(tab.path);
    case "changes": return tab.mode==="workspace" ? "Agent changes" : "Changes";
    case "diff":
      return `${fileName(tab.path)} (changes)`;
    case "graph":
      return `Graph: ${fileName(tab.repo)}`;
    case "prs":
      return `Pull requests: ${fileName(tab.repo)}`;
    case "stash":
      return `Stash: ${tab.label}`;
    case "settings":
      return "Settings";
    case "docs":
      return "Documentation";
    case "shortcuts":
      return "Keyboard Shortcuts";
    case "apiChat":
      return tab.title;
    case "agent":
      return `${tab.agent} · ${tab.session}`;
    case "plan":
      return planFileName(tab.session);
    case "view":
      return tab.tool === "sidekick" ? "Sidekick / " + (tab.sidekickView ?? DEFAULT_SIDEKICK_VIEW) : TOOL_LABELS[tab.tool];
    case "skill": {
      const parts = tab.path.split("/");
      const name = parts[parts.length - 1] ?? tab.path;
      return name === "SKILL.md" && parts.length > 1 ? `${parts[parts.length - 2]}/SKILL.md` : name;
    }
    case "terminal": {
      const label = tab.title.trim() || "Terminal";
      if (!/^Terminal( \d+)?$/.test(label)) return label;
      const name = tab.shell ? fileName(tab.shell).replace(/\.exe$/i, "") : "";
      return name ? `${name} · ${label}` : label;
    }
    case "browser": {
      const title = tab.title.trim();
      if (title) return title;
      if (!tab.url) return "Browser";
      try {
        return new URL(tab.url).hostname.replace(/^www\./, "") || "Browser";
      } catch {
        return "Browser";
      }
    }
  }
}

/** Tabs saved for a project, in sidebar order. Agent chats, settings, documentation, keyboard shortcuts, side views, and skills are left out. */
export function listedTabs(projectPath: string) {
  const state = useEditor.getState();
  const live = state.project !== null && sameProject(state.project, projectPath);
  const source = live ? state : restore(projectPath);
  const tabs: Tab[] = [];
  for (const group of source.groups) {
    for (const id of group.tabs) {
      const tab = source.tabs[id];
      if (!tab || tab.kind === "apiChat" || tab.kind === "agent" || tab.kind === "plan" || tab.kind === "settings" || tab.kind === "docs" || tab.kind === "shortcuts" || tab.kind === "view" || tab.kind === "skill") continue;
      tabs.push(tab);
    }
  }
  return tabs;
}

/** Read the saved layout without switching the visible editor to this project. */
export function savedBrowsers(project: string) {
  const state = restore(project);
  return {
    tabs: Object.values(state.tabs).filter((tab): tab is BrowserEditorTab => tab.kind === "browser"),
    active: activeTabOf(state)?.id ?? null,
  };
}

export function saveBackgroundBrowser(project: string, tab: BrowserEditorTab) {
  const live = useEditor.getState();
  if (live.project && sameProject(live.project, project)) throw new Error("The project is already visible.");
  const state = restore(project, true);
  const group = state.groups.find(item => item.tabs.includes(tab.id))
    ?? state.groups.find(item => item.id === state.activeGroup) ?? state.groups[0];
  if (!tab.id) {
    tab = { ...tab, id: `${tabIdentity(tab)}@${group.id}` };
    group.tabs.push(tab.id);
  } else if (!state.tabs[tab.id]) {
    throw new Error("That browser tab is not open.");
  }
  state.tabs[tab.id] = tab;
  persist({ project, ...state });
  useEditor.setState({ savedRevision: live.savedRevision + 1 });
  return tab;
}

/** Agent tabs saved for a project, in sidebar order. */
export function listedAgentTabs(projectPath: string, visualOrder = false) {
  const state = useEditor.getState();
  const live = state.project !== null && sameProject(state.project, projectPath);
  const source = live ? state : restore(projectPath);
  const tabs: AgentEditorTab[] = [];
  const groups = visualOrder ? visualGroupIds(source.tree).map(id => source.groups.find(group => group.id === id)!) : source.groups;
  for (const group of groups) {
    for (const id of group.tabs) {
      const tab = source.tabs[id];
      if (tab?.kind === "agent") tabs.push(tab);
    }
  }
  return tabs;
}

export function skillTabFor(tabs: Record<string, Tab>, root: string, path: string) {
  return Object.values(tabs).find((tab): tab is SkillEditorTab => tab.kind === "skill" && tab.root === root && tab.path === path) ?? null;
}

export function agentTabFor(tabs: Record<string, Tab>, agent: string, session: string) {
  return Object.values(tabs).find((tab): tab is AgentEditorTab => tab.kind === "agent" && tab.agent === agent && tab.session === session) ?? null;
}

export function emptyDoc(path: string): DocState {
  return {
    path,
    status: "loading",
    error: null,
    encoding: "utf-8",
    eol: "lf",
    mtimeMs: 0,
    dirty: false,
    diskChanged: false,
    deleted: false,
    conflict: false,
    language: "plaintext",
  };
}

function blankTree(): SplitNode {
  return { kind: "group", id: FIRST_GROUP };
}

function blankGroups(): Group[] {
  return [{ id: FIRST_GROUP, tabs: [], active: null }];
}

function clampRatio(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? Math.min(0.85, Math.max(0.15, value)) : 0.5;
}

function collectGroupIds(node: SplitNode): string[] {
  if (node.kind === "group") return [node.id];
  return [...collectGroupIds(node.first), ...collectGroupIds(node.second)];
}

function collectSplitIds(node: SplitNode): string[] {
  if (node.kind === "group") return [];
  return [node.id, ...collectSplitIds(node.first), ...collectSplitIds(node.second)];
}

function nextSplitId(node: SplitNode) {
  const used = new Set(collectSplitIds(node));
  for (let index = 1; index < 32; index += 1) {
    const id = `s${index}`;
    if (!used.has(id)) return id;
  }
  return `s${Date.now()}`;
}

function nextGroupId(groups: Group[]) {
  const used = new Set(groups.map((group) => group.id));
  return GROUP_IDS.find((id) => !used.has(id)) ?? null;
}

function replaceGroup(node: SplitNode, groupId: string, replacement: SplitNode): SplitNode {
  if (node.kind === "group") return node.id === groupId ? replacement : node;
  return { ...node, first: replaceGroup(node.first, groupId, replacement), second: replaceGroup(node.second, groupId, replacement) };
}

function removeLeaf(node: SplitNode, groupId: string): SplitNode | null {
  if (node.kind === "group") return node.id === groupId ? null : node;
  const first = removeLeaf(node.first, groupId);
  const second = removeLeaf(node.second, groupId);
  if (!first) return second;
  if (!second) return first;
  if (first === node.first && second === node.second) return node;
  return { ...node, first, second };
}

function updateRatio(node: SplitNode, splitId: string, ratio: number): SplitNode {
  if (node.kind === "group") return node;
  if (node.id === splitId) return { ...node, ratio };
  return { ...node, first: updateRatio(node.first, splitId, ratio), second: updateRatio(node.second, splitId, ratio) };
}

function groupsInOrder(node: SplitNode): string[] {
  if (node.kind === "group") return [node.id];
  return [...groupsInOrder(node.first), ...groupsInOrder(node.second)];
}

function neighborGroup(tree: SplitNode, groupId: string) {
  const ids = groupsInOrder(tree);
  const index = ids.indexOf(groupId);
  if (index < 0) return ids.find((id) => id !== groupId) ?? null;
  return ids[index + 1] ?? ids[index - 1] ?? null;
}

function chainRows(groups: Group[]): SplitNode {
  const savedRatio = groups.length === 2 ? clampRatio(readState("editorSplit", 0.5)) : 0.5;
  return groups.slice(1).reduce<SplitNode>(
    (first, group, index) => ({
      kind: "split",
      id: `s${index + 1}`,
      orientation: "row",
      ratio: index === 0 ? savedRatio : 0.5,
      first,
      second: { kind: "group", id: group.id },
    }),
    { kind: "group", id: groups[0].id },
  );
}

function parseTree(value: unknown, ids: Set<string>): SplitNode | null {
  const seen = new Set<string>();
  const splitIds = new Set<string>();
  const walk = (node: unknown): SplitNode | null => {
    if (!node || typeof node !== "object") return null;
    const raw = node as Record<string, unknown>;
    if (raw.kind === "group" && typeof raw.id === "string" && ids.has(raw.id) && !seen.has(raw.id)) {
      seen.add(raw.id);
      return { kind: "group", id: raw.id };
    }
    if (
      raw.kind === "split" &&
      (raw.orientation === "row" || raw.orientation === "column") &&
      typeof raw.id === "string" &&
      !splitIds.has(raw.id)
    ) {
      splitIds.add(raw.id);
      const first = walk(raw.first);
      const second = walk(raw.second);
      if (!first || !second) return null;
      return { kind: "split", id: raw.id, orientation: raw.orientation, ratio: clampRatio(raw.ratio), first, second };
    }
    return null;
  };
  const tree = walk(value);
  if (!tree || seen.size !== ids.size) return null;
  return tree;
}

/** Drops panes with no tabs and lets the neighbor take the space. One empty group remains when every tab is closed. */
function collapseEmpty(groups: Group[], tree: SplitNode, activeGroup: string) {
  const filled = groups.filter((group) => group.tabs.length > 0);
  if (filled.length === 0) {
    const keep = groups.find((group) => group.id === activeGroup) ?? groups[0];
    const id = keep?.id ?? FIRST_GROUP;
    return { groups: [{ id, tabs: [], active: null }], tree: { kind: "group" as const, id }, activeGroup: id };
  }
  let nextTree = tree;
  for (const group of groups) {
    if (group.tabs.length === 0) nextTree = removeLeaf(nextTree, group.id) ?? nextTree;
  }
  const present = new Set(collectGroupIds(nextTree));
  const nextGroups = filled.filter((group) => present.has(group.id));
  const kept = nextGroups.length > 0 ? nextGroups : filled;
  const nextActive = kept.some((group) => group.id === activeGroup) ? activeGroup : kept[0].id;
  return { groups: kept, tree: nextTree, activeGroup: nextActive };
}

function withoutTabs(tabs: Record<string, Tab>, groups: Group[], tree: SplitNode, activeGroup: string, closing: Set<string>) {
  const nextTabs = { ...tabs };
  for (const id of closing) delete nextTabs[id];
  const nextGroups = groups.map((group) => {
    const remaining = group.tabs.filter((id) => !closing.has(id));
    let active = group.active;
    if (active && closing.has(active)) {
      const index = group.tabs.indexOf(active);
      const after = group.tabs.slice(index + 1).find((id) => !closing.has(id));
      const before = group.tabs
        .slice(0, index)
        .reverse()
        .find((id) => !closing.has(id));
      active = after ?? before ?? null;
    }
    return { ...group, tabs: remaining, active };
  });
  const collapsed = collapseEmpty(nextGroups, tree, activeGroup);
  return { tabs: nextTabs, groups: collapsed.groups, tree: collapsed.tree, activeGroup: collapsed.activeGroup };
}

type Saved = {
  groups: { id?: string; tabs: TabDraft[]; active: number }[];
  tree?: unknown;
  activeGroup: number | string;
  recent: string[];
};

function isSavedTab(value: unknown): value is TabDraft {
  if (!value || typeof value !== "object") return false;
  const tab = value as Record<string, unknown>;
  switch (tab.kind) {
    case "file":
      return typeof tab.path === "string";
    case "changes":
      return (tab.mode === "git" || tab.mode === "turn" || (tab.mode==="workspace" && typeof tab.slot==="string")) && typeof tab.nonce === "number" &&
        [tab.turn, tab.repo, tab.target].every(v => v == null || typeof v === "string");
    case "diff":
      return typeof tab.repo === "string" && typeof tab.path === "string";
    case "graph":
    case "prs":
      return typeof tab.repo === "string";
    case "stash":
      return typeof tab.repo === "string" && typeof tab.stashId === "string";
    case "settings":
      return tab.section === "app" || tab.section === "appearance" || tab.section === "editor" || tab.section === "chat" || tab.section === "aichat" || tab.section === "agent-providers" || tab.section === "agents" || tab.section === "notifications" || tab.section === "mcp" || tab.section === "git" || tab.section === "browser" || tab.section === "runner";
    case "docs":
    case "shortcuts":
      return true;
    case "agent":
    case "plan":
      return typeof tab.agent === "string" && typeof tab.session === "string";
    case "browser":
      return typeof tab.key === "string" && /^b[0-9a-f]{16}$/.test(tab.key) && typeof tab.url === "string";
    case "terminal":
      return typeof tab.key === "string" && /^t[0-9a-f]{16}$/.test(tab.key) && validTerminalCwd(tab.cwd);
    case "view":
      return isEditorTool(tab.tool) && typeof tab.key === "string" && /^v[0-9a-f]{16}$/.test(tab.key);
    case "skill":
      return (
        typeof tab.root === "string" &&
        tab.root.trim().length > 0 &&
        typeof tab.path === "string" &&
        tab.path.trim().length > 0 &&
        !tab.path.split("/").includes("..")
      );
    default:
      return false;
  }
}

const restoreCache = new WeakMap<object, ReturnType<typeof restoreUncached>>();

function restoreUncached(saved: Saved | null) {
  // read from saved argument
  const tabs: Record<string, Tab> = {};
  const groups: Group[] = [];
  const used = new Set<string>();
  const seenUnique = new Set<string>();
  const seenBrowsers = new Set<string>();
  const seenTerminals = new Set<string>();
  const rawGroups = Array.isArray(saved?.groups) ? saved.groups.slice(0, MAX_GROUPS) : [];
  rawGroups.forEach((raw, index) => {
    const preferred = typeof raw.id === "string" && GROUP_IDS.includes(raw.id) && !used.has(raw.id) ? raw.id : GROUP_IDS[index];
    const groupId = preferred && !used.has(preferred) ? preferred : (GROUP_IDS.find((id) => !used.has(id)) ?? FIRST_GROUP);
    used.add(groupId);
    const ids: string[] = [];
    let restoredActive: string | undefined;
    const items = Array.isArray(raw.tabs) ? raw.tabs : [];
    for (const [position, savedTab] of items.entries()) {
      const item = migrateSkillTab(migrateViewTab(savedTab));
      if (!isSavedTab(item)) continue;
      // Older workspaces saved these right-panel views as editor tabs.
      if (item.kind === "settings" || item.kind === "docs" || item.kind === "shortcuts") continue;
      let draft = item;
      if (draft.kind === "browser") {
        if (seenBrowsers.has(draft.key)) continue;
        seenBrowsers.add(draft.key);
        const title = typeof draft.title === "string" ? draft.title.replace(/[\u0000-\u001f]/g, "").slice(0, 180).trim() : "";
        const rawZoom = "zoom" in draft ? draft.zoom : undefined;
        const zoom = typeof rawZoom === "number" && Number.isFinite(rawZoom) ? clampBrowserZoom(rawZoom) : undefined;
        draft = {
          kind: "browser",
          key: draft.key,
          url: browserAddress(draft.url) ?? "",
          title,
          ...(zoom !== undefined ? { zoom } : {}),
          ...(draft.pinned ? { pinned: true } : {}),
        };
      }
      if (draft.kind === "terminal") {
        if (seenTerminals.has(draft.key) || seenTerminals.size >= TERMINAL_TAB_LIMIT) continue;
        seenTerminals.add(draft.key);
        const title = typeof draft.title === "string" ? draft.title.replace(/[\u0000-\u001f]/g, "").slice(0, 80).trim() : "";
        const savedProgram = "program" in draft && typeof draft.program === "string" ? draft.program : "";
        draft = {
          kind: "terminal",
          key: draft.key,
          cwd: draft.cwd,
          title: title || "Terminal",
          shell: "",
          program: terminalProgram(savedProgram),
          exited: false,
          exitCode: null,
          hasCommand: false,
          pinned: draft.pinned,
        };
      }
      if (draft.kind === "agent" || draft.kind === "plan" || draft.kind === "skill") {
        const unique = tabIdentity(draft);
        if (seenUnique.has(unique)) continue;
        seenUnique.add(unique);
      }
      const id = `${tabIdentity(draft)}@${groupId}`;
      if (tabs[id]) continue;
      tabs[id] = { ...(draft as Tab), id, ...(draft.kind === "file" || draft.kind === "diff" ? { preview: false } : {}) } as Tab;
      if (position === raw.active) restoredActive = id;
      ids.push(id);
    }
    if (ids.length > 0 || index === 0) {
      const active = restoredActive ?? ids[0] ?? null;
      groups.push({ id: groupId, tabs: ids, active });
    }
  });
  if (groups.length === 0) groups.push({ id: FIRST_GROUP, tabs: [], active: null });
  const idSet = new Set(groups.map((group) => group.id));
  const tree = parseTree(saved?.tree, idSet) ?? chainRows(groups);
  const activeGroup =
    typeof saved?.activeGroup === "string" && idSet.has(saved.activeGroup)
      ? saved.activeGroup
      : groups[typeof saved?.activeGroup === "number" ? saved.activeGroup : 0]?.id ?? groups[0].id;
  const recent = Array.isArray(saved?.recent) ? saved.recent.filter((item): item is string => typeof item === "string").slice(0, RECENT_LIMIT) : [];
  const collapsed = collapseEmpty(groups, tree, activeGroup);
  return { tabs, groups: collapsed.groups, tree: collapsed.tree, activeGroup: collapsed.activeGroup, recent };
}

export function isExternalFile(project: string | null, path: string) {
  return !!project && isAbsolutePath(path) && editorPathForFile(project, path) === null;
}

// Apply the same rules to old layouts and new snapshots without closing live tabs.
function projectLayout(project: string, state: ReturnType<typeof restoreUncached>) {
  const closing = new Set<string>();
  for (const tab of Object.values(state.tabs)) {
    if (tab.kind === "apiChat" || (tab.kind === "file" && isExternalFile(project, tab.path))) closing.add(tab.id);
  }
  const recent = state.recent.filter(path => !isExternalFile(project, path));
  if (!closing.size) return recent.length === state.recent.length ? state : { ...state, recent };
  return { ...withoutTabs(state.tabs, state.groups, state.tree, state.activeGroup, closing), recent };
}

function restore(project: string, clone = false) {
  const saved = readState<Saved | null>(stateKey(project), null);
  let parsed = saved && typeof saved === "object" ? restoreCache.get(saved) : undefined;
  if (!parsed) {
    parsed = restoreUncached(saved);
    if (saved && typeof saved === "object") restoreCache.set(saved, parsed);
  }
  parsed = projectLayout(project, parsed);
  if (!clone) return parsed;
  return {
    tabs: { ...parsed.tabs },
    groups: parsed.groups.map((group) => ({ ...group, tabs: [...group.tabs] })),
    tree: parsed.tree,
    activeGroup: parsed.activeGroup,
    recent: [...parsed.recent],
  };
}

let persistTimer = 0;

function persist(state: Pick<EditorStore, "project" | "tabs" | "groups" | "tree" | "activeGroup" | "recent">) {
  if (!state.project) return;
  const layout = projectLayout(state.project, state);
  const saved: Saved = {
    groups: layout.groups.map((group) => {
      const tabs = group.tabs.map((id) => layout.tabs[id]).filter((tab): tab is Tab => Boolean(tab));
      const index = tabs.findIndex((tab) => tab.id === group.active);
      return { id: group.id, tabs: tabs.map(({ id: _id, ...rest }) => rest), active: Math.max(0, index) };
    }),
    tree: layout.tree,
    activeGroup: layout.activeGroup,
    recent: layout.recent,
  };
  writeState(stateKey(state.project), saved);
}

function schedulePersist() {
  if (persistTimer) window.clearTimeout(persistTimer);
  persistTimer = window.setTimeout(() => {
    persistTimer = 0;
    persist(useEditor.getState());
  }, 400);
}

function flushEditorState() {
  if (!persistTimer) return;
  window.clearTimeout(persistTimer);
  persistTimer = 0;
  persist(useEditor.getState());
}

beforeWorkspaceFlush(flushEditorState);

function newViewKey() {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return `v${[...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/** How many terminal tabs one window will keep open. The shell host allows more, shared with the bottom panel. */
const TERMINAL_TAB_LIMIT = 12;

function newTerminalKey() {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return `t${[...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

function validTerminalCwd(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 1024 && !/[\u0000-\u001f]/.test(value);
}

function terminalProgram(value: string | undefined) {
  return (value ?? "").replace(/[\u0000-\u001f]/g, "").trim().slice(0, 260);
}

/** Agent chats opened before a project was selected. They move into that first project. */
function unboundAgents(tabs: Record<string, Tab>) {
  const kept: AgentEditorTab[] = [];
  const seen = new Set<string>();
  for (const tab of Object.values(tabs)) {
    if (tab.kind !== "agent") continue;
    const key = tabIdentity(tab);
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(tab);
  }
  return kept;
}

// Single-document writes can notify their exact path. Bulk replacements
// (workspace switches and directory renames) compare all subscribed paths.
const documentWrites = new WeakMap<Record<string, DocState>, string>();

export const useEditor = create<EditorStore>((set, get) => {
  const commit = (patch: Partial<EditorStore>) => {
    set(patch);
    schedulePersist();
  };

  const groupOf = (tabId: string) => get().groups.find((group) => group.tabs.includes(tabId)) ?? null;

  const focusExisting = (tabId: string) => {
    const group = groupOf(tabId);
    if (!group) return;
    get().activate(tabId, group.id);
  };

  /** Adds or focuses a tab. A preview tab replaces the group's current preview tab. */
  const open = (draft: TabDraft, options: OpenOptions = {}) => {
    if (draft.kind === "agent") {
      const existing = agentTabFor(get().tabs, draft.agent, draft.session);
      if (existing) {
        focusExisting(existing.id);
        return existing.id;
      }
    }
    if (draft.kind === "plan") {
      const existing = Object.values(get().tabs).find((tab) => tab.kind === "plan" && tab.agent === draft.agent && tab.session === draft.session);
      if (existing) {
        focusExisting(existing.id);
        return existing.id;
      }
    }
    if (draft.kind === "skill") {
      const existing = skillTabFor(get().tabs, draft.root, draft.path);
      if (existing) {
        focusExisting(existing.id);
        return existing.id;
      }
    }
    const state = get();
    const groupId = options.group ?? state.activeGroup;
    const group = state.groups.find((item) => item.id === groupId) ?? state.groups[0];
    const id = `${tabIdentity(draft)}@${group.id}`;
    const tabs = { ...state.tabs };
    let ids = [...group.tabs];
    const existing = tabs[id];
    const wantsPreview = "preview" in draft && draft.preview === true;
    if (existing) {
      if ((existing.kind === "file" || existing.kind === "diff") && existing.preview && !wantsPreview) {
        tabs[id] = { ...existing, preview: false };
      } else if (existing.kind === "prs" && draft.kind === "prs") {
        tabs[id] = { ...existing, focus: draft.focus, nonce: existing.nonce + 1 };
      } else if (existing.kind === "stash" && draft.kind === "stash") {
        tabs[id] = { ...existing, path: draft.path, label: draft.label };
      } else if (existing.kind === "changes" && draft.kind === "changes") {
        tabs[id] = { ...existing, ...draft, target: draft.target, nonce: existing.nonce + 1 };
      } else if (existing.kind === "diff" && draft.kind === "diff") {
        tabs[id] = { ...existing, status: draft.status, previousPath: draft.previousPath };
      }
    } else {
      const previewId = wantsPreview
        ? ids.find((other) => {
            const tab = tabs[other];
            return (tab?.kind === "file" || tab?.kind === "diff") && tab.preview && !(tab.kind === "file" && state.docs[tab.path]?.dirty);
          })
        : undefined;
      tabs[id] = { ...(draft as Tab), id };
      if (previewId) {
        ids = ids.map((other) => (other === previewId ? id : other));
        delete tabs[previewId];
      } else {
        const pinnedCount = ids.filter((other) => tabs[other]?.pinned).length;
        const at =
          options.index !== undefined
            ? Math.max(pinnedCount, Math.min(options.index, ids.length))
            : Math.max(pinnedCount, group.active ? ids.indexOf(group.active) + 1 : ids.length);
        ids.splice(at, 0, id);
      }
    }
    const groups = state.groups.map((item) => (item.id === group.id ? { ...item, tabs: ids, active: options.background ? item.active : id } : item));
    let recent = state.recent;
    if (draft.kind === "file" && !isExternalFile(state.project, draft.path)) {
      recent = [draft.path, ...state.recent.filter((path) => path !== draft.path)].slice(0, RECENT_LIMIT);
    }
    const reveal =
      options.line && options.line > 0
        ? { tabId: id, line: options.line, column: options.column ?? 1, endColumn: options.endColumn, nonce: Date.now() + Math.random() }
        : state.reveal;
    commit({ tabs, groups, activeGroup: options.background ? state.activeGroup : group.id, recent, reveal });
    return id;
  };

  const relocate = (tabId: string, toGroup: string, index?: number) => {
    const state = get();
    const tab = state.tabs[tabId];
    const from = groupOf(tabId);
    const target = state.groups.find((group) => group.id === toGroup);
    if (!tab || !from || !target) return false;
    if (from.id === target.id) {
      const ids = from.tabs.filter((id) => id !== tabId);
      ids.splice(index ?? ids.length, 0, tabId);
      commit({ groups: state.groups.map((group) => (group.id === from.id ? { ...group, tabs: ids } : group)) });
      return true;
    }
    if (tab.kind === "terminal") handoffTerminalSession(tab.key, tab.key);
    const movedId = `${tabIdentity(tab)}@${target.id}`;
    moveViewState(state.project, tabId, movedId);
    const tabs = { ...state.tabs };
    delete tabs[tabId];
    tabs[movedId] = { ...tab, id: movedId };
    const groups = state.groups.map((group) => {
      if (group.id === from.id) {
        const remaining = group.tabs.filter((id) => id !== tabId);
        return { ...group, tabs: remaining, active: group.active === tabId ? (remaining[0] ?? null) : group.active };
      }
      if (group.id === target.id) {
        const ids = group.tabs.filter((id) => id !== movedId);
        ids.splice(index ?? ids.length, 0, movedId);
        return { ...group, tabs: ids, active: movedId };
      }
      return group;
    });
    const collapsed = collapseEmpty(groups, state.tree, target.id);
    commit({ tabs, ...collapsed });
    return true;
  };

  return {
    project: null,
    tabs: {},
    groups: blankGroups(),
    tree: blankTree(),
    activeGroup: FIRST_GROUP,
    docs: {},
    recent: [],
    reveal: null,
    cursor: null,
    savedRevision: 0,
    setProject: (project, initialDocs) => {
      const current = get();
      if (project === current.project) return;
      if (current.project) persist(current);
      // Files, agents, browser, and editor panes are saved with the project that had them open.
      const carried: Tab[] = Object.values(current.tabs).filter(tab => tab.kind === "apiChat");
      if (!current.project) carried.push(...unboundAgents(current.tabs));
      const activeKey = (() => {
        const active = activeTabOf(current);
        if (!current.project && (active?.kind === "agent" || active?.kind === "apiChat")) return tabIdentity(active);
        return null;
      })();
      if (!project) {
        if (carried.length === 0) {
          set({ project: null, tabs: {}, groups: blankGroups(), tree: blankTree(), activeGroup: FIRST_GROUP, docs: {}, recent: [], reveal: null, cursor: null });
          return;
        }
        const tabs: Record<string, Tab> = {};
        const ids: string[] = [];
        for (const tab of carried) {
          const id = `${tabIdentity(tab)}@${FIRST_GROUP}`;
          tabs[id] = { ...tab, id };
          ids.push(id);
        }
        const activeId = ids.find((id) => tabIdentity(tabs[id]) === activeKey) ?? ids[ids.length - 1];
        set({
          project: null,
          tabs,
          groups: [{ id: FIRST_GROUP, tabs: ids, active: activeId }],
          tree: blankTree(),
          activeGroup: FIRST_GROUP,
          docs: {},
          recent: [],
          reveal: null,
          cursor: null,
        });
        return;
      }
      const restored = restore(project, true);
      const present = new Set(Object.values(restored.tabs).map((tab) => tabIdentity(tab)));
      const group = restored.groups[0];
      let added = false;
      let focusId: string | null = null;
      for (const tab of carried) {
        const key = tabIdentity(tab);
        const existingId = present.has(key) ? Object.keys(restored.tabs).find((id) => tabIdentity(restored.tabs[id]) === key) : undefined;
        if (existingId) {
          if (key === activeKey) focusId = existingId;
          continue;
        }
        const id = `${key}@${group.id}`;
        restored.tabs[id] = { ...tab, id };
        group.tabs = [...group.tabs, id];
        added = true;
        if (key === activeKey) focusId = id;
      }
      if (focusId) {
        group.active = focusId;
        restored.activeGroup = group.id;
      }
      set({ project, ...restored, docs: initialDocs ? { ...initialDocs } : {}, reveal: null, cursor: null });
      if (added) persist(get());
    },
    openFile: (path, options = {}) => {
      const project = get().project;
      if (project && isAbsolutePath(path)) {
        path = editorPathForFile(project, path) ?? path;
        // Reuse one document when the picker and Explorer use different separators.
        if (isAbsolutePath(path)) {
          const existing = Object.values(get().tabs).find((tab): tab is FileTab => tab.kind === "file" && sameProject(tab.path, path));
          if (existing) path = existing.path;
        }
      }
      return open({ kind: "file", path, preview: options.preview ?? false }, options);
    },
    openChanges: (input, group) => open({ kind: "changes", ...input, nonce: 0 }, { group }),
    openDiff: (repo, file, options = {}) =>
      open({ kind: "diff", repo, path: file.path, previousPath: file.previousPath ?? null, status: file.status, preview: options.preview ?? true }, options),
    openGraph: (repo) => open({ kind: "graph", repo }),
    openPrs: (repo, focus) => open({ kind: "prs", repo, focus, nonce: 0 }),
    openStash: (repo, stashId, label, path) => open({ kind: "stash", repo, stashId, label, path }),
    settingsRequest: null,
    openSettings: (section) => set({ settingsRequest: { kind: "settings", section: section === "agent-providers" ? "agents" : section } }),
    openDocs: (section) => set({ settingsRequest: { kind: "docs", section } }),
    openShortcuts: () => set({ settingsRequest: { kind: "shortcuts" } }),
    modesRequest: null,
    openModes: (modeId) => set((state) => ({ modesRequest: { modeId, nonce: (state.modesRequest?.nonce ?? 0) + 1 } })),

    openSkillFile: (root, path) => open({ kind: "skill", root, path }),
    renameSkillFiles: (root, from, to, toRoot = root) => {
      const tabs = { ...get().tabs };
      let changed = false;
      for (const [id, tab] of Object.entries(tabs)) {
        if (tab.kind !== "skill" || tab.root !== root || !insidePath(tab.path, from)) continue;
        tabs[id] = { ...tab, root: toRoot, path: `${to}${tab.path.slice(from.length)}` };
        changed = true;
      }
      if (changed) commit({ tabs });
    },
    closeSkillFiles: (root, path) => {
      const ids = Object.values(get().tabs)
        .filter((tab) => tab.kind === "skill" && tab.root === root && insidePath(tab.path, path))
        .map((tab) => tab.id);
      if (ids.length > 0) get().closeTabs(ids);
    },
    selectSidekick(id, sidekickView) {
      const { tabs } = get();
      const tab = tabs[id];
      if (tab?.kind !== "view" || tab.tool !== "sidekick") return;
      set({ tabs: { ...tabs, [id]: { ...tab, sidekickView } } });
      schedulePersist();
    },
    openApiChat: (key, title, canClose, replaceKey, targetGroup) => {
      const state = get();
      const chats = Object.values(state.tabs).filter(tab => tab.kind === "apiChat");
      const existing = chats.find(tab => tab.key === key);
      if (existing) {
        focusExisting(existing.id);
        return existing.id;
      }
      const previous = replaceKey && chats.find(tab => tab.key === replaceKey);
      const group = previous && groupOf(previous.id);
      if (!previous || !group) return open({ kind: "apiChat", key, title, canClose }, targetGroup ? { group: targetGroup } : undefined);

      // A fresh session gets its own identity while keeping the tab's slot and pin.
      const next = { ...previous, key, title, canClose };
      const id = `${tabIdentity(next)}@${group.id}`;
      const tabs = { ...state.tabs, [id]: { ...next, id } };
      delete tabs[previous.id];
      commit({
        tabs,
        groups: state.groups.map(item => item === group
          ? { ...item, active: id, tabs: item.tabs.map(old => old === previous.id ? id : old) }
          : item),
        activeGroup: group.id,
      });
      return id;
    },
    openView: (tool, options) => {
      const state = get();
      const groupId = options?.group && state.groups.some((group) => group.id === options.group) ? options.group : state.activeGroup;
      const key = newViewKey();
      const id = open({ kind: "view", tool, key }, { group: groupId });
      if (options?.index !== undefined) get().moveTab(id, groupId, options.index);
      const placed = `${tabIdentity({ kind: "view", tool, key })}@${groupId}`;
      return get().tabs[placed] ? placed : id;
    },
    openPlan: (agent, session) => open({ kind: "plan", agent, session }),
    openAgent: (agent, session, options) => open({ kind: "agent", agent, session }, options),
    openBrowser: (url, options) => {
      const address = browserAddress(url);
      if (address === null) return "";
      const openCount = Object.values(get().tabs).filter((tab) => tab.kind === "browser").length;
      if (openCount >= BROWSER_TAB_LIMIT) return "";
      return open({ kind: "browser", key: newBrowserKey(), url: address, title: "" }, options);
    },
    setBrowser: (tabId, patch) => {
      const state = get();
      const tab = state.tabs[tabId];
      if (!tab || tab.kind !== "browser") return false;
      let url = tab.url;
      if (patch.url !== undefined) {
        const address = browserAddress(patch.url);
        if (address === null) return false;
        url = address;
      }
      const title = patch.title !== undefined ? patch.title.replace(/[\u0000-\u001f]/g, "").slice(0, 180).trim() : tab.title;
      const nextZoom = !("zoom" in patch) ? tab.zoom
        : patch.zoom === undefined ? undefined : clampBrowserZoom(patch.zoom);
      if (url === tab.url && title === tab.title && nextZoom === tab.zoom) return true;
      const next: BrowserEditorTab = { ...tab, url, title };
      if (nextZoom !== undefined) next.zoom = nextZoom;
      else delete next.zoom;
      commit({ tabs: { ...state.tabs, [tabId]: next } });
      return true;
    },
    openTerminal: (cwd, options) => {
      if (!validTerminalCwd(cwd)) return "";
      const directory = cwd.trim();
      const openTabs = Object.values(get().tabs).filter((tab) => tab.kind === "terminal");
      if (openTabs.length >= TERMINAL_TAB_LIMIT) return "";
      const base = terminalProgram(options?.title).slice(0, 80) || "Terminal";
      const used = new Set(openTabs.map((tab) => tab.title));
      let title = base;
      for (let index = 2; used.has(title); index += 1) title = `${base} ${index}`;
      const shell = options?.shellName !== undefined ? options.shellName.replace(/[\u0000-\u001f]/g, "").slice(0, 260) : "";
      const groupId = options?.group && get().groups.some((group) => group.id === options.group) ? options.group : get().activeGroup;
      const id = open(
        {
          kind: "terminal", key: newTerminalKey(), cwd: directory, title, shell, program: terminalProgram(options?.shell),
          exited: options?.exited ?? false, exitCode: options?.exitCode ?? null, hasCommand: options?.hasCommand ?? false,
        },
        { ...options, group: groupId },
      );
      if (options?.index !== undefined && id) {
        get().moveTab(id, groupId, options.index);
        const tab = get().tabs[id];
        if (tab) return tab.id;
      }
      return id;
    },
    restartTerminal: (tabId) => {
      const state = get();
      const tab = state.tabs[tabId];
      const group = groupOf(tabId);
      if (tab?.kind !== "terminal" || !group) return;
      const next = { ...tab, key: newTerminalKey(), shell: "", exited: false, exitCode: null, hasCommand: false, used: false };
      const id = `${tabIdentity(next)}@${group.id}`;
      const tabs = { ...state.tabs, [id]: { ...next, id } };
      delete tabs[tabId];
      commit({
        tabs,
        groups: state.groups.map((item) => item.id === group.id
          ? { ...item, tabs: item.tabs.map((key) => key === tabId ? id : key), active: item.active === tabId ? id : item.active }
          : item),
      });
    },
    setTerminal: (tabId, patch) => {
      const tab = get().tabs[tabId];
      if (!tab || tab.kind !== "terminal") return;
      const shell = patch.shell !== undefined ? patch.shell.replace(/[\u0000-\u001f]/g, "").slice(0, 260) : tab.shell;
      const exited = patch.exited ?? tab.exited;
      const exitCode = exited ? patch.exitCode ?? tab.exitCode : null;
      const used = patch.used ?? tab.used;
      if (shell === tab.shell && exited === tab.exited && exitCode === tab.exitCode && used === tab.used) return;
      commit({ tabs: { ...get().tabs, [tabId]: { ...tab, shell, exited, exitCode, used } } });
    },
    followQueuedProvider: (project, agent, name, nextAgent, nextName) => {
      // Follow the conversation in place, without activating a background tab.
      const live = get();
      const visible = live.project && sameProject(live.project, project);
      const state = visible ? live : restore(project, true);
      const tab = agentTabFor(state.tabs, agent, name);
      const group = tab && state.groups.find(g => g.tabs.includes(tab.id));
      if (!tab || !group) return;
      const id = `${tabIdentity({ kind: "agent", agent: nextAgent, session: nextName })}@${group.id}`;
      const tabs = { ...state.tabs, [id]: { ...tab, id, agent: nextAgent, session: nextName } };
      delete tabs[tab.id];
      const groups = state.groups.map(g => g !== group ? g : {
        ...g, tabs: g.tabs.map(old => old === tab.id ? id : old), active: g.active === tab.id ? id : g.active,
      });
      moveViewState(project, tab.id, id);
      if (visible) commit({ tabs, groups });
      else {
        persist({ project, tabs, groups, tree: state.tree, activeGroup: state.activeGroup, recent: state.recent });
        set({ savedRevision: live.savedRevision + 1 });
      }
    },
    retargetAgent: (tabId, agent, session) => {
      const state = get();
      const tab = state.tabs[tabId];
      const group = groupOf(tabId);
      if (!tab || tab.kind !== "agent" || !group) return;
      if (tab.agent === agent && tab.session === session) {
        commit({
          groups: state.groups.map((item) => (item.id === group.id ? { ...item, active: tabId } : item)),
          activeGroup: group.id,
        });
        return;
      }
      const elsewhere = agentTabFor(state.tabs, agent, session);
      if (elsewhere && elsewhere.id !== tabId) {
        const dest = state.groups.find((item) => item.tabs.includes(elsewhere.id));
        get().activate(elsewhere.id, dest?.id);
        get().closeTabs([tabId]);
        return;
      }
      const newId = `${tabIdentity({ kind: "agent", agent, session })}@${group.id}`;
      const tabs = { ...state.tabs };
      delete tabs[tabId];
      tabs[newId] = { ...tab, id: newId, agent, session };
      moveViewState(state.project, tabId, newId);
      commit({
        tabs,
        groups: state.groups.map((item) =>
          item.id === group.id
            ? { ...item, tabs: item.tabs.map((id) => (id === tabId ? newId : id)), active: item.active === tabId ? newId : item.active }
            : item,
        ),
        activeGroup: group.id,
      });
    },
    activate: (tabId, groupId) => {
      const state = get();
      const group = groupId ? state.groups.find((item) => item.id === groupId) : groupOf(tabId);
      if (!group || !group.tabs.includes(tabId)) return;
      if (group.active === tabId && state.activeGroup === group.id) return;
      beginInteraction("tab");
      const tab = state.tabs[tabId];
      let recent = state.recent;
      if (tab?.kind === "file" && recent[0] !== tab.path && !isExternalFile(state.project, tab.path)) {
        recent = [tab.path, ...recent.filter((path) => path !== tab.path)].slice(0, RECENT_LIMIT);
      }
      commit({
        groups: get().groups.map((item) => (item.id === group.id && item.active !== tabId ? { ...item, active: tabId } : item)),
        activeGroup: group.id,
        recent,
      });
    },
    focusGroup: (groupId) => {
      if (get().activeGroup !== groupId) commit({ activeGroup: groupId });
    },
    keepOpen: (tabId) => {
      const tab = get().tabs[tabId];
      if (tab && (tab.kind === "file" || tab.kind === "diff") && tab.preview) {
        commit({ tabs: { ...get().tabs, [tabId]: { ...tab, preview: false } } });
      }
    },
    pinTab: (tabId, pinned) => {
      const state = get();
      const tab = state.tabs[tabId];
      const group = groupOf(tabId);
      if (!tab || !group || Boolean(tab.pinned) === pinned) return;
      const next = { ...tab, pinned, ...(tab.kind === "file" || tab.kind === "diff" ? { preview: false } : {}) } as Tab;
      const tabs = { ...state.tabs, [tabId]: next };
      const others = group.tabs.filter((id) => id !== tabId);
      const pinnedCount = others.filter((id) => tabs[id]?.pinned).length;
      others.splice(pinnedCount, 0, tabId);
      commit({ tabs, groups: state.groups.map((item) => (item.id === group.id ? { ...item, tabs: others } : item)) });
    },
    closeTabs: (tabIds) => {
      for (const id of tabIds) dropViewState(get().project, id);
      const state = get();
      commit(withoutTabs(state.tabs, state.groups, state.tree, state.activeGroup, new Set(tabIds)));
      // Queue the closed layout before a reload can restore the previous tab list.
      if (state.project) void flushWorkspaceState();
    },
    dropSavedTabs: (projectPath, tabIds) => {
      if (tabIds.length === 0) return;
      const live = get();
      if (live.project && sameProject(live.project, projectPath)) {
        get().closeTabs(tabIds);
        return;
      }
      const restored = restore(projectPath, true);
      if (!tabIds.some((id) => restored.tabs[id])) return;
      const next = withoutTabs(restored.tabs, restored.groups, restored.tree, restored.activeGroup, new Set(tabIds));
      persist({ project: projectPath, ...next, recent: restored.recent });
      set({ savedRevision: get().savedRevision + 1 });
      void flushWorkspaceState();
    },
    moveTab: (tabId, toGroup, index) => {
      relocate(tabId, toGroup, index);
    },
    splitRight: () => {
      const state = get();
      const current = state.groups.find((group) => group.id === state.activeGroup) ?? state.groups[0];
      const activeTab = current.active ? state.tabs[current.active] : null;
      if (
        activeTab &&
        (activeTab.kind === "apiChat" ||
          activeTab.kind === "agent" ||
          activeTab.kind === "plan" ||
          activeTab.kind === "settings" ||
          activeTab.kind === "docs" ||
          activeTab.kind === "shortcuts" ||
          activeTab.kind === "browser" ||
          activeTab.kind === "terminal" ||
          activeTab.kind === "skill")
      ) {
        const alone = current.tabs.filter((id) => id !== activeTab.id).length === 0;
        if (alone || state.groups.length >= MAX_GROUPS) {
          const target = neighborGroup(state.tree, current.id);
          if (target && target !== current.id) get().moveTab(activeTab.id, target);
          return target === current.id ? null : target;
        }
        return get().splitWith(current.id, "right", activeTab.id);
      }
      if (state.groups.length >= MAX_GROUPS) {
        const target = neighborGroup(state.tree, current.id);
        if (!target || !activeTab) return target;
        const { id: _id, ...draft } = activeTab;
        open({ ...draft, ...(draft.kind === "file" || draft.kind === "diff" ? { preview: false } : {}) } as TabDraft, { group: target });
        return target;
      }
      const newId = nextGroupId(state.groups);
      if (!newId) return null;
      const tree = replaceGroup(state.tree, current.id, {
        kind: "split",
        id: nextSplitId(state.tree),
        orientation: "row",
        ratio: 0.5,
        first: { kind: "group", id: current.id },
        second: { kind: "group", id: newId },
      });
      set({ groups: [...state.groups, { id: newId, tabs: [], active: null }], tree });
      if (activeTab) {
        const { id: _id, ...draft } = activeTab;
        open({ ...draft, ...(draft.kind === "file" || draft.kind === "diff" ? { preview: false } : {}) } as TabDraft, { group: newId });
      } else {
        commit({ activeGroup: newId });
      }
      return newId;
    },
    splitWith: (groupId, direction, tabId) => {
      const state = get();
      if (state.groups.length >= MAX_GROUPS) return null;
      const tab = state.tabs[tabId];
      if (!tab || !collectGroupIds(state.tree).includes(groupId)) return null;
      const newId = nextGroupId(state.groups);
      if (!newId) return null;
      const placedFirst = direction === "left" || direction === "up";
      const orientation = direction === "left" || direction === "right" ? "row" : "column";
      const fresh: SplitNode = { kind: "group", id: newId };
      const current: SplitNode = { kind: "group", id: groupId };
      const tree = replaceGroup(state.tree, groupId, {
        kind: "split",
        id: nextSplitId(state.tree),
        orientation,
        ratio: 0.5,
        first: placedFirst ? fresh : current,
        second: placedFirst ? current : fresh,
      });
      const from = state.groups.find((group) => group.tabs.includes(tabId));
      const groups = [...state.groups, { id: newId, tabs: [], active: null }];
      set({ groups, tree });
      if (from?.id === groupId && from.tabs.length === 1 && (tab.kind === "file" || tab.kind === "diff" || tab.kind === "changes")) {
        const { id: _id, ...draft } = tab;
        open(draft.kind === "changes" ? draft : { ...draft, preview: false }, { group: newId });
        return newId;
      }
      relocate(tabId, newId);
      return get().groups.some((group) => group.id === newId) ? newId : (get().activeGroup ?? null);
    },
    setSplitRatio: (splitId, ratio, persistChange = true) => {
      const tree = updateRatio(get().tree, splitId, clampRatio(ratio));
      if (persistChange) commit({ tree });
      else set({ tree });
    },
    setDoc: (path, patch) => {
      const current = get().docs[path];
      if (current && (Object.keys(patch) as (keyof DocState)[]).every(key => Object.is(current[key], patch[key]))) return;
      const docs = { ...get().docs, [path]: { ...(current ?? emptyDoc(path)), ...patch } };
      documentWrites.set(docs, path);
      set({ docs });
    },
    dropDoc: (path) => {
      if (!get().docs[path]) return;
      const docs = { ...get().docs };
      delete docs[path];
      documentWrites.set(docs, path);
      set({ docs });
    },
    renamePath: (from, to) => {
      const state = get();
      const moved = (path: string) => {
        if (path === from) return to;
        if (path.startsWith(`${from}/`) || path.startsWith(`${from}\\`)) return to + path.slice(from.length);
        return null;
      };
      const tabs: Record<string, Tab> = {};
      const rename = new Map<string, string>();
      for (const [id, tab] of Object.entries(state.tabs)) {
        const next = tab.kind === "file" ? moved(tab.path) : null;
        if (tab.kind === "file" && next) {
          const group = id.slice(id.lastIndexOf("@") + 1);
          const newId = `${tabIdentity({ ...tab, path: next })}@${group}`;
          tabs[newId] = { ...tab, id: newId, path: next };
          rename.set(id, newId);
          moveViewState(state.project, id, newId);
        } else {
          tabs[id] = tab;
        }
      }
      const docs: Record<string, DocState> = {};
      for (const [path, doc] of Object.entries(state.docs)) {
        const next = moved(path);
        docs[next ?? path] = next ? { ...doc, path: next } : doc;
      }
      const groups = state.groups.map((group) => ({
        ...group,
        tabs: group.tabs.map((id) => rename.get(id) ?? id),
        active: group.active ? (rename.get(group.active) ?? group.active) : null,
      }));
      const recent = state.recent.map((path) => moved(path) ?? path);
      commit({ tabs, groups, docs, recent });
    },
    setCursor: (cursor) => {
      const current = get().cursor;
      if (!cursor || !current) {
        if (current === cursor) return;
        set({ cursor });
        return;
      }
      if (current.line === cursor.line && current.column === cursor.column && current.selected === cursor.selected) return;
      set({ cursor });
    },
    consumeReveal: (nonce) => {
      if (get().reveal?.nonce === nonce) set({ reveal: null });
    },
  };
});

export function closeProjectTerminals(project: string) {
  const path = projectKey(project);
  const owner = projectOwner(project);
  const panel = useTerminals.getState();
  for (const tab of panel.terminals) {
    // A linked project can move while its shells still have the original path.
    const linked = tab.projectId && tab.projectId !== tab.project;
    if (linked ? tab.projectId !== owner : tab.project !== path) continue;
    panel.remove(tab.key);
    closeTerminalSession(tab.key);
  }

  const state = useEditor.getState();
  const source = state.project && sameProject(state.project, project) ? state : restore(project, true);
  const terminals = Object.values(source.tabs).filter(tab => tab.kind === "terminal");
  state.dropSavedTabs(project, terminals.map(tab => tab.id));
  for (const tab of terminals) closeTerminalSession(tab.key);
}

/** Closes editor tabs that show these agent chats, including a project that is not open. */
export function closeAgentEditorTabs(projectPath: string, agent: string, sessions: string[]) {
  const names = new Set(sessions);
  if (names.size === 0) return;
  const state = useEditor.getState();
  const live = state.project !== null && sameProject(state.project, projectPath);
  const source = live ? state : restore(projectPath);
  const ids = Object.values(source.tabs)
    .filter((tab): tab is AgentEditorTab => tab.kind === "agent" && tab.agent === agent && names.has(tab.session))
    .map((tab) => tab.id);
  if (ids.length > 0) state.dropSavedTabs(projectPath, ids);
}

export function activeTabOf(state: Pick<EditorStore, "groups" | "activeGroup" | "tabs">) {
  const group = state.groups.find((item) => item.id === state.activeGroup) ?? state.groups[0];
  return group?.active ? (state.tabs[group.active] ?? null) : null;
}

export function useActiveTab() {
  return useEditor((state) => activeTabOf(state));
}

const subscribeDocument = resourceSubscriptions<DocState>(changed =>
  useEditor.subscribe((next, previous) => {
    if (next.docs !== previous.docs) changed(next.docs, previous.docs, documentWrites.get(next.docs));
  }),
);

export function useDocumentSlice<T>(path: string | null, select: (document: DocState | undefined) => T) {
  const subscribe = useCallback((notify: () => void) =>
    path === null ? () => {} : subscribeDocument(path, notify), [path]);
  return useSyncExternalStore(subscribe, () =>
    select(path === null ? undefined : useEditor.getState().docs[path]));
}

/** Paths of files with unsaved edits. */
export function dirtyPaths(docs: Record<string, DocState>) {
  return Object.values(docs)
    .filter((doc) => doc.dirty)
    .map((doc) => doc.path);
}
