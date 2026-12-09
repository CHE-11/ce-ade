import { create } from "zustand";
import type { LineEnding, TextEncoding } from "../../../../types/workbench";
import { fileName, projectKey } from "../paths";
import { readState, writeState } from "../workspace-state";

/** Pinned tabs sit first in their group and survive Close Others, Close All, and Ctrl+W. */
type TabBase = { id: string; pinned?: boolean };
export type FileTab = TabBase & { kind: "file"; path: string; preview: boolean };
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
export type Tab = FileTab | DiffTab | GraphTab | PrsTab | StashTab;
type TabDraft = Tab extends infer T ? (T extends Tab ? Omit<T, "id"> : never) : never;

export type Group = { id: string; tabs: string[]; active: string | null };

export type DocStatus = "loading" | "ready" | "error" | "binary" | "tooLarge" | "image";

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

type OpenOptions = { preview?: boolean; group?: string; line?: number; column?: number; endColumn?: number; background?: boolean };

type EditorStore = {
  project: string | null;
  tabs: Record<string, Tab>;
  groups: Group[];
  activeGroup: string;
  docs: Record<string, DocState>;
  recent: string[];
  reveal: RevealRequest | null;
  cursor: CursorInfo | null;
  setProject: (project: string | null) => void;
  openFile: (path: string, options?: OpenOptions) => string;
  openDiff: (repo: string, file: { path: string; previousPath?: string | null; status: string }, options?: OpenOptions) => string;
  openGraph: (repo: string) => string;
  openPrs: (repo: string, focus: number | null) => string;
  openStash: (repo: string, stashId: string, label: string, path: string | null) => string;
  activate: (tabId: string, groupId?: string) => void;
  focusGroup: (groupId: string) => void;
  keepOpen: (tabId: string) => void;
  pinTab: (tabId: string, pinned: boolean) => void;
  closeTabs: (tabIds: string[]) => void;
  moveTab: (tabId: string, toGroup: string, index?: number) => void;
  splitRight: () => void;
  setDoc: (path: string, patch: Partial<DocState>) => void;
  dropDoc: (path: string) => void;
  renamePath: (from: string, to: string) => void;
  setCursor: (cursor: CursorInfo | null) => void;
  consumeReveal: (nonce: number) => void;
};

const FIRST_GROUP = "g1";
const SECOND_GROUP = "g2";
const RECENT_LIMIT = 60;

function stateKey(project: string) {
  return `editor:${projectKey(project)}`;
}

function tabKey(tab: TabDraft | Tab) {
  switch (tab.kind) {
    case "file":
      return `file:${tab.path}`;
    case "diff":
      return `diff:${projectKey(tab.repo)}:${tab.path}`;
    case "graph":
      return `graph:${projectKey(tab.repo)}`;
    case "prs":
      return `prs:${projectKey(tab.repo)}`;
    case "stash":
      return `stash:${projectKey(tab.repo)}:${tab.stashId}`;
  }
}

