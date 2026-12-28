import type { AiChatConversation, AiChatSummary, ChatModeState, ChatModeTab } from "../../../../types/git";
import type { createChatSession } from "./ai-chat";

// The native chat: namespace accepts inline, non-empty text only.
export function tabReference(key: string, title: string, text: string) {
  if (!text.trim()) throw new Error(`${title} has no text to attach.`);
  const selection = text.length > 80_000
    ? "[Earlier text omitted]\n" + text.slice(-79_970).replace(/^[\uDC00-\uDFFF]/, "")
    : text;
  return { path: `chat:tab-${key}/${title.replace(/[\\/]/g, " ").slice(0, 160)}`, folder: false, selection };
}

export function chatAttachment(chat: AiChatConversation) {
  const transcript = chat.messages
    .filter(message => message.role !== "error" && message.text.trim())
    .map(message => `${message.role}: ${message.text}`)
    .join("\n\n");
  if (!transcript) throw new Error("This chat has no saved messages to attach.");
  // Keep the latest exchanges within the native per-attachment limit.
  const selection = transcript.length > 80_000
    ? "[Earlier messages omitted]\n" + transcript.slice(-79_970).replace(/^[\uDC00-\uDFFF]/, "")
    : transcript;
  return { path: `chat:${chat.id}/Chat · ${chat.title.replace(/[\\/]/g, " ")}`, folder: false, selection };
}

// Reserved by chat_mode::files for attachments outside named projects.
export const UNFILED = "00000000-0000-0000-0000-000000000000";
export type ChatRow = Pick<AiChatSummary, "id" | "project" | "title" | "updatedAt"> & { draft?: string; model?: string };

export function chatRows(state: ChatModeState, history: Record<string, AiChatSummary[]>) {
  const rows: Record<string, ChatRow[]> = {};
  for (const [project, chats] of Object.entries(history)) {
    rows[project] = chats.map(chat => ({ ...chat }));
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
        updatedAt: tab.editedAt ?? 0 });
    }
  }
  return Object.values(rows).flat().sort((a, b) => b.updatedAt - a.updatedAt);
}

export const CHAT_TOOLS_WIDTH = { min: 280, default: 390, max: 720 };

export function blankTab(project: string): ChatModeTab {
  return { project, key: crypto.randomUUID(), draft: "", attachments: [] };
}

export function reorderChatTabs<T extends ChatModeState>(state: T, order: string[]): T {
  const rank = new Map(order.map((key, index) => [key, index]));
  const tabs = [...state.tabs].sort((a, b) => (rank.get(a.key) ?? order.length) - (rank.get(b.key) ?? order.length));
  return tabs.every((tab, i) => tab === state.tabs[i]) ? state : { ...state, tabs };
}

export function openBlankChat<T extends ChatModeState>(
  state: T, project: string, sessions: ReadonlyMap<string, ReturnType<typeof createChatSession>>,
) {
  const blank = state.tabs.find(tab => {
    if (tab.project !== project || tab.id || tab.draftTitle || tab.draft || tab.attachments.length) return false;
    // Restored tabs may be unmounted. Local tabs keep the draft only in the live store.
    const chat = sessions.get(tab.key)?.useAiChat.getState();
    const options = chat?.tabOptions ?? tab.options;
    if (options && (options.model !== undefined || options.thinking !== undefined || options.fast !== undefined || options.arena)) return false;
    return !chat || (chat.phase === "idle" && !chat.conversation && !chat.openingId && !chat.turnId &&
      !chat.draft && !chat.sendingDraft && !chat.attachments.length && !chat.importing && !chat.rewinding &&
      !chat.streaming && !chat.reasoning && !chat.fileEdits.length && !chat.error);
  });
  const tab = blank ?? blankTab(project);
  return { ...state, tabs: [...state.tabs.filter(t => t !== blank), tab], active: tab.key };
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
  if (!tabs.length) tabs.push(blankTab(UNFILED));
  const tab = state.tabs[index];
  const closedDrafts = saveDraft && (tab.draft || tab.attachments.length)
    ? [...state.closedDrafts ?? [], tab] : state.closedDrafts;
  return { ...state, tabs, closedDrafts, active: key === state.active ? (tabs[index] ?? tabs[index - 1]).key : state.active };
}
