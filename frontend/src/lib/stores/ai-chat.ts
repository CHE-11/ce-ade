import { create } from "zustand";
import type { AiChatAttachment, AiChatConversation, AiChatEvent, AiChatModel, AiChatSettings, AiChatStatus, AiChatSummary } from "../../../../types/git";
import { alertSuppressed, playAgentSound, sendAgentNotification } from "../agent-alerts";
import {
  aiChatCancel,
  aiChatDelete,
  aiChatList,
  aiChatLoad,
  aiChatMarkRead,
  aiChatModels,
  aiChatRename,
  aiChatSend,
  aiChatStatus,
  aiChatWatch,
  listenAiChatChanged,
  listenAiChatEvents,
} from "../chat-client";
import { chosenAiChatModel, hiddenAiChatModels } from "../ai-chat-models";
import { readState, writeState } from "../workspace-state";
import { useLayout, toolIsShowing } from "./layout";
import { useSettings } from "./settings";
import { isOnline, subscribeOnline } from "../use-online";

export function isLocalAiChat(settings: Pick<AiChatSettings, "provider" | "litellmBaseUrl">): boolean {
  if (settings.provider !== "litellm") return false;
  try {
    const url = new URL(settings.litellmBaseUrl);
    return url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "::1" || url.hostname === "[::1]";
  } catch {
    return false;
  }
}

type AiChatStore = {
  project: string;
  status: AiChatStatus | null;
  models: AiChatModel[];
  history: AiChatSummary[];
  conversation: AiChatConversation | null;
  draft: string;
  attachments: AiChatAttachment[];
  streaming: string;
  turnId: string | null;
  error: string | null;
  historyOpen: boolean;
  visible: boolean;
  visibleIds: Record<string, boolean>;
  setProject: (project: string | null) => void;
  setVisible: (id: string, visible: boolean) => void;
  setDraft: (draft: string) => void;
  setHistoryOpen: (open: boolean) => void;
  addAttachment: (attachment: AiChatAttachment) => void;
  removeAttachment: (path: string, selection: string | null) => void;
  refresh: () => Promise<void>;
  openConversation: (id: string) => Promise<void>;
  newConversation: () => void;
  send: () => Promise<void>;
  stop: () => Promise<void>;
  rename: (id: string, title: string) => Promise<void>;
  remove: (id: string) => Promise<void>;
  chooseModel: (model: string) => void;
};

function stateKey(project: string) {
  return `ai-chat:${project || "none"}`;
}

