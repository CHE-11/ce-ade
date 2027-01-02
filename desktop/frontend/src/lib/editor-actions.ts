import { create } from "zustand";
import { disposeDocument, revertDocument, saveDocument, type SaveOutcome } from "./monaco/documents";
import { useAgents } from "./stores/agents";
import { chatsToArchive } from "./editor-archive";
import { managedChat, prepareManagedClose } from "./orchestrator-lifecycle";
import { activeTabOf, closeAgentEditorTabs, dirtyPaths, useEditor, type Tab } from "./stores/editor";
import { useLayout } from "./stores/layout";
import { dismissToast, showToast } from "./stores/toasts";
import { fileName, sameProject } from "./paths";

export const NEW_FILE_EVENT = "ce-ade:new-file";
export const CLOSE_TAB_EVENT = "ce-ade:close-tab-request";
export const CLOSE_ARCHIVE_TAB_EVENT = "ce-ade:close-archive-tab-request";

/** Shows the Explorer with a name box for a new file or folder next to the selected row. */
export function requestNewFile(folder = false) {
  useLayout.getState().showTool("explorer");
  window.setTimeout(() => window.dispatchEvent(new CustomEvent(NEW_FILE_EVENT, { detail: { folder } })), 0);
}

export type UnsavedChoice = "save" | "discard" | "cancel";

type UnsavedPrompt = {
  paths: string[];
  /** What closing will do, such as "close this tab" or "switch projects". */
  action: string;
  resolve: (choice: UnsavedChoice) => void;
};

type ConflictPrompt = { path: string; resolve: (choice: "overwrite" | "reload" | "cancel") => void };

type PromptStore = {
  unsaved: UnsavedPrompt | null;
  conflict: ConflictPrompt | null;
  notice: string | null;
  setNotice: (notice: string | null) => void;
};

export const usePrompts = create<PromptStore>((set) => ({
  unsaved: null,
  conflict: null,
  notice: null,
  setNotice: (notice) => {
    set({ notice });
    if (!notice) {
      dismissToast("editor-notice");
      return;
    }
    showToast({
      id: "editor-notice",
      message: notice,
      tone: "error",
      duration: 6000,
      onClose: () => set({ notice: null }),
    });
  },
}));

export function askUnsaved(paths: string[], action: string) {
  return new Promise<UnsavedChoice>((resolve) => {
    usePrompts.setState({
      unsaved: {
        paths,
        action,
        resolve: (choice) => {
          usePrompts.setState({ unsaved: null });
          resolve(choice);
        },
      },
    });
  });
}

function askConflict(path: string) {
  return new Promise<"overwrite" | "reload" | "cancel">((resolve) => {
    usePrompts.setState({
      conflict: {
        path,
        resolve: (choice) => {
          usePrompts.setState({ conflict: null });
          resolve(choice);
        },
      },
    });
  });
}

function project() {
  return useEditor.getState().project;
}

/** Saves one file, asking what to do when it changed on disk since it was opened. */
export async function saveFile(path: string): Promise<SaveOutcome> {
  const root = project();
  if (!root) return "skipped";
  const outcome = await saveDocument(root, path);
  if (outcome !== "conflict") {
    if (outcome === "failed") {
      usePrompts.getState().setNotice(useEditor.getState().docs[path]?.error ?? `Could not save ${fileName(path)}.`);
    }
    return outcome;
  }
  const choice = await askConflict(path);
  if (choice === "overwrite") return saveDocument(root, path, true);
  if (choice === "reload") {
    await revertDocument(root, path);
    return "skipped";
  }
  return "conflict";
}

export async function saveActive() {
  const tab = activeTabOf(useEditor.getState());
  if (tab?.kind === "file") return saveFile(tab.path);
  if (tab?.kind === "diff") {
    const root = project();
    if (!root) return "skipped";
    const path = diffDocumentPath(tab, root);
    if (path) return saveFile(path);
  }
  return "skipped";
}

export async function saveAll() {
  for (const path of dirtyPaths(useEditor.getState().docs)) {
    const outcome = await saveFile(path);
    if (outcome === "conflict" || outcome === "failed") return false;
  }
  return true;
}

export async function revertActive() {
  const root = project();
  const tab = activeTabOf(useEditor.getState());
  if (root && tab?.kind === "file") await revertDocument(root, tab.path);
}

/** The project-relative document a diff tab edits, when the repository is inside the project. */
export function diffDocumentPath(tab: Extract<Tab, { kind: "diff" }>, root: string) {
  const repo = tab.repo.replaceAll("\\", "/").replace(/\/+$/, "");
  const base = root.replaceAll("\\", "/").replace(/\/+$/, "");
  if (repo.toLowerCase() === base.toLowerCase()) return tab.path;
  if (repo.toLowerCase().startsWith(`${base.toLowerCase()}/`)) return `${repo.slice(base.length + 1)}/${tab.path}`;
  return null;
}

function documentPathOf(tab: Tab | undefined, root: string) {
  if (!tab) return null;
  if (tab.kind === "file") return tab.path;
  if (tab.kind === "diff") return diffDocumentPath(tab, root);
  return null;
}

