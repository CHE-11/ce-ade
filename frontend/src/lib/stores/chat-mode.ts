import type { AiChatSummary, ChatModeGroup, ChatModeState, ChatModeTab } from "../../../../types/git";

// Reserved by chat_mode::files for attachments outside named projects.
export const UNFILED = "00000000-0000-0000-0000-000000000000";
export type ChatRow = Pick<AiChatSummary, "id" | "project" | "title" | "updatedAt"> & { draft?: string };

export function chatRows(state: ChatModeState, history: Record<string, AiChatSummary[]>) {
  const rows: Record<string, ChatRow[]> = {};
  for (const [project, chats] of Object.entries(history)) {
    rows[project] = chats.map(chat => ({ ...chat, updatedAt: Math.max(chat.updatedAt, state.lastUsed?.[chat.id] ?? 0) }));
  }
  for (const tab of [...state.tabs, ...state.closedDrafts ?? []]) {
    if (!tab.draft && !tab.attachments.length) continue;
    const list = rows[tab.project] ??= [];
    const id = tab.id ?? "draft-" + tab.key;
    const saved = list.find(row => row.id === id);
    const draft = tab.draft || tab.attachments[0]?.path || "Draft";
    if (saved) {
      saved.draft = draft;
      saved.updatedAt = Math.max(saved.updatedAt, tab.editedAt ?? 0);
    } else {
      list.push({ id, project: tab.project, draft, title: tab.draftTitle || draft.trim().slice(0, 80) || "Draft",
        updatedAt: Math.max(tab.editedAt ?? 0, state.lastUsed?.[id] ?? 0) });
    }
  }
  for (const list of Object.values(rows)) list.sort((a, b) => b.updatedAt - a.updatedAt);
  return rows;
}

export const CHAT_TOOLS_WIDTH = { min: 280, default: 390, max: 720 };

export function blankTab(project: string): ChatModeTab {
  return { project, key: crypto.randomUUID(), draft: "", attachments: [] };
}

export function restoreTabs(projects: string[], saved?: ChatModeState | null): ChatModeState {
  const valid = (tab: ChatModeTab) => tab.project === UNFILED || projects.includes(tab.project);
  const tabs = (saved?.tabs ?? []).filter(valid);
  if (!tabs.length) tabs.push(blankTab(projects[0] ?? UNFILED));
  return {
    closedDrafts: (saved?.closedDrafts ?? []).filter(valid),
    lastUsed: saved?.lastUsed ?? {},
    appearance: saved?.appearance,
    tabs, active: tabs.find(t => t.key === saved?.active)?.key ?? tabs[0]?.key ?? "",
    sidebar: saved?.sidebar ?? 232, editor: saved?.editor ?? 420, collapsed: saved?.collapsed ?? [],
    collapsedGroups: saved?.collapsedGroups ?? {},
    toolsWidth: typeof saved?.toolsWidth === "number" && Number.isFinite(saved.toolsWidth)
      ? Math.round(Math.max(CHAT_TOOLS_WIDTH.min, Math.min(CHAT_TOOLS_WIDTH.max, saved.toolsWidth)))
      : CHAT_TOOLS_WIDTH.default,
  };
}

export function toggleChatGroup(state: ChatModeState, project: string, group: ChatModeGroup): ChatModeState {
  const collapsedGroups = { ...state.collapsedGroups };
  const groups = collapsedGroups[project] ?? [];
  const next = groups.includes(group) ? groups.filter(item => item !== group) : [...groups, group];
  if (next.length) collapsedGroups[project] = next;
  else delete collapsedGroups[project];
  return { ...state, collapsedGroups };
}

export function selectChat(state: ChatModeState, project: string, id?: string, fresh = false) {
  const matches = (t: ChatModeTab) => t.project === project && (!id || (t.id ?? "draft-" + t.key) === id);
  const old = !fresh && state.tabs.find(matches);
  const draft = id && state.closedDrafts?.find(matches);
  const tab = old || draft || { ...blankTab(project), id };
  return { ...state, tabs: old ? state.tabs : [...state.tabs, tab], active: tab.key,
    closedDrafts: draft ? state.closedDrafts?.filter(t => t.key !== draft.key) : state.closedDrafts,
    collapsed: state.collapsed.filter(p => p !== project) };
}

export function closeChat(state: ChatModeState, key: string, saveDraft = true) {
  const index = state.tabs.findIndex(t => t.key === key);
  if (index < 0) return state;
  const tabs = state.tabs.filter(t => t.key !== key);
  if (!tabs.length) tabs.push(blankTab(state.tabs[index].project));
  const tab = state.tabs[index];
  const closedDrafts = saveDraft && (tab.draft || tab.attachments.length)
    ? [...state.closedDrafts ?? [], tab] : state.closedDrafts;
  return { ...state, tabs, closedDrafts, active: key === state.active ? (tabs[index] ?? tabs[index - 1]).key : state.active };
}
