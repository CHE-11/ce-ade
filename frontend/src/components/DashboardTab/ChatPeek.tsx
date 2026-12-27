import { ArrowUpRight, Check, CircleX, FileText, Loader2, Play } from "lucide-react";
import { useEffect, useId, useState, type FormEvent } from "react";
import type { RunningAgentTurn } from "../../../../types/agents";
import { AgentMarkdown } from "../Agent/AgentMarkdown";
import { Button } from "../Button";
import { planDetails } from "../../lib/agent-plan";
import { planBuildAction } from "../../lib/agent-work-modes";
import { chatItems, lastExchange, liveChat, sendChatMessage, type ChatRef } from "../../lib/agent/chat-message";
import { toolLabel } from "../../lib/agent-transcript-rows";
import { savedPlans, savedWorkMode, useAgents, type ToolItem } from "../../lib/stores/agents";
import { messageOf } from "../../lib/tree";
import { useClock } from "./clock";
import type { DashboardCard } from "./dashboard-cards";
import { dismissFailure, typeReply, useDashboardState } from "./dashboard-state";
import { holdFocus } from "./focus-row";

type Props = {
  id: string;
  card: DashboardCard;
  /** The turn as the agent service reports it, for chats this window has not loaded. */
  turn: RunningAgentTurn | undefined;
  onOpen: () => void;
};

function Prompt({ id, text }: { id: string; text: string }) {
  if (!text.trim()) return null;
  return (
    <p id={id} className="line-clamp-3 border-l-2 border-zinc-700 pl-3 text-xs [overflow-wrap:anywhere] whitespace-pre-wrap text-zinc-400 select-text" title={text.length > 240 ? text.slice(0, 2000) : undefined}>
      <span id={`${id}-who`} className="sr-only">You asked: </span>{text}
    </p>
  );
}

type Exchange = { status: "loading" } | { status: "ready"; prompt: string; reply: string } | { status: "error"; message: string };

function LastExchange({ id, card, chat }: { id: string; card: DashboardCard; chat: ChatRef }) {
  const [exchange, setExchange] = useState<Exchange>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const { project, agent, session, recordId } = chat;
  useEffect(() => {
    let cancelled = false;
    chatItems({ project, agent, session, recordId }).then(
      (items) => { if (!cancelled) setExchange({ status: "ready", ...lastExchange(items) }); },
      (caught) => { if (!cancelled) setExchange({ status: "error", message: messageOf(caught) }); },
    );
    return () => { cancelled = true; };
    // A finished turn changes the state or the last used time. Then there is a new reply to show.
  }, [project, agent, session, recordId, card.kind, card.lastUsed, attempt]);
  if (exchange.status === "loading") return <p id={`${id}-loading`} className="text-xs text-zinc-500">Loading the last reply…</p>;
  if (exchange.status === "error") {
    return (
      <p id={`${id}-load-error`} role="alert" className="text-xs [overflow-wrap:anywhere] text-red-300">
        The chat could not be read. {exchange.message}{" "}
        <button id={`${id}-retry`} type="button" className="rounded text-zinc-200 underline underline-offset-2 hover:text-zinc-50 focus-visible:outline-1 focus-visible:outline-sky-500" onClick={() => setAttempt(attempt + 1)}>Try again</button>
      </p>
    );
  }
  return (
    <>
      <Prompt id={`${id}-prompt`} text={exchange.prompt} />
      {exchange.reply ? (
        <div id={`${id}-reply-text`} tabIndex={0} role="region" aria-label="Last reply" className="max-h-80 overflow-auto rounded text-[13px] text-zinc-200 select-text focus-visible:outline-1 focus-visible:outline-sky-500">
          <AgentMarkdown id={`${id}-reply-markdown`} source={exchange.reply} project={null} />
        </div>
      ) : card.kind === "failure" ? null : <p id={`${id}-no-reply`} className="text-xs text-zinc-500">{exchange.prompt ? "The agent did not reply with text." : "This chat has no messages yet."}</p>}
    </>
  );
}

const TOOLS_SHOWN = 4;