function clip(text: string, max: number) {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, max - 1).trimEnd()}…`;
}

async function alertTurn(kind: "done" | "failure" | "cancelled", title: string, detail: string, watching: boolean) {
  const alerts = useSettings.getState().aiChat.alerts;
  const rule = alerts[kind];
  if (rule.sound === "none" && !rule.notify) return;
  if (alertSuppressed(alerts.whenBackground, watching)) return;
  if (rule.sound !== "none") {
    try {
      playAgentSound(rule.sound);
    } catch {
      // The reply still finishes when audio is unavailable.
    }
  }
  if (rule.notify) await sendAgentNotification(clip(`AI Chat ${kind === "done" ? "finished" : kind === "cancelled" ? "was cancelled" : "failed"}`, 100), clip(detail || title, 180));
}

let started = false;

export function startAiChatPump() {
  if (started) return () => undefined;
  started = true;
  let stopEvents: (() => void) | undefined;
  let stopChanged: (() => void) | undefined;
  void aiChatWatch().catch(() => undefined);
  void listenAiChatEvents((event) => useAiChat.getState() && applyEvent(event)).then((stop) => {
    stopEvents = stop;
  });
  void listenAiChatChanged(() => {
    void useAiChat.getState().refresh();
  }).then((stop) => {
    stopChanged = stop;
  });
  void useAiChat.getState().refresh();
  const stopOnline = subscribeOnline((online) => {
    if (online) {
      void useAiChat.getState().refresh();
    }
  });
  return () => {
    started = false;
    stopOnline();
    stopEvents?.();
    stopChanged?.();
  };
}

let pendingDelta = "";
let pendingTurn: string | null = null;
let deltaFrame = 0;

function flushDelta() {
  deltaFrame = 0;
  if (!pendingDelta) return;
  const text = pendingDelta;
  const turnId = pendingTurn;
  pendingDelta = "";
  pendingTurn = null;
  const state = useAiChat.getState();
  if (turnId && state.turnId && state.turnId !== turnId) return;
  useAiChat.setState({ streaming: state.streaming + text, turnId: turnId ?? state.turnId });
}

function applyEvent(event: AiChatEvent) {
  const state = useAiChat.getState();
  if (state.turnId && event.turnId !== state.turnId) return;
  if (event.kind === "delta") {
    pendingDelta += event.text;
    pendingTurn = event.turnId;
    if (!deltaFrame) deltaFrame = window.requestAnimationFrame(flushDelta);
    return;
  }
  if (deltaFrame) {
    window.cancelAnimationFrame(deltaFrame);
    flushDelta();
  }
  const title = state.conversation?.title ?? "AI Chat";
  const watching = state.visible && aiChatIsShowing();
  useAiChat.setState({ streaming: "", turnId: null });
  void state.openConversation(event.conversationId).then(() => {
    if (watching) void aiChatMarkRead(event.conversationId).then(() => useAiChat.getState().refresh());
  });
  if (event.kind === "done") void alertTurn("done", title, event.text, watching);
  else if (event.kind === "cancelled") void alertTurn("cancelled", title, event.message ?? "", watching);
  else void alertTurn("failure", title, event.message ?? "The reply failed.", watching);
}

export function aiChatIsShowing() {
  const layout = useLayout.getState();
  return toolIsShowing(layout.left, "aichat") || toolIsShowing(layout.right, "aichat");
}

export function aiChatBadge() {
  const state = useAiChat.getState();
  const unread = state.history.filter((item) => item.unread).length;
  return { running: state.turnId ? 1 : 0, unread };
}

export const useAiChat = create<AiChatStore>((set, get) => ({
  project: "",
  status: null,
  models: [],
  history: [],
  conversation: null,
  draft: "",
  attachments: [],
  streaming: "",
  turnId: null,
  error: null,
  historyOpen: true,
  visible: false,
  visibleIds: {},
  setProject: (project) => {
    const next = project?.trim() ?? "";
    if (get().project === next) return;
    set({ project: next, conversation: null, draft: "", attachments: [], streaming: "", error: null });
    void get().refresh();
  },
  setVisible: (panelId, shown) => {
    const visibleIds = { ...get().visibleIds, [panelId]: shown };
    const visible = Object.values(visibleIds).some(Boolean);
    set({ visibleIds, visible });
    const id = get().conversation?.id;
    if (visible && id && get().conversation?.unread) {
      void aiChatMarkRead(id).then(() => get().refresh());
    }
  },
  setDraft: (draft) => set({ draft }),
  setHistoryOpen: (historyOpen) => set({ historyOpen }),
  addAttachment: (attachment) => {
    const attachments = get().attachments;
    if (attachments.some((item) => item.path === attachment.path && item.selection === attachment.selection)) return;
    set({ attachments: [...attachments, attachment] });
  },
  removeAttachment: (path, selection) => {
    set({ attachments: get().attachments.filter((item) => item.path !== path || item.selection !== selection) });
  },
  refresh: async () => {
    const project = get().project;
    try {
      const [status, history] = await Promise.all([aiChatStatus(), aiChatList(project)]);
      set({ status, history, error: null });
      if (status.configured && (isOnline() || isLocalAiChat(useSettings.getState().aiChat))) {
        const models = await aiChatModels().catch(() => [] as AiChatModel[]);
        set({ models });
      }
      const remembered = readState<string>(stateKey(project), "");
      if (!get().conversation && remembered) {
        await get().openConversation(remembered).catch(() => undefined);
      } else if (get().conversation) {
        const fresh = history.find((item) => item.id === get().conversation?.id);
        if (fresh && !get().turnId) await get().openConversation(fresh.id).catch(() => undefined);
      }
    } catch (caught) {
      set({ error: caught instanceof Error ? caught.message : String(caught) });
    }
  },
  openConversation: async (id) => {
    const conversation = await aiChatLoad(id);
    set({ conversation, draft: get().conversation?.id === id ? get().draft : "" });
    writeState(stateKey(get().project), id);
    if (get().visible) {
      await aiChatMarkRead(id).catch(() => undefined);
      set({
        conversation: { ...conversation, unread: false },
        history: get().history.map((item) => (item.id === id ? { ...item, unread: false } : item)),
      });
    }
  },
  newConversation: () => {
    set({ conversation: null, draft: "", attachments: [], streaming: "", error: null });
    writeState(stateKey(get().project), "");
  },
  send: async () => {
    const state = get();
    if (state.turnId) return;
    const text = state.draft.trim();
    if (!text && state.attachments.length === 0) return;
    const settings = useSettings.getState().aiChat;
    const model = chosenAiChatModel(state.models, hiddenAiChatModels(settings), settings.models[settings.provider] || "");
    set({ error: null, streaming: "" });
    try {
      const turn = await aiChatSend({
        conversationId: state.conversation?.id ?? "",
        project: state.project,
        text,
        model,
        attachments: state.attachments,
      });
      set({
        conversation: turn.conversation,
        draft: "",
        attachments: [],
        turnId: turn.turnId,
        streaming: "",
      });
      writeState(stateKey(state.project), turn.conversation.id);
      void get().refresh();
    } catch (caught) {
      set({ error: caught instanceof Error ? caught.message : String(caught) });
    }
  },
  stop: async () => {
    const turnId = get().turnId;
    if (!turnId) return;
    await aiChatCancel(turnId);
  },
  rename: async (id, title) => {
    const conversation = await aiChatRename(id, title);
    if (get().conversation?.id === id) set({ conversation });
    await get().refresh();
  },
  remove: async (id) => {
    await aiChatDelete(id);
    if (get().conversation?.id === id) get().newConversation();
    await get().refresh();
  },
  chooseModel: (model) => {
    const settings = useSettings.getState().aiChat;
    void useSettings.getState().saveAiChat({
      ...settings,
      models: { ...settings.models, [settings.provider]: model },
    });
  },
}));
