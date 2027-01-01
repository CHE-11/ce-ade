import { gatewayFast } from "../fast-mode";
import { create } from "zustand";
import type { AiChatAttachment, AiChatConversation, AiChatEvent, AiChatModel, AiChatPrepared, AiChatStatus, AiChatSummary, ChatFileEdit, ChatTabOptions } from "../../../../types/git";
import { alertSuppressed, playAgentSound, sendAgentNotification } from "../agent-alerts";
import { gatewayErrorText, isAbort, listGatewayModels, streamGatewayReply } from "../ai-chat-gateway";
import {
  aiChatCancel,
  aiChatComplete,
  aiChatDelete,
  aiChatList,
  aiChatLoad,
  aiChatMarkRead,
  aiChatRename,
  aiChatSave,
  aiChatSend,
  aiChatStatus,
  listenAiChatEvents,
} from "../chat-client";
import { ownsTurn, proposedText } from "../standalone-context";
import { useFiles, updateFile, standaloneAttachments } from "../standalone";
import { attachmentsForChatSend } from "../ai-chat-mentions";
import { parseChatFileEdits } from "../chat-file-edits";
import { modelIgnore, rejectsImages } from "../agent-models";
import { chatHasImages, chatTabSelection } from "../ai-chat-models";
import { readState, writeState } from "../workspace-state";
import { useSettings } from "./settings";
import { isOnline } from "../use-online";

export type AiChatPhase = "idle" | "preparing" | "waiting" | "thinking" | "streaming" | "stopping";

type AiChatStore = {
  project: string;
  status: AiChatStatus | null;
  models: AiChatModel[];
  tabOptions: ChatTabOptions;
  modelsLoading: boolean;
  history: AiChatSummary[];
  historyLoading: boolean;
  openingId: string | null;
  conversation: AiChatConversation | null;
  draft: string;
  importing: number;
  /** Bumps when the draft is replaced from outside the composer, such as a new chat. */
  draftNonce: number;
  /** Draft text that the in-flight send is submitting. The composer clears only if it still shows this. */
  sendingDraft: string | null;
  attachments: AiChatAttachment[];
  editFiles: boolean;
  fileEdits: ChatFileEdit[];
  streaming: string;
  reasoning: string;
  phase: AiChatPhase;
  replyOutcome: Exclude<AiChatEvent["kind"], "delta"> | null;
  startedAt: number | null;
  turnId: string | null;
  turnConversationId: string | null;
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
  clearError: () => void;
  refresh: (historyOnly?: boolean) => Promise<void>;
  reloadModels: () => Promise<void>;
  openConversation: (id: string) => Promise<void>;
  newConversation: () => void;
  send: (options?: { askOnly?: boolean }) => Promise<void>;
  sendText: (text: string) => Promise<void>;
  rewinding: boolean;
  rewind: (id: string, mode: "edit" | "revert") => Promise<boolean>;
  retryLast: () => Promise<void>;
  stop: () => Promise<void>;
  rename: (id: string, title: string) => Promise<void>;
  remove: (id: string) => Promise<void>;
  chooseModel: (model: string, thinking?: string) => void;
  chooseFast: (fast: boolean, base?: string) => void;
  chooseThinking: (thinking: string) => void;
};

const HISTORY_OPEN_KEY = "ce-ade.ai-chat-history-open";

function readHistoryOpen() {
  try {
    const raw = localStorage.getItem(HISTORY_OPEN_KEY);
    if (raw === "0") return false;
    if (raw === "1") return true;
  } catch {
    // Private mode or a blocked storage API leaves history open.
  }
  return true;
}

function storeHistoryOpen(open: boolean) {
  try {
    localStorage.setItem(HISTORY_OPEN_KEY, open ? "1" : "0");
  } catch {
    // Ignore quota and private-mode failures; the toggle still applies for this session.
  }
}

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

// One native event listener. Only the store owning a turn receives its reply.
const scopedTurns = new Map<string, (event: AiChatEvent) => void>();

