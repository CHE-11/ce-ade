import { ArrowDown, ArrowUp, Copy, CopyPlus, FileCode2, Loader2, MessageSquare, Pencil, Quote, RotateCcw, Undo2, X } from "lucide-react";
import { transcriptSelection } from "@/lib/agent/selected-markdown";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { transcriptPrompt } from "@/lib/transcript-prompt";
import { createPortal } from "react-dom";
import { TRANSCRIPT_OVERSCAN, TRANSCRIPT_VIRTUAL_THRESHOLD, transcriptOffset, transcriptWindow } from "@/lib/agent-transcript-rows";
import { attachmentShownInline } from "@/lib/ai-chat-mentions";
import { aiChatChip } from "@/lib/ai-chat-transfer";
import { copyDraft, type ComposerTransfer } from "@/lib/composer-transfer";
import { fileName } from "@/lib/paths";
import { fileReferenceLabel } from "@/lib/api-chat-project-files";
import { useProjects } from "@/lib/stores/projects";
import { observeResize } from "@/lib/observe-resize";
import { registerTranscriptFind } from "@/lib/transcript-find";
import { useChatSession } from "./ChatModeSession";
import type { AiChatPhase } from "@/lib/stores/ai-chat";
import type { AiChatMessage } from "../../../../../types/git";
import { MentionText } from "../../Agent/MentionChip";
import { AgentMarkdown } from "../../Agent/AgentMarkdown";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "../../ContextMenu";
import { ActionConfirmDialog } from "../../Dialogs/ActionConfirmDialog";
import { FileIcon } from "../../Editor/FileIcon";

type Props = {
  onCopyConversation: () => void;
  visible: boolean;
  sid: (id: string) => string;
  project: string | null;
};

