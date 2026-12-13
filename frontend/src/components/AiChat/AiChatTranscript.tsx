import { memo, useDeferredValue, useEffect, useLayoutEffect, useRef, useState } from "react";
import { TRANSCRIPT_OVERSCAN, TRANSCRIPT_VIRTUAL_THRESHOLD, transcriptOffset, transcriptWindow } from "@/lib/agent-transcript-rows";
import { observeResize } from "@/lib/observe-resize";
import { registerTranscriptFind } from "@/lib/transcript-find";
import { useAiChat } from "@/lib/stores/ai-chat";
import type { AiChatMessage } from "../../../../types/git";
import { AgentMarkdown } from "../Agent/AgentMarkdown";

type Props = {
  sid: (id: string) => string;
  project: string | null;
};

const AiChatMessageRow = memo(function AiChatMessageRow({
  sid,
  message,
  project,
}: {
  sid: (id: string) => string;
  message: AiChatMessage;
  project: string | null;
}) {
  return (
    <article
      id={sid(`ai-chat-message-${message.id}`)}
      className={message.role === "user" ? "rounded-md bg-zinc-900 px-2.5 py-2" : "px-0.5"}
    >
      <p id={sid(`ai-chat-message-${message.id}-role`)} className="mb-1 text-[10px] font-semibold tracking-wide text-zinc-500 uppercase">
        {message.role === "user" ? "You" : message.role === "error" ? "Error" : "AI Chat"}
      </p>
      {message.attachments.length > 0 ? (
        <p id={sid(`ai-chat-message-${message.id}-attachments`)} className="mb-1 text-[11px] text-zinc-500">
          {message.attachments.map((item) => item.selection ? `Selection from ${item.path}` : item.path).join(", ")}
        </p>
      ) : null}
      {message.role === "error" ? (
        <p id={sid(`ai-chat-message-${message.id}-error`)} className="text-xs text-red-300">{message.text}</p>
      ) : (
        <AgentMarkdown id={sid(`ai-chat-message-${message.id}-body`)} source={message.text} project={project} />
      )}
    </article>
  );
});

function estimateMessageHeight(message: AiChatMessage) {
  const lines = Math.max(1, Math.ceil(message.text.length / 72));
  return 28 + lines * 18 + (message.attachments.length > 0 ? 18 : 0);
}

export function AiChatTranscript({ sid, project }: Props) {
  const conversation = useAiChat((state) => state.conversation);
  const streaming = useAiChat((state) => state.streaming);
  const shownStreaming = useDeferredValue(streaming);
  const error = useAiChat((state) => state.error);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const heightsRef = useRef<Record<string, number>>({});
  const windowStartRef = useRef(0);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewport, setViewport] = useState(480);
  const [gap, setGap] = useState(8);
  const [findOpen, setFindOpen] = useState(false);
  const [heightTick, setHeightTick] = useState(0);
  const messages = conversation?.messages ?? [];

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    setViewport(scroller.clientHeight);
    return observeResize(scroller, () => setViewport(scroller.clientHeight));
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
  }, [messages, shownStreaming, error, heightTick, virtual, conversation?.id, gap, sid]);

  return (
    <div
      id={sid("ai-chat-transcript")}
      ref={scrollRef}
      className="min-h-0 flex-1 overflow-y-auto px-3 py-3"
      style={{ gap: "var(--chat-message-gap)" }}
      onScroll={(event) => {
        const target = event.currentTarget;
        stickRef.current = target.scrollHeight - target.scrollTop - target.clientHeight < 40;
        setScrollTop(target.scrollTop);
        setViewport(target.clientHeight);
      }}
    >
      <div
        id={sid("ai-chat-transcript-column")}
        className="mx-auto flex w-full flex-col"
        style={{ maxWidth: "var(--chat-width)", gap: "var(--chat-message-gap)", paddingTop: windowRange.padTop, paddingBottom: windowRange.padBottom }}
      >
        {messages.length === 0 && !streaming ? (
          <p id={sid("ai-chat-transcript-empty")} className="text-xs leading-5 text-zinc-500">
            Ask a question. Attach a file with @ or add the current selection with Ctrl+L. This chat can read what you attach and cannot change files.
          </p>
        ) : null}
        {messages.slice(windowRange.start, windowRange.end).map((message, offset) => (
          <div id={sid(`ai-chat-row-${message.id}`)} key={message.id} data-ai-chat-row={message.id} data-transcript-row={windowRange.start + offset}>
            <AiChatMessageRow sid={sid} message={message} project={project} />
          </div>
        ))}
        {streaming ? (
          <article id={sid("ai-chat-streaming")} className="px-0.5">
            <p id={sid("ai-chat-streaming-role")} className="mb-1 text-[10px] font-semibold tracking-wide text-zinc-500 uppercase">AI Chat</p>
            <AgentMarkdown id={sid("ai-chat-streaming-body")} source={shownStreaming} project={project} />
          </article>
        ) : null}
        {error ? <p id={sid("ai-chat-transcript-error")} className="text-xs text-red-300" role="alert">{error}</p> : null}
        <div id={sid("ai-chat-transcript-end")} />
      </div>
    </div>
  );
}
