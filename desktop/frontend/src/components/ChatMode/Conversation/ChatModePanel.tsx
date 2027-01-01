import { useWriter, WriterNotice } from "@/components/ConversationWriter";
import { onSecond } from "../../../lib/runtime/shared-clock";
import { Check, Copy, History, Loader2, MessageSquarePlus, Square } from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "@/lib/cn";
import { useChatSession } from "./ChatModeSession";
import { useOnline } from "@/lib/use-online";
import { useResizableWidth } from "@/lib/use-resizable-width";
import { ChatModeComposer } from "./ChatModeComposer";
import { ChatModeHistory } from "./ChatModeHistory";
import { ChatModeTranscript } from "./ChatModeTranscript";

function phaseText(phase: string, streaming: string, reasoning: string) {
  if (phase === "stopping") return "Stopping";
  if (phase === "preparing") return "Sending";
  if (streaming || phase === "streaming") return "Writing";
  if (phase === "thinking" || reasoning) return "Thinking";
  if (phase !== "idle") return "Waiting";
  return "";
}

type Props = {
  project: string | null;
  visible: boolean;
  instance?: string;
  focusOnReady?: () => void;
  onOpenSettings: () => void;
  onRunArena: () => void;
};

export function ChatModePanel({ project, visible, instance, onOpenSettings, onRunArena, focusOnReady }: Props) {
  const { useAiChat, chatFolder } = useChatSession();
  const sid = (id: string) => (instance ? `${instance}-${id}` : id);
  const status = useAiChat((state) => state.status);
  const historyOpen = useAiChat((state) => state.historyOpen);
  const setHistoryOpen = useAiChat((state) => state.setHistoryOpen);
  const setProject = useAiChat((state) => state.setProject);
  const setVisible = useAiChat((state) => state.setVisible);
  const newConversation = useAiChat((state) => state.newConversation);
  const refresh = useAiChat((state) => state.refresh);
  const conversation = useAiChat((state) => state.conversation);
  const phase = useAiChat((state) => state.phase);
  const statusLabel = useAiChat(state => visible ? phaseText(state.phase, state.streaming, state.reasoning) : "");
  const hasLiveText = useAiChat(state => visible && Boolean(state.streaming) &&
    (state.conversation?.id ?? "") === (state.turnConversationId ?? ""));
  const startedAt = useAiChat((state) => state.startedAt);
  const stop = useAiChat((state) => state.stop);
  const loadError = useAiChat(state => state.error);
  const statusLoading = useAiChat((state) => state.status === null);
  const [copied, setCopied] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const online = useOnline();
  const busy = phase !== "idle";
  const dirty = useAiChat(s => !!s.draft || !!s.attachments.length);
  const streaming = useAiChat(s => s.streaming);
  const access = useWriter(conversation ? { kind: "chat", folder: chatFolder ?? null, id: conversation.id } : null,
    dirty || busy, { conversation, streaming }, update => {
      if (update.conversation?.id === useAiChat.getState().conversation?.id) useAiChat.setState(update);
    });

  useEffect(() => {
    if (!visible || !startedAt || phase === "idle") {
      setElapsed(0);
      return;
    }
    const tick = () => setElapsed(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    tick();
    return onSecond(tick);
  }, [visible, startedAt, phase]);

  const copyConversation = () => {
    const messages = conversation?.messages ?? [];
    const live = busy && hasLiveText ? useAiChat.getState().streaming.trim() : "";
    if (messages.length === 0 && !live) return;
    const lines = messages.map((message) => `${message.role === "user" ? "You" : message.role === "error" ? "Error" : "AI Chat"}: ${message.text}`);
    if (live) lines.push(`AI Chat: ${live}`);
    const text = lines.join("\n\n");
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    }).catch(() => undefined);
  };
  const offlineBlocked = !online;
  const configured = status?.keys.find((item) => item.provider === "vercel")?.configured === true;
  useEffect(() => {
    if (!focusOnReady || !visible || !configured || !access.writable || offlineBlocked) return;
    document.getElementById(sid("ai-chat-input"))?.focus();
    focusOnReady();
  }, [focusOnReady, visible, configured, access.writable, offlineBlocked, instance]);
  const historyPane = useResizableWidth({
    storageKey: "ce-ade.ai-chat-history-width",
    defaultWidth: 276,
    minWidth: 140,
    maxWidth: 420,
    maxFraction: 0.4,
    paneId: sid("ai-chat-history"),
  });

  useEffect(() => {
    setProject(project);
  }, [project, setProject]);

  useEffect(() => {
    if (!visible) return;
    const id = instance ?? "side";
    setVisible(id, true);
    void refresh();
    return () => setVisible(id, false);
  }, [instance, visible, refresh, setVisible]);

  return (
    <section id={sid("ai-chat-panel")} className="flex min-h-0 min-w-0 flex-1 flex-col" data-text-find="">
      {statusLoading && loadError ? <button id={sid("retry-status")} className="m-auto text-sm text-red-300" onClick={() => void refresh()}>{loadError} · Retry</button> : statusLoading ? (
        <div id={sid("ai-chat-status-loading")} className="flex flex-1 items-center justify-center gap-2 text-xs text-zinc-400" role="status">
          <Loader2 id={sid("ai-chat-status-loading-icon")} size={14} className="animate-spin" />
          <span id={sid("ai-chat-status-loading-label")}>Loading AI Chat…</span>
        </div>
      ) : !configured ? (
        <div id={sid("ai-chat-missing-key")} className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
          <p id={sid("ai-chat-missing-key-copy")} className="text-xs leading-5 text-zinc-500">
            Add a Vercel AI Gateway key. AI Chat reads what you attach and answers. It does not change files.
          </p>
          <button id={sid("ai-chat-open-settings")} type="button" onClick={onOpenSettings} className="rounded-md border border-zinc-700 px-2 py-1 text-xs text-zinc-200 hover:bg-zinc-800">
            Open AI Chat settings
          </button>
        </div>
      ) : (
        <div id={sid("ai-chat-body")} className="@container relative flex min-h-0 flex-1">
          {historyOpen ? (
            <ChatModeHistory sid={sid} width={historyPane.width} resizable={historyPane} onCollapse={() => setHistoryOpen(false)} />
          ) : null}
          <div id={sid("ai-chat-main")} className="relative isolate flex min-h-0 min-w-0 flex-1 flex-col">
            <div id={sid("ai-chat-header")} className="flex shrink-0 items-center gap-1 py-2.5 px-3">
              {!chatFolder && <button
                id={sid("ai-chat-history-toggle")}
                type="button"
                title={historyOpen ? "Collapse history" : "Expand history"}
                aria-label={historyOpen ? "Collapse history" : "Expand history"}
                aria-expanded={historyOpen}
                aria-controls={sid("ai-chat-history")}
                onClick={() => setHistoryOpen(!historyOpen)}
                className={cn("rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100", historyOpen && "bg-zinc-800 text-zinc-100")}
              >
                {historyOpen ? (
                  <History id={sid("ai-chat-history-symbol")} x="8" y="5" size={14} strokeWidth={2.6} />
                ) : (
                  <History id={sid("ai-chat-history-symbol")} x="8" y="5" size={14} strokeWidth={2.6} />
                )}
              </button>}
              {conversation?.title ? (
                <span id={sid("ai-chat-conversation-title")} className="min-w-0 flex-1 truncate text-[11px] text-zinc-500" title={conversation.title}>
                  {conversation.title}
                </span>
              ) : (
                <span id={sid("ai-chat-conversation-title-empty")} className="min-w-0 flex-1" />
              )}
              {busy ? (
                <span id={sid("ai-chat-status")} className="flex items-center gap-1 text-[11px] text-sky-300" role="status">
                  <Loader2 id={sid("ai-chat-status-icon")} size={12} className="animate-spin" />
                  <span id={sid("ai-chat-status-label")}>{statusLabel}{elapsed > 0 ? ` · ${elapsed}s` : ""}</span>
                </span>
              ) : null}
              {busy ? (
                <button
                  id={sid("ai-chat-header-stop")}
                  type="button"
                  title="Stop"
                  aria-label="Stop generating"
                  onClick={() => void stop()}
                  className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                >
                  <Square id={sid("ai-chat-header-stop-icon")} size={12} fill="currentColor" />
                </button>
              ) : null}
              <button
                id={sid("ai-chat-copy")}
                type="button"
                title={copied ? "Copied" : "Copy conversation"}
                aria-label="Copy conversation"
                disabled={!conversation?.messages.length && !(busy && hasLiveText)}
                onClick={copyConversation}
                className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-40"
              >
                {copied ? <Check id={sid("ai-chat-copy-done")} size={14} /> : <Copy id={sid("ai-chat-copy-icon")} size={14} />}
              </button>
              {!chatFolder && <button id={sid("ai-chat-new")} type="button" title="New chat" onClick={newConversation} className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100">
                <MessageSquarePlus id={sid("ai-chat-new-icon")} size={14} />
              </button>}
            </div>
            <ChatModeTranscript sid={sid} project={chatFolder || project?.startsWith("standalone:") ? null : project}
              visible={visible} onCopyConversation={copyConversation} />
            {offlineBlocked ? (
              <p id={sid("ai-chat-offline")} role="status" className="mx-2 mb-1.5 rounded border border-amber-900/80 bg-amber-950/50 px-2.5 py-1.5 text-xs text-amber-200">
                Offline — past conversations stay readable. Connect to the internet to send messages.
              </p>
            ) : null}
            <WriterNotice id={sid("chat-writer")} access={access} />
            <ChatModeComposer sid={sid} onOpenSettings={onOpenSettings} onRunArena={onRunArena} project={chatFolder || project?.startsWith("standalone:") ? null : project} disabled={!access.writable || !configured || offlineBlocked} visible={visible} />
            {historyOpen ? (
              <button
                id={sid("ai-chat-history-backdrop")}
                type="button"
                aria-label="Close history"
                onClick={() => setHistoryOpen(false)}
                className="absolute inset-0 z-30 hidden bg-black/50 [@container(max-width:800px)]:block"
              />
            ) : null}
          </div>
        </div>
      )}
    </section>
  );
}