/** What a running agent is doing, updated every second from what this window already receives. */
function LiveTurn({ id, chat, turn }: { id: string; chat: ChatRef; turn: RunningAgentTurn | undefined }) {
  useClock(1000);
  const live = liveChat(chat);
  const running = live?.running;
  const items = running ? live.items.filter((item) => item.turnId === running.turnId) : [];
  const message = [...items].reverse().find((item) => item.kind === "message" && item.text.trim());
  const tools = items.filter((item): item is ToolItem => item.kind === "tool");
  return (
    <>
      <Prompt id={`${id}-prompt`} text={running?.prompt || turn?.prompt || ""} />
      {tools.length ? (
        <ol id={`${id}-tools`} aria-label="Latest steps" className="space-y-1 text-xs text-zinc-400">
          {tools.length > TOOLS_SHOWN ? <li id={`${id}-tools-earlier`} className="text-zinc-500">{tools.length - TOOLS_SHOWN} earlier {tools.length - TOOLS_SHOWN === 1 ? "step" : "steps"}</li> : null}
          {tools.slice(-TOOLS_SHOWN).map((item, index, shown) => (
            <li id={`${id}-tool-${index}`} key={item.id} className="truncate font-mono text-[11px]" title={toolLabel(item)}>
              <span id={`${id}-tool-${index}-label`} className={index === shown.length - 1 ? "text-zinc-200" : undefined}>{toolLabel(item)}</span>
            </li>
          ))}
        </ol>
      ) : null}
      {message?.kind === "message" ? (
        <div id={`${id}-live-text`} tabIndex={0} role="region" aria-label="Latest text" className="max-h-60 overflow-auto rounded text-[13px] text-zinc-200 select-text focus-visible:outline-1 focus-visible:outline-sky-500">
          <AgentMarkdown id={`${id}-live-markdown`} source={message.text} project={null} />
        </div>
      ) : null}
      {!message && !tools.length ? <p id={`${id}-live-empty`} className="text-xs text-zinc-500">{running ? "The agent has not said anything yet." : "This turn runs in another window. Open the chat to follow it."}</p> : null}
    </>
  );
}