export function createChatSession(chatFolder?: string, isolated = false, openDraft?: (name: string) => string | undefined) {
  const scoped = Boolean(chatFolder) || isolated;
let started = false;
let historyRequest = 0;
let activeAbort: AbortController | null = null;
let pendingText = "";
let pendingReason = "";
let streamFrame = 0;
let revealMounts = 0;
let revealMounted = false;
let revealCaughtUp = true;
let revealShown = 0;
let revealWait: (() => void) | null = null;

function setStreamRevealMounted(mounted: boolean) {
  revealMounts = Math.max(0, revealMounts + (mounted ? 1 : -1));
  revealMounted = revealMounts > 0;
  if (revealMounts === 0) {
    revealCaughtUp = true;
    if (revealWait) {
      const done = revealWait;
      revealWait = null;
      done();
    }
  }
}

function reportStreamReveal(caughtUp: boolean, shown = 0) {
  revealShown = shown;
  revealCaughtUp = caughtUp && shown >= useAiChat.getState().streaming.length;
  if (revealCaughtUp && revealWait) {
    const done = revealWait;
    revealWait = null;
    done();
  }
}

function flushStream() {
  streamFrame = 0;
  const text = pendingText;
  const reason = pendingReason;
  pendingText = "";
  pendingReason = "";
  if (!text && !reason) return;
  const state = useAiChat.getState();
  if (state.phase === "idle" && !state.turnId) return;
  useAiChat.setState({
    streaming: state.streaming + text,
    reasoning: state.reasoning + reason,
    phase: state.phase === "stopping" ? "stopping" : text || state.streaming ? "streaming" : "thinking",
  });
}

function queueStream(kind: "text" | "reason", delta: string) {
  if (kind === "text") pendingText += delta;
  else pendingReason += delta;
  if (!streamFrame) streamFrame = window.requestAnimationFrame(flushStream);
}

function flushStreamNow() {
  if (streamFrame) {
    window.cancelAnimationFrame(streamFrame);
    flushStream();
  } else if (pendingText || pendingReason) {
    flushStream();
  }
}

function waitForReveal() {
  flushStreamNow();
  const target = useAiChat.getState().streaming.length;
  if (!revealMounted || target === 0 || (revealCaughtUp && revealShown >= target)) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = window.setTimeout(() => {
      revealWait = null;
      resolve();
    }, 6000);
    revealWait = () => {
      window.clearTimeout(timer);
      resolve();
    };
  });
}

function clearStreamQueue() {
  if (streamFrame) window.cancelAnimationFrame(streamFrame);
  streamFrame = 0;
  pendingText = "";
  pendingReason = "";
  revealCaughtUp = true;
  if (revealWait) {
    const done = revealWait;
    revealWait = null;
    done();
  }
}

