import { useDeferredValue, useEffect, useRef } from "react";
import { AgentMarkdown } from "../Agent/AgentMarkdown";
import { useAiChat } from "@/lib/stores/ai-chat";

type Props = {
  sid: (id: string) => string;
  project: string | null;
};

export function AiChatTranscript({ sid, project }: Props) {
  const conversation = useAiChat((state) => state.conversation);
  const streaming = useAiChat((state) => state.streaming);
  const shownStreaming = useDeferredValue(streaming);
  const error = useAiChat((state) => state.error);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [conversation?.messages.length, shownStreaming, error]);

  const messages = conversation?.messages ?? [];

  return (
    <div id={sid("ai-chat-transcript")} className="min-h-0 flex-1 overflow-y-auto px-3 py-3" style={{ gap: "var(--chat-message-gap)" }}>
      <div id={sid("ai-chat-transcript-column")} className="mx-auto flex w-full flex-col" style={{ maxWidth: "var(--chat-width)", gap: "var(--chat-message-gap)" }}>
        {messages.length === 0 && !streaming ? (
          <p id={sid("ai-chat-transcript-empty")} className="text-xs leading-5 text-zinc-500">
            Ask a question. Attach a file with @ or add the current selection with Ctrl+L. This chat can read what you attach and cannot change files.
          </p>
        ) : null}
        {messages.map((message) => (
          <article
            id={sid(`ai-chat-message-${message.id}`)}
            key={message.id}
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
        ))}
        {streaming ? (
          <article id={sid("ai-chat-streaming")} className="px-0.5">
            <p id={sid("ai-chat-streaming-role")} className="mb-1 text-[10px] font-semibold tracking-wide text-zinc-500 uppercase">AI Chat</p>
            <AgentMarkdown id={sid("ai-chat-streaming-body")} source={shownStreaming} project={project} />
          </article>
        ) : null}
        {error ? <p id={sid("ai-chat-transcript-error")} className="text-xs text-red-300" role="alert">{error}</p> : null}
        <div id={sid("ai-chat-transcript-end")} ref={endRef} />
      </div>
    </div>
  );
}