function formatTime(ms: number) {
  if (!ms) return "";
  return new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function phaseLabel(phase: AiChatPhase, reasoning: string, streaming: string) {
  if (phase === "stopping") return "Stopping…";
  if (phase === "preparing") return "Sending…";
  if (streaming) return "Writing…";
  if (phase === "thinking" || reasoning) return "Thinking…";
  return "Waiting for the reply…";
}

const AiChatMessageRow = memo(function AiChatMessageRow({
  sid,
  message,
  project,
}: {
  sid: (id: string) => string;
  message: AiChatMessage & { historyLabels?: string[] };
  project: string | null;
}) {
  const mine = message.role === "user";
  const time = formatTime(message.createdAt);
  if (message.role === "assistant" && !message.text.trim() && message.attachments.length === 0) return null;
  const shownAttachments = message.attachments.filter((item) => !attachmentShownInline(message.text, item));
  const label = (path: string) => fileReferenceLabel(path, useProjects.getState().projects);
  return (
    <article
      id={sid(`ai-chat-message-${message.id}`)}
      className={mine ? "flex flex-col items-end" : "flex flex-col items-start"}
      title={time || undefined}
    >
      <div
        id={sid(`ai-chat-message-${message.id}-bubble`)}
        className={
          mine
            ? "max-w-[85%] rounded-2xl rounded-br-md bg-zinc-800 px-3 py-2 [[data-bubbles=false]_&]:bg-transparent"
            : message.role === "error"
              ? "max-w-[92%] rounded-2xl rounded-bl-md border border-red-900/60 bg-red-950/35 px-3 py-2"
              : "w-full max-w-[92%] px-0.5 py-0.5"
        }
      >
        {shownAttachments.length > 0 || message.historyLabels?.length ? (
          <div id={sid(`ai-chat-message-${message.id}-attachments`)} className={`mb-1.5 flex flex-wrap gap-1 ${mine ? "justify-end" : ""}`}>
            {message.historyLabels?.map((label, index) => (
              <span id={sid(`ai-chat-message-${message.id}-history-${index}`)} key={index} title={label} className="max-w-60 truncate rounded-full bg-zinc-900/80 px-2 py-0.5 text-[11px] text-zinc-300">
                {fileName(label) || label}
              </span>
            ))}
            {shownAttachments.map((item, index) => (
              <span
                id={sid(`ai-chat-message-${message.id}-attachment-${index}`)}
                data-attachment-id={message.attachments.indexOf(item)}
                key={`${item.path}:${item.selection ?? ""}:${index}`}
                className="inline-flex max-w-full items-center gap-1 rounded-full bg-zinc-900/80 px-2 py-0.5 text-[11px] text-zinc-300"
                title={item.selection ? `Selection from ${label(item.path)}` : label(item.path)}
              >
                <FileIcon id={sid(`ai-chat-message-${message.id}-attachment-${index}-icon`)} path={item.path} folder={item.folder} size={11} />
                <span id={sid(`ai-chat-message-${message.id}-attachment-${index}-label`)} className="truncate font-mono">
                  {item.selection ? `Selection · ${fileName(item.path)}` : `${fileName(item.path)}${item.folder ? "/" : ""}`}
                </span>
              </span>
            ))}
          </div>
        ) : null}
        {message.role === "error" ? (
          <p
            id={sid(`ai-chat-message-${message.id}-error`)}
            className="whitespace-pre-wrap text-red-300"
            style={{ fontSize: "var(--chat-text-size)", lineHeight: "var(--chat-line-height)" }}
          >
            {message.text}
          </p>
        ) : message.role === "user" ? (
          <p
            id={sid(`ai-chat-message-${message.id}-body`)}
            className="whitespace-pre-wrap text-zinc-100"
            style={{ fontSize: "var(--chat-text-size)", lineHeight: "var(--chat-line-height)" }}
          >
            <MentionText id={sid(`ai-chat-message-${message.id}-mentions`)} text={message.text} />
          </p>
        ) : (
          <AgentMarkdown id={sid(`ai-chat-message-${message.id}-body`)} source={message.text} project={project} copyCodeBlocks />
        )}
      </div>
    </article>
  );
});

function splitStableMarkdown(source: string) {
  let fence = false;
  let lastBreak = 0;
  for (let index = 0; index < source.length; index += 1) {
    if (source.startsWith("```", index) && (index === 0 || source[index - 1] === "\n")) {
      fence = !fence;
      index += 2;
      continue;
    }
    if (!fence && source[index] === "\n" && source[index + 1] === "\n") {
      lastBreak = index + 2;
      index += 1;
    }
  }
  return { stable: source.slice(0, lastBreak), tail: source.slice(lastBreak) };
}

function nextRevealEnd(text: string, from: number, budget: number) {
  let end = Math.min(text.length, from + Math.max(1, budget));
  if (end < text.length) {
    const space = text.indexOf(" ", end);
    const newline = text.indexOf("\n", end);
    const boundary = [space, newline].filter((item) => item >= 0).sort((left, right) => left - right)[0];
    if (boundary != null && boundary - from <= budget + 28) end = boundary + 1;
  }
  if (end < text.length) {
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end += 1;
  }
  return end;
}

const StreamMarkdown = memo(function StreamMarkdown({ id, source, project }: { id: string; source: string; project: string | null }) {
  const { stable, tail } = splitStableMarkdown(source);
  return (
    <div id={id}>
      {stable ? <AgentMarkdown id={`${id}-stable`} source={stable} project={project} copyCodeBlocks /> : null}
      {tail ? <AgentMarkdown id={`${id}-tail`} source={tail} project={project} copyCodeBlocks /> : null}
    </div>
  );
});

function AiChatStreamReveal({ id, text, project }: { id: string; text: string; project: string | null }) {
  const { reportStreamReveal, setStreamRevealMounted } = useChatSession();
  const root = useRef<HTMLDivElement>(null);
  const shownRef = useRef(Math.min(text.length, 24));
  const prefixRef = useRef(text.slice(0, Math.min(text.length, 24)));
  const textRef = useRef(text);
  const frameRef = useRef(0);
  const lastRef = useRef(0);
  const [shown, setShown] = useState(() => Math.min(text.length, 24));
  textRef.current = text;

  useEffect(() => {
    setStreamRevealMounted(true);
    return () => setStreamRevealMounted(false);
  }, []);

  useEffect(() => {
    if (text.startsWith(prefixRef.current)) return;
    shownRef.current = Math.min(text.length, 24);
    prefixRef.current = text.slice(0, shownRef.current);
    setShown(shownRef.current);
  }, [text]);

  useEffect(() => {
    const tick = (now: number) => {
      frameRef.current = 0;
      if (!root.current?.getClientRects().length) {
        shownRef.current = textRef.current.length;
        prefixRef.current = textRef.current;
        setShown(textRef.current.length);
        return;
      }
      const target = textRef.current;
      const current = Math.min(shownRef.current, target.length);
      const behind = target.length - current;
      if (behind <= 0) {
        reportStreamReveal(true, current);
        return;
      }
      reportStreamReveal(false, current);
      const elapsed = lastRef.current ? Math.min(48, now - lastRef.current) : 16;
      lastRef.current = now;
      if (behind <= 56) {
        shownRef.current = target.length;
        prefixRef.current = target;
        setShown(target.length);
        reportStreamReveal(true, target.length);
        return;
      }
      const rate = behind > 1400 ? 1100 : behind > 500 ? 720 : 420;
      const budget = Math.max(8, Math.round((rate * elapsed) / 1000));
      const next = nextRevealEnd(target, current, budget);
      shownRef.current = next;
      prefixRef.current = target.slice(0, next);
      setShown(next);
      const scroller = root.current?.parentElement?.closest(".overflow-y-auto");
      if (scroller instanceof HTMLElement && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 96) {
        scroller.scrollTop = scroller.scrollHeight;
      }
      if (next < target.length) frameRef.current = window.requestAnimationFrame(tick);
      else reportStreamReveal(true, next);
    };
    if (!frameRef.current) frameRef.current = window.requestAnimationFrame(tick);
    return () => {
      if (frameRef.current) window.cancelAnimationFrame(frameRef.current);
      frameRef.current = 0;
    };
  }, [text]);

  useLayoutEffect(() => {
    shownRef.current = shown;
  }, [shown]);

  const visible = text.slice(0, Math.min(shown, text.length));
  return (
    <div id={id} ref={root}>
      <StreamMarkdown id={`${id}-markdown`} source={visible} project={project} />
    </div>
  );
}

function estimateMessageHeight(message: AiChatMessage) {
  if (message.role === "assistant" && !message.text.trim() && message.attachments.length === 0) return 0;
  const lines = Math.max(1, Math.ceil(message.text.length / 56));
  const shown = message.attachments.filter((item) => !attachmentShownInline(message.text, item)).length;
  return 28 + lines * 18 + (shown > 0 ? 22 : 0);
}

export function ChatModeTranscript({ sid, project, visible, onCopyConversation }: Props) {
  const { useAiChat, chatFolder, scroll } = useChatSession();
  const conversation = useAiChat((state) => state.conversation);
  const streaming = useAiChat(state => visible && (state.conversation?.id ?? "") === (state.turnConversationId ?? "") ? state.streaming : "");
  const reasoning = useAiChat(state => visible && (state.conversation?.id ?? "") === (state.turnConversationId ?? "") ? state.reasoning : "");
  const phase = useAiChat((state) => state.phase);
  const turnId = useAiChat((state) => state.turnId);
  const turnConversationId = useAiChat((state) => state.turnConversationId);
  const openingId = useAiChat((state) => state.openingId);
  const openConversation = useAiChat((state) => state.openConversation);
  const error = useAiChat((state) => state.error);
  const clearError = useAiChat((state) => state.clearError);
  const retryLast = useAiChat((state) => state.retryLast);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(chatFolder ? scroll.pinned : true);
  const heightsRef = useRef<Record<string, number>>({});
  const windowStartRef = useRef(0);
  const [scrollTop, setScrollTop] = useState(chatFolder ? scroll.top : 0);
  const [viewport, setViewport] = useState(480);
  const [gap, setGap] = useState(8);
  const [findOpen, setFindOpen] = useState(false);
  const [heightTick, setHeightTick] = useState(0);
  const [away, setAway] = useState(false);
  const rewinding = useAiChat((state) => state.rewinding);
  const [menu, setMenu] = useState<{ x: number; y: number; message?: AiChatMessage; text: string; selection: ReturnType<typeof transcriptSelection>; chip: ComposerTransfer | null } | null>(null);
  const [pending, setPending] = useState<{ message: AiChatMessage; mode: "edit" | "revert" } | null>(null);
  const messages = useMemo(() => conversation?.messages.map(message => {
    if (message.role !== "user") return message;
    const { text, labels } = transcriptPrompt(message.text);
    return text === message.text ? message : { ...message, text, historyLabels: labels };
  }) ?? [], [conversation?.messages]);
  const target = menu?.message;
  const locked = rewinding || !!openingId || !!turnId || phase !== "idle";

  useEffect(() => {
    setMenu(null);
    setPending(null);
  }, [conversation?.id, visible, project]);

  function copy(text: string) {
    setMenu(null);
    void navigator.clipboard.writeText(text).catch(() => useAiChat.setState({ error: "Could not copy to the clipboard." }));
  }

  async function confirmRewind() {
    setPending(null);
    if (!pending || locked || !messages.includes(pending.message)) return;
    const saved = await useAiChat.getState().rewind(pending.message.id, pending.mode);
    if (saved && pending.mode === "edit") document.getElementById(sid("ai-chat-input"))?.focus();
  }

  const running = phase !== "idle" || Boolean(turnId);
  const liveHere = running && (conversation?.id ?? "") === (turnConversationId ?? "");
  const elsewhere = running && !liveHere;
  const busy = liveHere;
  const canRetry = !running && messages.some((message) => message.role === "user");

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    setViewport(scroller.clientHeight);
    return observeResize(scroller, () => setViewport(scroller.clientHeight));
  }, [conversation?.id]);

  useLayoutEffect(() => {
    const node = scrollRef.current;
    if (!chatFolder || !node) return;
    if (!scroll.pinned) node.scrollTop = scroll.top;
    return () => {
      scroll.top = node.scrollTop;
      scroll.pinned = stickRef.current;
    };
  }, [chatFolder, scroll]);

  useEffect(() => {
    if (chatFolder) return;
    stickRef.current = true;
    setAway(false);
  }, [conversation?.id]);

  useEffect(() => {
    const root = scrollRef.current?.closest("[data-text-find]");
    if (!root) return;
    const update = () => setFindOpen(Boolean(root.querySelector("[data-find-bar]")));
    update();
    const observer = new MutationObserver(update);
    observer.observe(root, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [conversation?.id]);

  useEffect(() => {
    const root = scrollRef.current?.closest<HTMLElement>("[data-text-find]");
    if (!root) return;
    return registerTranscriptFind(root, {
      matchRows: (query, caseSensitive) => {
        const needle = caseSensitive ? query : query.toLowerCase();
        if (!needle) return [];
        return messages.flatMap((message, index) => {
          const haystack = caseSensitive ? message.text : message.text.toLowerCase();
          return haystack.includes(needle) ? [index] : [];
        });
      },
      revealRow: (row) => {
        const scroller = scrollRef.current;
        if (!scroller) return;
        const heights = messages.map((message) => heightsRef.current[message.id] ?? estimateMessageHeight(message));
        stickRef.current = false;
        setAway(true);
        scroller.scrollTop = Math.max(0, transcriptOffset(heights, row, gap) - 24);
        setScrollTop(scroller.scrollTop);
      },
    });
  }, [messages, gap]);

  const virtual = !findOpen && messages.length > TRANSCRIPT_VIRTUAL_THRESHOLD;
  const heights = messages.map((message) => heightsRef.current[message.id] ?? estimateMessageHeight(message));
  const windowRange = virtual
    ? transcriptWindow(heights, scrollTop, viewport, TRANSCRIPT_OVERSCAN, gap)
    : { start: 0, end: messages.length, padTop: 0, padBottom: 0 };
  windowStartRef.current = windowRange.start;

  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const list = scroller.querySelector<HTMLElement>(`#${CSS.escape(sid("ai-chat-transcript-column"))}`);
    if (list) {
      const nextGap = Number.parseFloat(getComputedStyle(list).rowGap || getComputedStyle(list).gap) || 0;
      if (Math.abs(nextGap - gap) > 0.5) setGap(nextGap);
    }
    if (streaming || reasoning) {
      if (stickRef.current) scroller.scrollTop = scroller.scrollHeight;
      return;
    }
    let changed = false;
    let aboveDelta = 0;
    scroller.querySelectorAll<HTMLElement>("[data-ai-chat-row]").forEach((node) => {
      const id = node.dataset.aiChatRow;
      if (!id) return;
      const index = Number(node.dataset.transcriptRow);
      const height = node.getBoundingClientRect().height;
      const previous = heightsRef.current[id];
      if (height > 0 && Math.abs((previous ?? 0) - height) > 1) {
        if (previous != null && index < windowStartRef.current) aboveDelta += height - previous;
        heightsRef.current[id] = height;
        changed = true;
      }
    });
    if (aboveDelta && !stickRef.current) scroller.scrollTop += aboveDelta;
    if (stickRef.current) scroller.scrollTop = scroller.scrollHeight;
    if (virtual) setScrollTop(scroller.scrollTop);
    setViewport(scroller.clientHeight);
    if (changed) setHeightTick((tick) => tick + 1);
  }, [messages, streaming, reasoning, error, phase, heightTick, virtual, conversation?.id, gap, sid, openingId]);

  const jumpLatest = () => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    stickRef.current = true;
    setAway(false);
    scroller.scrollTop = scroller.scrollHeight;
    setScrollTop(scroller.scrollTop);
  };

  return (
    <div id={sid("ai-chat-transcript-wrap")} className="relative flex min-h-0 flex-1 flex-col">
      {visible && menu ? (
        <ContextMenu
          id={sid("ai-chat-message-menu")}
          label={target ? "Chat message" : "Chat transcript"}
          x={menu.x}
          y={menu.y}
          scrollParentId={sid("ai-chat-transcript")}
          onClose={() => setMenu(null)}
        >
          {menu.chip && (
            <ContextMenuItem id={sid("ai-chat-copy-attachment")} icon={<Copy />} label="Copy attachment" onClick={() => {
              setMenu(null);
              const owner = useAiChat.getState().project;
              void copyDraft(owner, menu.chip!).catch(() => {
                if (useAiChat.getState().project === owner) useAiChat.setState({ error: "Could not copy to the clipboard." });
              });
            }} />
          )}
          {menu.selection ? (
            <ContextMenuItem id={sid("ai-chat-copy-selection")} icon={<Copy />} label="Copy selection" onClick={() => {
              setMenu(null);
              void menu.selection?.copy().catch(() => useAiChat.setState({ error: "Could not copy to the clipboard." }));
            }} />
          ) : null}
          {(menu.selection || menu.text) && (
            <ContextMenuItem id={sid("ai-chat-copy-markdown")} icon={<FileCode2 />} label="Copy as Markdown"
              onClick={() => copy(menu.selection?.markdown ?? menu.text)} />
          )}
          {menu.text && <ContextMenuItem id={sid("ai-chat-copy-message")} icon={<Copy />}
            label="Copy Chat" onClick={() => copy(menu.text)} />}
          <ContextMenuItem id={sid("ai-chat-copy-conversation")} icon={<CopyPlus />} label="Copy Entire Chat"
            disabled={!messages.length && !streaming} onClick={() => { setMenu(null); onCopyConversation(); }} />
          {chatFolder && (menu.selection || menu.text) && (
            <ContextMenuItem id={sid("ai-chat-copy-quote")} icon={<Quote />} label="Copy as quote"
              onClick={() => copy((menu.selection?.text ?? menu.text).replace(/^/gm, "> "))} />
          )}
          {target?.role === "user" ? (
            <ContextMenuItem
              id={sid("ai-chat-edit-message")}
              icon={<Pencil />}
              label="Edit message"
              disabled={locked}
              onClick={() => {
                setMenu(null);
                setPending({ message: target, mode: "edit" });
              }}
            />
          ) : null}
          {target && target.role !== "error" ? (
            <ContextMenuItem
              id={sid("ai-chat-revert-message")}
              icon={<Undo2 />}
              label="Revert to here"
              disabled={locked || target === messages.at(-1)}
              onClick={() => {
                setMenu(null);
                setPending({ message: target, mode: "revert" });
              }}
            />
          ) : null}
          {target?.role === "error" && target === messages.at(-1) && canRetry ? (
            <ContextMenuItem
              id={sid("ai-chat-retry-message")}
              icon={<RotateCcw />}
              label="Retry"
              disabled={locked}
              onClick={() => {
                setMenu(null);
                void retryLast();
              }}
            />
          ) : null}
          {chatFolder && <>
            {(target || menu.text || menu.selection) && <ContextMenuSeparator id={sid("ai-chat-transcript-divider")} />}
            <ContextMenuItem id={sid("ai-chat-focus-composer")} icon={<MessageSquare />} label="Focus composer"
              onClick={() => {
                setMenu(null);
                document.getElementById(sid("ai-chat-input"))?.focus();
              }} />
            <ContextMenuItem id={sid("ai-chat-scroll-first")} icon={<ArrowUp />} label="Jump to top"
              disabled={!scrollTop} onClick={() => {
                setMenu(null);
                stickRef.current = false;
                scrollRef.current?.scrollTo({ top: 0 });
              }} />
            <ContextMenuItem id={sid("ai-chat-scroll-last")} icon={<ArrowDown />} label="Jump to latest"
              disabled={!away} onClick={() => { setMenu(null); jumpLatest(); }} />
          </>}
        </ContextMenu>
      ) : null}
      {visible && pending && !locked && messages.includes(pending.message) ? (
        createPortal(
          <div id={sid("ai-chat-rewind-layer")} className="relative z-60">
            <ActionConfirmDialog
              id={sid("ai-chat-rewind")}
              open
              title={pending.mode === "edit" ? "Edit message?" : "Revert to this message?"}
              copy={pending.mode === "edit"
                ? "Move this message and its attachments into the input, replacing your draft and removing all later messages from this chat."
                : "Keep this message and remove all later messages from this chat."}
              confirmLabel={pending.mode === "edit" ? "Edit message" : "Revert"}
              confirmTone="destructive"
              onClose={() => setPending(null)}
              onConfirm={() => void confirmRewind()}
            />
          </div>,
          document.body,
        )
      ) : null}
      <div
        id={sid("ai-chat-transcript")}
        ref={scrollRef}
        className="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto px-3 pt-3 wrap-anywhere [&_pre]:whitespace-pre-wrap"
        onContextMenu={(event) => {
          if (event.defaultPrevented || !(event.target instanceof Element)) return;
          const row = event.target.closest<HTMLElement>("[data-ai-chat-row]");
          const message = row ? messages.find((item) => item.id === row.dataset.aiChatRow) : undefined;
          const selected = transcriptSelection(event.currentTarget);
          const text = message?.text ?? (event.target.closest("[aria-live=polite]") ? streaming : "");
          if (!chatFolder && !message && !text && !selected) return;
          event.preventDefault();
          event.stopPropagation();
          const chip = event.target.closest<HTMLElement>("[data-attachment-id], [data-mention-token]");
          setMenu({ x: event.clientX, y: event.clientY, message, text, selection: selected,
            chip: chip && message ? aiChatChip(message.attachments, chip.dataset) : null });
        }}
        style={{ gap: "var(--chat-message-gap)" }}
        onScroll={(event) => {
          const target = event.currentTarget;
          const stuck = target.scrollHeight - target.scrollTop - target.clientHeight < 40;
          stickRef.current = stuck;
          setAway(!stuck);
          setScrollTop(target.scrollTop);
          setViewport(target.clientHeight);
        }}
      >
        <div
          id={sid("ai-chat-transcript-column")}
          className="mx-auto flex min-h-full w-full shrink-0 flex-col"
          style={{
            maxWidth: "var(--chat-width)",
            gap: "var(--chat-message-gap)",
            paddingTop: windowRange.padTop,
            paddingBottom: windowRange.padBottom,
          }}
        >
          {elsewhere ? (
            <div id={sid("ai-chat-elsewhere")} className="flex items-center gap-2 rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-sky-300" role="status">
              <Loader2 id={sid("ai-chat-elsewhere-icon")} size={13} className="animate-spin" />
              <span id={sid("ai-chat-elsewhere-label")} className="min-w-0 flex-1">A reply is still being written in another chat.</span>
              {turnConversationId ? (
                <button
                  id={sid("ai-chat-elsewhere-show")}
                  type="button"
                  onClick={() => void openConversation(turnConversationId)}
                  className="rounded px-1.5 py-0.5 text-[11px] text-zinc-200 hover:bg-zinc-800"
                >
                  Show reply
                </button>
              ) : null}
            </div>
          ) : null}
          {openingId && openingId !== conversation?.id ? (
            <div id={sid("ai-chat-opening")} className="flex items-center gap-2 text-xs text-zinc-400" role="status">
              <Loader2 id={sid("ai-chat-opening-icon")} size={13} className="animate-spin" />
              <span id={sid("ai-chat-opening-label")}>Opening chat…</span>
            </div>
          ) : null}
          {messages.length === 0 && !busy && !openingId ? (
            <div id={sid("ai-chat-transcript-empty")} className="flex flex-1 flex-col items-center justify-center gap-2 px-6 py-6 text-center">
              <p id={sid("ai-chat-transcript-empty-title")} className="text-sm font-medium text-zinc-300">Ask AI Chat</p>
              <p id={sid("ai-chat-transcript-empty-copy")} className="max-w-sm text-xs leading-5 text-zinc-500">
                {chatFolder ? "Drop project files, paste a file or image, type @ for Chat files, or / for skills." : "Mention a file with @, filter with @dir: or @skill:, paste or drop files, or add the current selection with Ctrl+L. This chat can read what you attach and cannot change files."}
              </p>
            </div>
          ) : null}
          {messages.slice(windowRange.start, windowRange.end).map((message, offset) => (
            <div id={sid(`ai-chat-row-${message.id}`)} key={message.id} data-ai-chat-row={message.id} data-transcript-row={windowRange.start + offset}>
              <AiChatMessageRow sid={sid} message={message} project={project} />
            </div>
          ))}
          {busy ? (
            <article id={sid("ai-chat-streaming")} className="flex w-full max-w-[92%] flex-col items-start px-0.5" aria-live="polite">
              {reasoning ? (
                <details id={sid("ai-chat-reasoning")} open={phase === "thinking" || !streaming} className="mb-2 rounded-md border border-zinc-800 bg-zinc-950/70 px-2 py-1.5">
                  <summary id={sid("ai-chat-reasoning-summary")} className="cursor-pointer text-[11px] text-zinc-400">Thinking</summary>
                  <p id={sid("ai-chat-reasoning-text")} className="mt-1 whitespace-pre-wrap text-xs leading-5 text-zinc-400">{reasoning}</p>
                </details>
              ) : null}
              {!streaming ? (
                <div id={sid("ai-chat-waiting")} className="flex items-center gap-2 text-xs text-sky-300" role="status">
                  <Loader2 id={sid("ai-chat-waiting-icon")} size={13} className="animate-spin" />
                  <span id={sid("ai-chat-waiting-label")}>{phaseLabel(phase, reasoning, streaming)}</span>
                  <span id={sid("ai-chat-waiting-dots")} className="agent-pulse text-sky-400">●●●</span>
                </div>
              ) : (
                <div id={sid("ai-chat-streaming-live")} className="max-w-full">
                  <AiChatStreamReveal id={sid("ai-chat-streaming-body")} text={streaming} project={project} />
                  <span id={sid("ai-chat-streaming-caret")} className="ai-chat-caret" aria-hidden="true" />
                </div>
              )}
            </article>
          ) : null}
          {error ? (
            <div id={sid("ai-chat-transcript-error")} className="flex max-w-[92%] items-start gap-2 self-start rounded-2xl rounded-bl-md border border-red-900/70 bg-red-950/40 px-3 py-2" role="alert">
              <p
                id={sid("ai-chat-transcript-error-text")}
                className="min-w-0 flex-1 whitespace-pre-wrap text-red-300"
                style={{ fontSize: "var(--chat-text-size)", lineHeight: "var(--chat-line-height)" }}
              >
                {error}
              </p>
              {canRetry ? (
                <button
                  id={sid("ai-chat-transcript-error-retry")}
                  type="button"
                  title="Retry"
                  onClick={() => void retryLast()}
                  className="rounded p-0.5 text-red-300 hover:bg-red-900/40"
                >
                  <RotateCcw id={sid("ai-chat-transcript-error-retry-icon")} size={12} />
                </button>
              ) : null}
              <button
                id={sid("ai-chat-transcript-error-dismiss")}
                type="button"
                title="Dismiss"
                aria-label="Dismiss error"
                onClick={clearError}
                className="rounded p-0.5 text-red-300 hover:bg-red-900/40"
              >
                <X id={sid("ai-chat-transcript-error-dismiss-icon")} size={12} />
              </button>
            </div>
          ) : null}
          <div id={sid("ai-chat-transcript-end")} />
        </div>
      </div>
      {away ? (
        <button
          id={sid("ai-chat-jump-latest")}
          type="button"
          title="Jump to latest"
          onClick={jumpLatest}
          className="absolute right-3 bottom-3 flex items-center gap-1 rounded-full border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-200 shadow-lg hover:bg-zinc-800"
        >
          <ArrowDown id={sid("ai-chat-jump-latest-icon")} size={12} />
          Latest
        </button>
      ) : null}
    </div>
  );
}