function startAiChatPump() {
  if (started) return () => undefined;
  started = true;
  let disposed = false;
  const stops: (() => void)[] = [];
  const subscribe = (pending: Promise<() => void>) => {
    void pending.then(stop => {
      if (disposed) stop();
      else stops.push(stop);
    }).catch(error => {
      if (!disposed) console.error("AI Chat listener registration failed", error);
    });
  };
  subscribe(listenAiChatEvents(event => {
    if (!disposed) (scopedTurns.get(event.turnId) ?? applyEvent)(event);
  }));
  return () => {
    if (disposed) return;
    disposed = true;
    started = false;
    for (const stop of stops) stop();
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
  if (turnId && !ownsTurn(state.turnId, turnId)) return;
  useAiChat.setState({ streaming: state.streaming + text, turnId: turnId ?? state.turnId });
}

function applyEvent(event: AiChatEvent) {
  const state = useAiChat.getState();
  if (!ownsTurn(state.turnId, event.turnId)) return;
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
  scopedTurns.delete(event.turnId);
  flushStreamNow();
  clearStreamQueue();
  const title = state.conversation?.title ?? "AI Chat";
  const watching = state.visible;
  const viewing = state.conversation?.id === event.conversationId;
  useAiChat.setState({ streaming: "", reasoning: "", turnId: null, turnConversationId: null, phase: "idle", startedAt: null,
    replyOutcome: viewing ? event.kind : null,
    ...(scoped && viewing && state.conversation ? { conversation: { ...state.conversation, unread: !watching } } : {}),
  });
  if (viewing) {
    void state.openConversation(event.conversationId).then(() => {
      if (watching) void aiChatMarkRead(event.conversationId, chatFolder).then(() => useAiChat.getState().refresh());
    });
  } else {
    void state.refresh();
  }
  if (scoped) return;
  if (event.kind === "done") void alertTurn("done", title, event.text, watching);
  else if (event.kind === "cancelled") void alertTurn("cancelled", title, event.message ?? "", watching);
  else void alertTurn("failure", title, event.message ?? "The reply failed.", watching);
}

const useAiChat = create<AiChatStore>((set, get) => ({
  project: "",
  status: null,
  models: [],
  tabOptions: {},
  modelsLoading: false,
  history: [],
  historyLoading: false,
  openingId: null,
  conversation: null,
  draft: "",
  importing: 0,
  draftNonce: 0,
  sendingDraft: null,
  attachments: [],
  editFiles: false,
  fileEdits: [],
  streaming: "",
  reasoning: "",
  phase: "idle",
  replyOutcome: null,
  startedAt: null,
  turnId: null,
  turnConversationId: null,
  error: null,
  historyOpen: !scoped && readHistoryOpen(),
  rewinding: false,
  visible: false,
  visibleIds: {},
  setProject: (project) => {
    const next = project?.trim() ?? "";
    if (get().project === next) return;
    if (get().phase !== "idle" || get().turnId) {
      activeAbort?.abort();
      const turnId = get().turnId;
      if (turnId) void aiChatCancel(turnId).catch(() => undefined);
    }
    clearStreamQueue();
    set({ project: next, history: [], openingId: null, sendingDraft: "", conversation: null, replyOutcome: null, draft: "", draftNonce: get().draftNonce + 1, attachments: [], fileEdits: [], streaming: "", reasoning: "", phase: "idle", startedAt: null, turnId: null, turnConversationId: null, error: null });
    void get().refresh();
  },
  setVisible: (panelId, shown) => {
    const visibleIds = { ...get().visibleIds };
    if (shown) visibleIds[panelId] = true;
    else delete visibleIds[panelId];
    const visible = Object.values(visibleIds).some(Boolean);
    set({ visibleIds, visible });
    const conversation = get().conversation;
    if (visible && conversation?.unread) {
      if (scoped) set({ conversation: { ...conversation, unread: false } });
      void aiChatMarkRead(conversation.id, chatFolder).then(() => get().refresh()).catch(() => undefined);
    }
  },
  setDraft: (draft) => set({ draft }),
  setHistoryOpen: (historyOpen) => {
    storeHistoryOpen(historyOpen);
    set({ historyOpen });
  },
  addAttachment: (attachment) => {
    const attachments = get().attachments;
    if (attachments.some((item) => item.path === attachment.path && item.selection === attachment.selection)) return;
    set({ attachments: [...attachments, attachment] });
  },
  removeAttachment: (path, selection) => {
    set({ attachments: get().attachments.filter((item) => item.path !== path || item.selection !== selection) });
  },
  clearError: () => set({ error: null }),
  refresh: async (historyOnly = false) => {
    const request = ++historyRequest;
    const project = get().project;
    const folder = useSettings.getState().settings?.settingsFolder;
    set({ historyLoading: get().history.length === 0 });
    try {
      const [status, history] = await Promise.all([historyOnly && get().status ? get().status! : aiChatStatus(), aiChatList(project, chatFolder)]);
      if (request !== historyRequest || get().project !== project || folder !== useSettings.getState().settings?.settingsFolder) return;
      set({ status, history, historyLoading: false });
      const current = get();
      if (!scoped && !current.openingId && !current.turnId && current.phase === "idle" && !current.rewinding) {
        const selected = current.conversation;
        if (selected) {
          const fresh = history.find(item => item.id === selected.id);
          if (!fresh) set({ conversation: null });
          else if (fresh.revision !== selected.revision || fresh.updatedAt !== selected.updatedAt || fresh.title !== selected.title || fresh.unread) {
            const next = await aiChatLoad(selected.id, chatFolder);
            const latest = get();
            if (request !== historyRequest || latest.project !== project || latest.conversation !== selected ||
                latest.openingId || latest.turnId || latest.phase !== "idle" || latest.rewinding ||
                folder !== useSettings.getState().settings?.settingsFolder || next.project !== fresh.project) return;
            set({ conversation: next });
            if (latest.visible && fresh.unread) void aiChatMarkRead(next.id, chatFolder).catch(() => undefined);
          }
        } else if (!current.draft && !current.attachments.length) {
          const remembered = readState<string>(stateKey(project), "");
          if (remembered && history.some(entry => entry.id === remembered)) await current.openConversation(remembered);
        }
      }
      if (historyOnly || request !== historyRequest) return;
      const vercelReady = status.keys.find((item) => item.provider === "vercel")?.configured === true;
      if (vercelReady && isOnline()) {
        set({ modelsLoading: get().models.length === 0 });
        try {
          const models = await listGatewayModels();
          if (get().project !== project || folder !== useSettings.getState().settings?.settingsFolder) return;
          set({ models, modelsLoading: false });
        } catch {
          if (get().project !== project || folder !== useSettings.getState().settings?.settingsFolder) return;
          set({ modelsLoading: false });
        }
      } else {
        set({ modelsLoading: false });
      }
    } catch (caught) {
      if (request !== historyRequest || get().project !== project || folder !== useSettings.getState().settings?.settingsFolder) return;
      set({ historyLoading: false, modelsLoading: false, error: caught instanceof Error ? caught.message : String(caught) });
    }
  },
  reloadModels: async () => {
    if (!isOnline()) return;
    const project = get().project;
    const folder = useSettings.getState().settings?.settingsFolder;
    set({ modelsLoading: true });
    try {
      const models = await listGatewayModels();
      if (get().project !== project || folder !== useSettings.getState().settings?.settingsFolder) return;
      set({ models, modelsLoading: false });
    } catch (caught) {
      if (get().project !== project || folder !== useSettings.getState().settings?.settingsFolder) return;
      set({ modelsLoading: false, error: gatewayErrorText(caught) });
    }
  },
  openConversation: async (id) => {
    const project = get().project;
    set({ openingId: id });
    try {
      const conversation = await aiChatLoad(id, chatFolder);
      if (get().project !== project || get().openingId !== id) return;
      if (scoped && conversation.project !== project) throw new Error("Conversation belongs to a different project.");
      const current = get().conversation;
      const keepDraft = !!chatFolder || current?.id === id;
      // Transcripts omit the device-local read marker. Keep the tab's decision through the reply reload.
      if (scoped && current?.id === id) conversation.unread = current.unread;
      set({
        conversation,
        openingId: null,
        ...(get().conversation?.id === id ? {} : { fileEdits: [], replyOutcome: null }),
        draft: keepDraft ? get().draft : "",
        ...(keepDraft ? {} : { attachments: [], draftNonce: get().draftNonce + 1 }),
        error: null,
      });
      if (!scoped) writeState(stateKey(get().project), id);
      if (get().visible && (!chatFolder || current?.id !== id)) {
        await aiChatMarkRead(id, chatFolder).catch(() => undefined);
        if (get().project !== project || get().conversation !== conversation) return;
        set({
          conversation: { ...conversation, unread: false },
          history: get().history.map((item) => (item.id === id ? { ...item, unread: false } : item)),
        });
      }
    } catch (caught) {
      if (get().project !== project) return;
      set({ openingId: null, error: caught instanceof Error ? caught.message : String(caught) });
    }
  },
  newConversation: () => {
    const running = get().phase !== "idle" || Boolean(get().turnId);
    set({
      conversation: null,
      replyOutcome: null,
      draft: "",
      draftNonce: get().draftNonce + 1,
      attachments: [],
      fileEdits: [],
      error: null,
      ...(running ? {} : { streaming: "", reasoning: "" }),
    });
    if (!scoped) writeState(stateKey(get().project), "");
  },
  send: async ({ askOnly = false } = {}) => {
    const state = get();
    if (state.importing || state.openingId || state.rewinding || state.turnId || state.phase !== "idle") return;
    const text = state.draft.trim();
    if (!text && state.attachments.length === 0) return;
    const editFiles = !askOnly && Boolean(chatFolder) && state.editFiles;
    const submitted = state.draft;
    set({ sendingDraft: submitted, fileEdits: [], replyOutcome: null });
    const settings = useSettings.getState().aiChat;
    const { model, thinking, fast } = chatTabSelection(settings, state.models, state.tabOptions,
      scoped ? state.conversation?.model : undefined, modelIgnore(settings.modelIgnore, "vercel", state.models));
    const mode = fast ? gatewayFast(model, state.models) : undefined;
    const originId = state.conversation?.id ?? "";
    clearStreamQueue();
    set({ error: null, streaming: "", reasoning: "", phase: "preparing", startedAt: Date.now(), turnConversationId: originId });
    const abort = new AbortController();
    activeAbort = abort;
    let prepared: AiChatPrepared | null = null;
    const stillOnOrigin = () => get().project === state.project && (get().conversation?.id ?? "") === originId;
    let attachments = state.attachments;
    try {
      if (!model && settings.modelIgnore?.trim()) throw new Error("Choose a model or update Model Ignore in AI Chat settings.");
      attachments = state.project.startsWith("standalone:")
        ? await standaloneAttachments(state.project, state.attachments)
        : await attachmentsForChatSend(state.draft, state.project, state.attachments, !!chatFolder);
      if (chatHasImages(attachments) && rejectsImages(model, get().models)) {
        throw new Error(`Images not accepted by ${model}. Remove images or switch models.`);
      }
      if (chatFolder) {
        attachments = attachments.map(item => {
          if (!item.path.startsWith("files/")) return item;
          return { ...item, selection: openDraft?.(item.path.slice(6)) ?? null };
        });
      }
      if (get().project !== state.project || activeAbort !== abort) return;
    } catch (caught) {
      if (get().project !== state.project || activeAbort !== abort) return;
      set({ error: caught instanceof Error ? caught.message : String(caught), phase: "idle", startedAt: null, streaming: "", reasoning: "", turnConversationId: null });
      if (activeAbort === abort) activeAbort = null;
      return;
    }
    try {
      prepared = await aiChatSend({
        chatFolder,
        editFiles,
        conversationId: originId,
        project: state.project,
        text,
        model,
        fast: !!mode,
        thinking,
        attachments,
      });
      if (get().project !== state.project || activeAbort !== abort) {
        await aiChatComplete({ turnId: prepared.turnId, conversationId: prepared.conversation.id, kind: "cancelled", text: "" });
        return;
      }
      if (scoped) scopedTurns.set(prepared.turnId, applyEvent);
      set({
        ...(stillOnOrigin() ? { conversation: prepared.conversation, draft: "", sendingDraft: submitted, attachments: [] } : {}),
        turnId: prepared.turnId,
        turnConversationId: prepared.conversation.id,
        streaming: "",
        reasoning: "",
        phase: abort.signal.aborted ? "stopping" : "waiting",
      });
      if (stillOnOrigin() || (get().conversation?.id ?? "") === prepared.conversation.id) {
        if (!scoped) writeState(stateKey(state.project), prepared.conversation.id);
      }
      if (abort.signal.aborted) {
        await aiChatComplete({
          turnId: prepared.turnId,
          conversationId: prepared.conversation.id,
          kind: "cancelled",
          text: "",
          message: "The reply was cancelled.",
        });
        return;
      }
      const turnId = prepared.turnId;
      const requested = prepared.fast && prepared.model === model ? mode : undefined;
      const attached = new Set(state.attachments.filter(item => !item.absolute && !item.folder && item.selection == null)
        .map(item => item.path));
      const editableFiles = editFiles && get().editFiles
        ? prepared.editableFiles?.filter(file => file.grant && attached.has(file.path)) ?? [] : [];
      const proposals: unknown[] = [];
      // Native preparation treats empty thinking as the global preference. In
      // a tab, explicit Default must leave reasoning up to the provider.
      const reply = await streamGatewayReply({ ...prepared, thinking: scoped ? thinking : prepared.thinking, editableFiles }, abort.signal, {
        onEdit: editableFiles.length ? input => proposals.push(input) : undefined,
        onServiceTier: (served) => {
          if (import.meta.env.DEV && get().turnId === turnId) {
            console.debug("AI Chat Gateway service tier", { turnId, requested: requested ?? "unset", served });
          }
        },
        onText: (delta) => {
          const current = get();
          if (current.turnId !== turnId) return;
          queueStream("text", delta);
        },
        onReasoning: (delta) => {
          const current = get();
          if (current.turnId !== turnId) return;
          queueStream("reason", delta);
        },
      }, requested);
      await waitForReveal();
      if (get().project !== state.project || activeAbort !== abort) {
        await aiChatComplete({ turnId, conversationId: prepared.conversation.id, kind: "cancelled", text: "" });
        return;
      }
      let replyText = reply.trim() ? reply : get().streaming;
      let fileEdits: ChatFileEdit[] = [];
      if (!abort.signal.aborted && get().editFiles && editableFiles.length) {
        const result = parseChatFileEdits(replyText, editableFiles, proposals);
        replyText = result.reply;
        fileEdits = result.edits;
      }
      if (!askOnly && state.project.startsWith("standalone:")) {
        const path = state.project.slice("standalone:".length);
        const snapshot = attachments[0]?.selection;
        const doc = useFiles.getState().docs.get(path);
        const text = doc && snapshot != null ? proposedText(replyText, snapshot, doc.draft) : null;
        updateFile(path, { proposal: text && snapshot != null ? { text, snapshot, conversation: prepared.conversation.id } : undefined });
      }
      if (!replyText.trim()) {
        await aiChatComplete({
          turnId: prepared.turnId,
          conversationId: prepared.conversation.id,
          kind: "error",
          text: "The model returned an empty reply.",
          message: "The model returned an empty reply.",
        });
      } else {
        await aiChatComplete({
          turnId: prepared.turnId,
          conversationId: prepared.conversation.id,
          kind: "done",
          text: replyText,
        });
        if (!abort.signal.aborted && get().conversation?.id === prepared.conversation.id && get().editFiles && fileEdits.length) {
          set({ fileEdits });
        }
      }
      void get().refresh();
    } catch (caught) {
      if (get().project !== state.project || activeAbort !== abort) {
        if (prepared) await aiChatComplete({ turnId: prepared.turnId, conversationId: prepared.conversation.id, kind: "cancelled", text: "" });
        return;
      }
      flushStreamNow();
      if (!(abort.signal.aborted || isAbort(caught))) await waitForReveal();
      if (!prepared) {
        set({ error: gatewayErrorText(caught), phase: "idle", startedAt: null, streaming: "", reasoning: "", turnConversationId: null });
        return;
      }
      const cancelled = abort.signal.aborted || isAbort(caught);
      try {
        await aiChatComplete({
          turnId: prepared.turnId,
          conversationId: prepared.conversation.id,
          kind: cancelled ? "cancelled" : "error",
          text: cancelled ? get().streaming : gatewayErrorText(caught),
          message: cancelled ? "The reply was cancelled." : gatewayErrorText(caught),
        });
      } catch (completeError) {
        scopedTurns.delete(prepared.turnId);
        set({ error: gatewayErrorText(completeError), turnId: null, turnConversationId: null, streaming: "", reasoning: "", phase: "idle", startedAt: null });
      }
    } finally {
      if (activeAbort === abort) activeAbort = null;
      if (get().project === state.project && get().phase !== "idle" && !get().turnId) set({ phase: "idle", startedAt: null, turnConversationId: null });
    }
  },
  sendText: async (text) => {
    if (get().rewinding || get().turnId || get().phase !== "idle") return;
    set({ draft: text, draftNonce: get().draftNonce + 1 });
    await get().send();
  },
  rewind: async (id, mode) => {
    const state = get();
    const chat = state.conversation;
    if (!chat || state.openingId || state.rewinding || state.turnId || state.phase !== "idle") return false;
    const index = chat.messages.findIndex((item) => item.id === id);
    const message = chat.messages[index];
    const editing = mode === "edit";
    if (!message || (editing && message.role !== "user")) return false;
    const current = () => get().project === state.project && get().conversation?.id === chat.id;
    set({ rewinding: true });
    try {
      const latest = await aiChatLoad(chat.id, chatFolder);
      if (!current() || get().openingId) return false;
      if (latest.updatedAt !== chat.updatedAt || latest.messages.at(-1)?.id !== chat.messages.at(-1)?.id) {
        throw new Error("The conversation changed. Reopen it before trying again.");
      }
      const saved = await aiChatSave({ ...latest, messages: latest.messages.slice(0, editing ? index : index + 1) }, chatFolder);
      if (!current()) return false;
      set({
        conversation: saved,
        replyOutcome: null,
        error: null,
        ...(editing ? { draft: message.text, attachments: message.attachments, draftNonce: get().draftNonce + 1 } : {}),
      });
      void get().refresh();
      return true;
    } catch (caught) {
      if (current()) set({ error: caught instanceof Error ? caught.message : String(caught) });
      return false;
    } finally {
      set({ rewinding: false });
    }
  },
  retryLast: async () => {
    const state = get();
    if (state.rewinding || state.turnId || state.phase !== "idle") return;
    const lastUser = [...(state.conversation?.messages ?? [])].reverse().find((message) => message.role === "user");
    if (!lastUser) return;
    set({ draft: lastUser.text, attachments: lastUser.attachments, error: null, draftNonce: get().draftNonce + 1 });
    await get().send();
  },
  stop: async () => {
    if (get().phase === "idle" && !get().turnId) return;
    set({ phase: "stopping" });
    activeAbort?.abort();
    const turnId = get().turnId;
    if (turnId) await aiChatCancel(turnId).catch(() => undefined);
  },
  rename: async (id, title) => {
    const conversation = await aiChatRename(id, title, chatFolder);
    if (get().conversation?.id === id) set({ conversation });
    await get().refresh();
  },
  remove: async (id) => {
    if (get().turnConversationId === id && (get().phase !== "idle" || get().turnId)) await get().stop();
    await aiChatDelete(id, chatFolder);
    if (get().conversation?.id === id) get().newConversation();
    await get().refresh();
  },
  chooseModel: (model, thinking) => {
    const options = thinking === undefined ? { model } : { model, thinking };
    if (scoped) return set(state => ({ tabOptions: { ...state.tabOptions, ...options } }));
    const settings = useSettings.getState().aiChat;
    void useSettings.getState().saveAiChat({
      ...settings,
      thinking: thinking ?? settings.thinking,
      models: { ...settings.models, vercel: model },
    }).catch(caught => set({ error: gatewayErrorText(caught) }));
  },
  chooseFast: (fast, base) => {
    if (scoped) return set(state => ({
      tabOptions: { ...state.tabOptions, fast, ...(!fast && base ? { model: base } : {}) },
    }));
    const store = useSettings.getState();
    void store.saveAiChat({
      ...store.aiChat, fast,
      ...(!fast && base ? { models: { ...store.aiChat.models, vercel: base } } : {}),
    });
  },
  chooseThinking: (thinking) => {
    if (scoped) return set(state => ({ tabOptions: { ...state.tabOptions, thinking } }));
    const settings = useSettings.getState().aiChat;
    void useSettings.getState().saveAiChat({ ...settings, thinking });
  },
}));

return { scroll: { top: 0, pinned: true }, useAiChat, startAiChatPump, setStreamRevealMounted, reportStreamReveal, chatFolder, scoped };
}

export const defaultChat = createChatSession();
export const { useAiChat, startAiChatPump, setStreamRevealMounted, reportStreamReveal } = defaultChat;
