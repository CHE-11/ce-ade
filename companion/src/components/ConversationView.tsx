import { useState, useLayoutEffect, useRef } from "react";
import { ChatMarkdown } from "./ChatMarkdown";
import { ArrowUp, ArrowDown, Copy, ListPlus } from "lucide-react";
import { AttentionActions } from "./AttentionActions";
import { focusComposerOnTap } from "../hooks/useMobileViewport";
import type { ApprovalAsk, Chat, Request } from "../lib/catalog";

function CopyText({ text, label }: { text: () => string; label: string }) {
  const [status, set] = useState("");
  return (
    <button
      className="copy"
      aria-label={label}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text());
          set("Copied");
        } catch {
          set("Select to copy");
        }
      }}
    >
      <Copy size={14} />
      {status || label}
    </button>
  );
}
function Code({ children }: { children?: React.ReactNode }) {
  const ref = useRef<HTMLPreElement>(null);
  return (
    <>
      <pre ref={ref}>{children}</pre>
      <CopyText label="Copy code" text={() => ref.current?.innerText || ""} />
    </>
  );
}
export function Timeline({
  chat,
  decide,
  send,
  submit,
  load,
  approvalAsk,
  review,
  asking,
}: {
  chat: Chat;
  decide: boolean;
  send: boolean;
  submit: (r: Request) => void;
  load: (limit: number) => void;
  approvalAsk?: ApprovalAsk;
  review?: string;
  asking?: boolean;
}) {
  const area = useRef<HTMLDivElement>(null);
  const anchor = useRef<{ height: number; first: string; count: number } | null>(null);
  const [follow, set] = useState(true);
  const [limit, expand] = useState(60);
  const last = chat.messages?.at(-1)?.text;
  useLayoutEffect(() => {
    const node = area.current;
    const before = anchor.current;
    if (
      node &&
      before &&
      chat.messages &&
      chat.messages.length > before.count &&
      chat.messages[0].text !== before.first
    ) {
      node.scrollTop += node.scrollHeight - before.height;
      anchor.current = null;
    } else if (node && follow) node.scrollTop = node.scrollHeight;
  }, [last, follow, chat.actions.length, chat.messages]);
  useLayoutEffect(() => {
    const node = area.current;
    if (!node || !follow) return;
    const resize = new ResizeObserver(() => {
      if (node.clientHeight && !anchor.current) node.scrollTop = node.scrollHeight;
    });
    resize.observe(node);
    return () => resize.disconnect();
  }, [follow]);
  return (
    <div
      className="thread timeline"
      ref={area}
      onScroll={(e) => {
        const n = e.currentTarget;
        // Only follow at the bottom. scrollTop can be fractional on touch screens.
        set(n.scrollHeight - n.scrollTop - n.clientHeight <= 1);
      }}
    >
      {chat.more && (
        <button
          onClick={() => {
            if (area.current && chat.messages?.length)
              anchor.current = {
                height: area.current.scrollHeight,
                count: chat.messages.length,
                first: chat.messages[0].text,
              };
            set(false);
            expand(limit + 60);
            load(limit + 60);
          }}
        >
          Load earlier messages
        </button>
      )}
      {!chat.messages && !chat.error && <p>Waiting for desktop history…</p>}
      {chat.messages?.slice(-limit).map((m, i) => (
        <article
          key={i}
          style={{ padding: ["user", "You"].includes(m.role) ? "0px 10px" : "unset" }}
          className={["user", "You"].includes(m.role) ? "bubble" : "answer"}
        >
          {chat.segment && chat.segment !== chat.id && !["user", "You"].includes(m.role) &&
            <small className="replyProvider">{m.role}</small>}
          <ChatMarkdown components={{ pre: Code }}>{m.text}</ChatMarkdown>
        </article>
      ))}
      {chat.error && <p id="conversation-error" role="alert">{chat.error}</p>}
      {chat.status === "running" && !chat.actions.length && <p id="conversation-working" role="status">Working…</p>}
      {chat.actions.map((action) => (
        <AttentionActions
          key={action.id}
          action={action}
          id={chat.id}
          allowed={decide}
          canSend={send}
          submit={submit}
          approvalAsk={approvalAsk}
          review={action.kind === "approval" ? review : undefined}
          asking={action.kind === "approval" ? asking : undefined}
        />
      ))}
      {!follow && (
        <button
          className="jump"
          onClick={() => {
            anchor.current = null;
            set(true);
          }}
        >
          <ArrowDown size={14} /> Latest
        </button>
      )}
    </div>
  );
}
export function ChatComposer({
  inputRef,
  draft,
  write,
  send,
  queueing = false,
  disabled,
}: {
  inputRef?: React.RefObject<HTMLTextAreaElement | null>;
  draft: string;
  write: (v: string) => void;
  send: () => void;
  queueing?: boolean;
  disabled: string;
}) {
  const local = useRef<HTMLTextAreaElement>(null);
  const input = inputRef ?? local;
  useLayoutEffect(() => {
    const field = input.current;
    if (!field) return;
    const fit = () => {
      if (!field.clientWidth) return;
      const scroll = field.scrollTop;
      field.style.height = "auto";
      field.style.height = field.scrollHeight + field.offsetHeight - field.clientHeight + "px";
      field.scrollTop = scroll;
    };
    fit();
    // The form also resizes on tab restore and orientation changes.
    let width = field.clientWidth;
    const observer = new ResizeObserver(() => {
      if (width !== field.clientWidth) {
        width = field.clientWidth;
        fit();
      }
    });
    observer.observe(field);
    return () => observer.disconnect();
  }, [draft, input]);
  return (
    <div>
      {disabled && <small>{disabled}</small>}
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          if (draft.trim() && !disabled) send();
        }}
      >
        <textarea
          ref={input}
          rows={1}
          maxLength={32000}
          placeholder={queueing ? "Queue a follow-up…" : "Message…"}
          aria-label="Message"
          onPointerUp={focusComposerOnTap}
          value={draft}
          onChange={(e) => write(e.target.value)}
          onKeyDown={(e) => {
            if (
              e.key === "Enter" &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing &&
              matchMedia("(pointer:fine)").matches
            ) {
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }
          }}
        />
        <button
          type="submit"
          aria-label={queueing ? "Queue message" : "Send message"}
          title={queueing ? "Queue after the current response" : "Send message"}
          className="primary"
          disabled={!!disabled || !draft.trim()}
        >
          {queueing ? <ListPlus size={20} /> : <ArrowUp size={20} />}
        </button>
      </form>
    </div>
  );
}