/** A chat opened in place: what was asked, how it ended, and everything needed to carry on without leaving the Dashboard. */
export function ChatPeek({ id, card, turn, onOpen }: Props) {
  const chat: ChatRef = { project: card.projectPath, agent: card.agent, session: card.session, recordId: card.recordId };
  const text = useDashboardState((state) => state.replies[card.key] ?? "");
  const [busy, setBusy] = useState<"send" | "build" | null>(null);
  const [error, setError] = useState("");
  const hint = useId();
  const running = card.kind === "running";
  const plan = card.plan ? liveChat(chat)?.plan ?? savedPlans(chat.project, chat.agent, chat.session).active : undefined;
  const details = plan ? planDetails(plan.markdown) : null;
  const build = planBuildAction(liveChat(chat)?.workMode ?? savedWorkMode(chat.project, chat.agent, chat.session));

  const send = async (kind: "send" | "build") => {
    const message = text.trim();
    if (busy || (kind === "send" && !message)) return;
    setBusy(kind);
    setError("");
    const refocus = holdFocus(id);
    try {
      await sendChatMessage(chat, kind === "build" ? "" : message, kind === "build" ? { plan, build: true } : plan ? { plan } : {});
      if (kind === "send" && useDashboardState.getState().replies[card.key] === text) typeReply(card.key, "");
      refocus();
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(null);
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void send("send");
  };

  return (
    <div id={id} className="space-y-3 border-t border-zinc-800/60 bg-zinc-900/40 px-3 py-3 @lg:pr-4 @lg:pl-9">
      {running ? <LiveTurn id={id} chat={chat} turn={turn} /> : card.draft || !card.recordId
        ? <p id={`${id}-draft`} className="text-xs text-zinc-500">This chat has no messages yet. Open it to write the first one.</p>
        : <LastExchange id={id} card={card} chat={chat} />}

      {card.kind === "failure" ? (
        <p id={`${id}-failure`} className="flex gap-1.5 text-xs [overflow-wrap:anywhere] text-red-300 select-text">
          <CircleX id={`${id}-failure-icon`} size={13} className="mt-0.5 shrink-0" />{card.detail || "The turn failed without a reason."}
        </p>
      ) : null}

      {plan && details ? (
        <section id={`${id}-plan`} aria-labelledby={`${id}-plan-name`} className="overflow-hidden rounded-md border border-zinc-800">
          <header id={`${id}-plan-header`} className="flex flex-wrap items-center gap-2 border-b border-zinc-800 px-3 py-2">
            <FileText id={`${id}-plan-icon`} size={14} className="shrink-0 text-amber-300" />
            <h3 id={`${id}-plan-name`} className="min-w-0 flex-1 truncate text-[13px] font-medium text-zinc-100">{details.name}</h3>
            {details.total ? <span id={`${id}-plan-steps`} className="shrink-0 text-xs text-zinc-400 tabular-nums">{details.done ? `${details.done} of ${details.total} steps done` : `${details.total} steps`}</span> : null}
            <Button id={`${id}-plan-build`} size="xs" variant="primary" disabled={build.disabled || busy !== null || running} title={build.title} onClick={() => void send("build")}>
              {busy === "build" ? <Loader2 id={`${id}-plan-build-busy`} size={12} className="motion-safe:animate-spin" /> : <Play id={`${id}-plan-build-icon`} size={12} />}
              {details.done ? "Resume" : "Build"}
            </Button>
          </header>
          <div id={`${id}-plan-text`} tabIndex={0} role="region" aria-label="Plan" className="max-h-72 overflow-auto px-3 py-2 text-[13px] text-zinc-200 select-text focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-sky-500">
            <AgentMarkdown id={`${id}-plan-markdown`} source={plan.markdown} project={null} />
          </div>
        </section>
      ) : null}

      {error ? <p id={`${id}-error`} role="alert" className="text-xs [overflow-wrap:anywhere] text-red-300">{error}</p> : null}

      {running || card.draft || !card.recordId ? null : (
        <form id={`${id}-form`} onSubmit={submit} className="flex items-end gap-2">
          <textarea
            id={`${id}-reply`}
            rows={1}
            value={text}
            aria-label={`Reply to ${card.title}`}
            aria-describedby={hint}
            placeholder={plan ? "Ask for changes to the plan…" : card.kind === "failure" ? "Tell the agent how to continue…" : "Reply to continue this chat…"}
            disabled={busy !== null}
            onChange={(event) => typeReply(card.key, event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
              event.preventDefault();
              if (!event.repeat) void send("send");
            }}
            className="field-sizing-content max-h-40 min-h-8 min-w-0 flex-1 resize-none rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-[13px] leading-[18px] text-zinc-100 outline-none placeholder:text-zinc-500 focus:border-sky-500 disabled:opacity-60"
          />
          <span id={hint} className="sr-only">Press Enter to send and Shift+Enter for a new line.</span>
          <Button id={`${id}-send`} type="submit" variant={plan ? "secondary" : "primary"} disabled={!text.trim() || busy !== null} title="Send (Enter)">
            {busy === "send" ? <Loader2 id={`${id}-send-busy`} size={13} className="motion-safe:animate-spin" /> : null}Send
          </Button>
        </form>
      )}

      <div id={`${id}-actions`} className="flex flex-wrap items-center gap-1 text-xs">
        <Button id={`${id}-open`} size="xs" variant="ghost" onClick={onOpen}><ArrowUpRight id={`${id}-open-icon`} size={13} />Open chat</Button>
        {!plan && card.kind === "attention" ? (
          <Button
            id={`${id}-seen`} size="xs" variant="ghost"
            onClick={() => {
              const refocus = holdFocus(id);
              useAgents.getState().markSeen(chat.project, chat.agent, chat.session);
              refocus();
            }}
          ><Check id={`${id}-seen-icon`} size={13} />Mark as read</Button>
        ) : null}
        {card.kind === "failure" && card.cause !== null ? (
          <Button
            id={`${id}-dismiss`} size="xs" variant="ghost"
            onClick={() => {
              const refocus = holdFocus(id);
              dismissFailure(card.key, card.cause!);
              refocus();
            }}
          ><Check id={`${id}-dismiss-icon`} size={13} />Dismiss</Button>
        ) : null}
      </div>
    </div>
  );
}