/** Close tabs only. Agent sessions stay in Projects until explicitly closed. */
export async function closeTabsGuarded(tabIds: string[]) {
  for (const id of tabIds) {
    const tab = useEditor.getState().tabs[id];
    if (tab?.kind === "apiChat" && tab.canClose && await tab.canClose() === false) return false;
  }
  const state = useEditor.getState();
  const root = state.project;
  if (!root) {
    state.closeTabs(tabIds);
    return true;
  }
  const closing = new Set(tabIds);
  const remaining = Object.values(state.tabs).filter((tab) => !closing.has(tab.id));
  const stillShown = new Set(remaining.map((tab) => documentPathOf(tab, root)).filter((path): path is string => Boolean(path)));
  const orphaned = [...new Set(tabIds.map((id) => documentPathOf(state.tabs[id], root)).filter((path): path is string => Boolean(path)))].filter(
    (path) => !stillShown.has(path),
  );
  const unsaved = orphaned.filter((path) => state.docs[path]?.dirty);
  if (unsaved.length > 0) {
    const choice = await askUnsaved(unsaved, tabIds.length === 1 ? "close this tab" : "close these tabs");
    if (choice === "cancel") return false;
    if (choice === "save") {
      for (const path of unsaved) {
        const outcome = await saveFile(path);
        if (outcome === "conflict" || outcome === "failed") return false;
      }
    }
  }
  useEditor.getState().closeTabs(tabIds);
  for (const path of orphaned) disposeDocument(root, path);
  return true;
}

/** Closes tabs saved for one project. The open project still asks about unsaved files. */
export async function closeProjectTabs(projectPath: string, tabs: Tab[]) {
  if (tabs.length === 0) return true;
  const state = useEditor.getState();
  if (state.project && sameProject(state.project, projectPath)) return closeTabsGuarded(tabs.map((tab) => tab.id));
  state.dropSavedTabs(projectPath, tabs.map((tab) => tab.id));
  return true;
}

/** Closes tabs and archives any agent chat sessions among them. */
export async function closeAndArchiveTabs(tabIds: string[]) {
  if (tabIds.length === 0) return true;
  const state = useEditor.getState();
  const root = state.project;
  const agentTargets = chatsToArchive(tabIds.map((id) => state.tabs[id]));
  if (root) {
    for (const [agent, names] of agentTargets) {
      const managed = [...names].filter(managedChat);
      if (!managed.length) continue;
      try {
        if (!await prepareManagedClose(root, agent, managed)) return false;
      } catch (error) {
        showToast({ tone: "error", title: "Could not archive chat", message: String(error) });
        return false;
      }
      const latest = useEditor.getState();
      if (latest.project !== root || tabIds.some(id => latest.tabs[id]?.id !== state.tabs[id]?.id)) return false;
    }
  }
  const closed = await closeTabsGuarded(tabIds);
  if (!closed) return false;
  if (root && agentTargets.size > 0) {
    const agents = useAgents.getState();
    for (const [agent, names] of agentTargets) {
      const list = [...names];
      closeAgentEditorTabs(root, agent, list);
      const result = await agents.closeChats(root, agent, list);
      if (result.error) {
        showToast({ tone: "error", title: "Could not archive chat", message: result.error });
      }
    }
  }
  return true;
}

export function closeAndArchiveActiveTab() {
  const state = useEditor.getState();
  const group = state.groups.find((item) => item.id === state.activeGroup);
  if (!group) return;
  window.dispatchEvent(new CustomEvent(CLOSE_ARCHIVE_TAB_EVENT, { detail: { groupId: group.id } }));
}

export function closeActiveTab() {
  const state = useEditor.getState();
  const group = state.groups.find((item) => item.id === state.activeGroup);
  if (!group) return;
  window.dispatchEvent(new CustomEvent(CLOSE_TAB_EVENT, { detail: { groupId: group.id } }));
}

export function closeAllTabs() {
  return closeTabsGuarded(Object.values(useEditor.getState().tabs).filter((tab) => !tab.pinned).map((tab) => tab.id));
}

export function closeSavedTabs() {
  const state = useEditor.getState();
  const root = state.project ?? "";
  const ids = Object.values(state.tabs)
    .filter((tab) => {
      if (tab.pinned) return false;
      const path = documentPathOf(tab, root);
      return !path || !state.docs[path]?.dirty;
    })
    .map((tab) => tab.id);
  return closeTabsGuarded(ids);
}

/** Before the project changes: save, discard, or stay. Returns false to stay. */
export async function confirmLeaveProject(action = "switch projects") {
  const unsaved = dirtyPaths(useEditor.getState().docs);
  if (unsaved.length === 0) return true;
  const choice = await askUnsaved(unsaved, action);
  if (choice === "cancel") return false;
  if (choice === "save") return saveAll();
  return true;
}

/** Cycles through tabs of the active group in order. */
export function cycleTab(step: 1 | -1) {
  const state = useEditor.getState();
  const group = state.groups.find((item) => item.id === state.activeGroup);
  if (!group || group.tabs.length === 0) return;
  const index = group.active ? group.tabs.indexOf(group.active) : 0;
  const next = group.tabs[(index + step + group.tabs.length) % group.tabs.length];
  state.activate(next, group.id);
  const nextTab = state.tabs[next];
  if (nextTab?.kind === "agent" && state.project && sameProject(useAgents.getState().project ?? "", state.project)) {
    useAgents.getState().select(nextTab.agent, nextTab.session);
  }
}