export function tabTitle(tab: Tab) {
  switch (tab.kind) {
    case "file":
      return fileName(tab.path);
    case "diff":
      return `${fileName(tab.path)} (changes)`;
    case "graph":
      return `Graph: ${fileName(tab.repo)}`;
    case "prs":
      return `Pull requests: ${fileName(tab.repo)}`;
    case "stash":
      return `Stash: ${tab.label}`;
  }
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

type Saved = {
  groups: { tabs: TabDraft[]; active: number }[];
  activeGroup: number;
  recent: string[];
};

function isSavedTab(value: unknown): value is TabDraft {
  if (!value || typeof value !== "object") return false;
  const tab = value as Record<string, unknown>;
  switch (tab.kind) {
    case "file":
      return typeof tab.path === "string";
    case "diff":
      return typeof tab.repo === "string" && typeof tab.path === "string";
    case "graph":
    case "prs":
      return typeof tab.repo === "string";
    case "stash":
      return typeof tab.repo === "string" && typeof tab.stashId === "string";
    default:
      return false;
  }
}

function restore(project: string) {
  const saved = readState<Saved | null>(stateKey(project), null);
  const tabs: Record<string, Tab> = {};
  const groups: Group[] = [];
  const rawGroups = Array.isArray(saved?.groups) ? saved.groups.slice(0, 2) : [];
  rawGroups.forEach((raw, index) => {
    const groupId = index === 0 ? FIRST_GROUP : SECOND_GROUP;
    const ids: string[] = [];
    for (const item of Array.isArray(raw.tabs) ? raw.tabs : []) {
      if (!isSavedTab(item)) continue;
      const id = `${tabKey(item)}@${groupId}`;
      if (tabs[id]) continue;
      tabs[id] = { ...(item as Tab), id, ...(item.kind === "file" || item.kind === "diff" ? { preview: false } : {}) } as Tab;
      ids.push(id);
    }
    if (ids.length > 0 || index === 0) {
      const active = ids[typeof raw.active === "number" ? raw.active : 0] ?? ids[0] ?? null;
      groups.push({ id: groupId, tabs: ids, active });
    }
  });
  if (groups.length === 0) {
    groups.push({ id: FIRST_GROUP, tabs: [], active: null });
  }
  const activeIndex = typeof saved?.activeGroup === "number" ? saved.activeGroup : 0;
  const recent = Array.isArray(saved?.recent) ? saved.recent.filter((item): item is string => typeof item === "string").slice(0, RECENT_LIMIT) : [];
  return { tabs, groups, activeGroup: groups[activeIndex]?.id ?? groups[0].id, recent };
}

function persist(state: Pick<EditorStore, "project" | "tabs" | "groups" | "activeGroup" | "recent">) {
  if (!state.project) return;
  const saved: Saved = {
    groups: state.groups.map((group) => ({
      tabs: group.tabs
        .map((id) => state.tabs[id])
        .filter((tab): tab is Tab => Boolean(tab))
        .map(({ id: _id, ...rest }) => rest),
      active: Math.max(0, group.active ? group.tabs.indexOf(group.active) : 0),
    })),
    activeGroup: Math.max(0, state.groups.findIndex((group) => group.id === state.activeGroup)),
    recent: state.recent,
  };
  writeState(stateKey(state.project), saved);
}

export const useEditor = create<EditorStore>((set, get) => {
  const commit = (patch: Partial<EditorStore>) => {
    set(patch);
    persist(get());
  };

  const groupOf = (tabId: string) => get().groups.find((group) => group.tabs.includes(tabId)) ?? null;

  /** Adds or focuses a tab. A preview tab replaces the group's current preview tab. */
  const open = (draft: TabDraft, options: OpenOptions = {}) => {
    const state = get();
    const groupId = options.group ?? state.activeGroup;
    const group = state.groups.find((item) => item.id === groupId) ?? state.groups[0];
    const id = `${tabKey(draft)}@${group.id}`;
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
        const at = Math.max(pinnedCount, group.active ? ids.indexOf(group.active) + 1 : ids.length);
        ids.splice(at, 0, id);
      }
    }
    const groups = state.groups.map((item) =>
      item.id === group.id ? { ...item, tabs: ids, active: options.background && item.active ? item.active : id } : item,
    );
    let recent = state.recent;
    if (draft.kind === "file") {
      recent = [draft.path, ...state.recent.filter((path) => path !== draft.path)].slice(0, RECENT_LIMIT);
    }
    const reveal =
      options.line && options.line > 0
        ? { tabId: id, line: options.line, column: options.column ?? 1, endColumn: options.endColumn, nonce: Date.now() + Math.random() }
        : state.reveal;
    commit({ tabs, groups, activeGroup: group.id, recent, reveal });
    return id;
  };

  return {
    project: null,
    tabs: {},
    groups: [{ id: FIRST_GROUP, tabs: [], active: null }],
    activeGroup: FIRST_GROUP,
    docs: {},
    recent: [],
    reveal: null,
    cursor: null,
    setProject: (project) => {
      if (project === get().project) return;
      if (!project) {
        set({ project: null, tabs: {}, groups: [{ id: FIRST_GROUP, tabs: [], active: null }], activeGroup: FIRST_GROUP, docs: {}, recent: [], reveal: null, cursor: null });
        return;
      }
      set({ project, ...restore(project), docs: {}, reveal: null, cursor: null });
    },
    openFile: (path, options = {}) => open({ kind: "file", path, preview: options.preview ?? false }, options),
    openDiff: (repo, file, options = {}) =>
      open(
        { kind: "diff", repo, path: file.path, previousPath: file.previousPath ?? null, status: file.status, preview: options.preview ?? true },
        options,
      ),
    openGraph: (repo) => open({ kind: "graph", repo }),
    openPrs: (repo, focus) => open({ kind: "prs", repo, focus, nonce: 0 }),
    openStash: (repo, stashId, label, path) => open({ kind: "stash", repo, stashId, label, path }),
    activate: (tabId, groupId) => {
      const group = groupId ? get().groups.find((item) => item.id === groupId) : groupOf(tabId);
      if (!group) return;
      const tab = get().tabs[tabId];
      let recent = get().recent;
      if (tab?.kind === "file") {
        recent = [tab.path, ...recent.filter((path) => path !== tab.path)].slice(0, RECENT_LIMIT);
      }
      commit({
        groups: get().groups.map((item) => (item.id === group.id ? { ...item, active: tabId } : item)),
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
      const closing = new Set(tabIds);
      const state = get();
      const tabs = { ...state.tabs };
      for (const id of closing) delete tabs[id];
      let groups = state.groups.map((group) => {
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
      if (groups.length > 1) {
        groups = groups.filter((group, index) => index === 0 || group.tabs.length > 0);
        if (groups[0].tabs.length === 0 && groups.length > 1) {
          groups = [{ ...groups[1], id: groups[0].id }];
          for (const id of groups[0].tabs) {
            const tab = tabs[id];
            if (!tab) continue;
            const moved = `${tabKey(tab)}@${groups[0].id}`;
            delete tabs[id];
            tabs[moved] = { ...tab, id: moved };
          }
          groups[0] = {
            ...groups[0],
            tabs: groups[0].tabs.map((id) => id.replace(/@g\d+$/, `@${groups[0].id}`)),
            active: groups[0].active ? groups[0].active.replace(/@g\d+$/, `@${groups[0].id}`) : null,
          };
        }
      }
      const activeGroup = groups.some((group) => group.id === state.activeGroup) ? state.activeGroup : groups[0].id;
      commit({ tabs, groups, activeGroup });
    },
    moveTab: (tabId, toGroup, index) => {
      const state = get();
      const tab = state.tabs[tabId];
      const from = groupOf(tabId);
      const target = state.groups.find((group) => group.id === toGroup);
      if (!tab || !from || !target) return;
      if (from.id === target.id) {
        const ids = from.tabs.filter((id) => id !== tabId);
        ids.splice(index ?? ids.length, 0, tabId);
        commit({ groups: state.groups.map((group) => (group.id === from.id ? { ...group, tabs: ids } : group)) });
        return;
      }
      const movedId = `${tabKey(tab)}@${target.id}`;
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
      set({ tabs, groups, activeGroup: target.id });
      get().closeTabs([]);
    },
    splitRight: () => {
      const state = get();
      const current = state.groups.find((group) => group.id === state.activeGroup) ?? state.groups[0];
      const activeTab = current.active ? state.tabs[current.active] : null;
      if (state.groups.length === 1) {
        const groups = [...state.groups, { id: SECOND_GROUP, tabs: [], active: null }];
        set({ groups });
      }
      const target = get().groups.find((group) => group.id !== current.id);
      if (!target) return;
      if (activeTab) {
        const { id: _id, ...draft } = activeTab;
        open({ ...draft, ...(draft.kind === "file" || draft.kind === "diff" ? { preview: false } : {}) } as TabDraft, { group: target.id });
      } else {
        commit({ activeGroup: target.id });
      }
    },
    setDoc: (path, patch) => {
      const current = get().docs[path] ?? emptyDoc(path);
      set({ docs: { ...get().docs, [path]: { ...current, ...patch } } });
    },
    dropDoc: (path) => {
      if (!get().docs[path]) return;
      const docs = { ...get().docs };
      delete docs[path];
      set({ docs });
    },
    renamePath: (from, to) => {
      const state = get();
      const moved = (path: string) => (path === from ? to : path.startsWith(`${from}/`) ? `${to}${path.slice(from.length)}` : null);
      const tabs: Record<string, Tab> = {};
      const rename = new Map<string, string>();
      for (const [id, tab] of Object.entries(state.tabs)) {
        const next = tab.kind === "file" ? moved(tab.path) : null;
        if (tab.kind === "file" && next) {
          const group = id.slice(id.lastIndexOf("@") + 1);
          const newId = `${tabKey({ ...tab, path: next })}@${group}`;
          tabs[newId] = { ...tab, id: newId, path: next };
          rename.set(id, newId);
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
    setCursor: (cursor) => set({ cursor }),
    consumeReveal: (nonce) => {
      if (get().reveal?.nonce === nonce) set({ reveal: null });
    },
  };
});

export function activeTabOf(state: Pick<EditorStore, "groups" | "activeGroup" | "tabs">) {
  const group = state.groups.find((item) => item.id === state.activeGroup) ?? state.groups[0];
  return group?.active ? (state.tabs[group.active] ?? null) : null;
}

export function useActiveTab() {
  return useEditor((state) => activeTabOf(state));
}

/** Paths of files with unsaved edits. */
export function dirtyPaths(docs: Record<string, DocState>) {
  return Object.values(docs)
    .filter((doc) => doc.dirty)
    .map((doc) => doc.path);
}
