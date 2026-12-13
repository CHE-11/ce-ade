import { Brain, ChevronDown, ChevronRight, CircleCheck, CircleDashed, Clock, Film, Loader2, MessageCircle, Pencil, RotateCcw, ShieldAlert, ShieldCheck, TriangleAlert, Undo2 } from "lucide-react";
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AcpPlanEntry, AgentAttachment } from "../../../../types/agents";
import { contextMentionToken, mentionSpans } from "../../lib/agent-mentions";
import { cn } from "../../lib/cn";
import { completionNote } from "../../lib/agent-completion";
import { fileName } from "../../lib/paths";
import { TURN_LABELS, useAgents, type SessionState, type TranscriptItem } from "../../lib/stores/agents";
import { useEditor } from "../../lib/stores/editor";
import { useSettings } from "../../lib/stores/settings";
import { Button } from "../Button";
import { AgentMarkdown } from "./AgentMarkdown";
import { MentionText } from "./MentionChip";
import { ToolCallCard } from "./ToolCallCard";

const ALLOW_ALL_POLICY = JSON.stringify({ defaultAction: "approve" });
const PERMISSION_QUESTION = /\b(?:may|can|could|should) i (?:run|execute|use|read|open|access|edit|write|modify|delete|install|download|search)\b|\bwould you (?:allow|like me to)\b|\bdo you (?:allow|want me to)\b/i;

type Props = {
  session: SessionState;
  project: string | null;
  logs: Record<string, { stream: string; line: string }[]>;
  onRetry: (text: string, policyOverride: string | null, context: Extract<TranscriptItem, { kind: "user" }>["context"], media: AgentAttachment[]) => void;
  onOpenDiff: (path: string) => void;
  /** Prefix so a docked chat and an editor chat can be mounted together. */
  scope?: string;
};

function formatDuration(ms: number) {
  if (ms < 1000) return `${ms} ms`;
  const seconds = Math.round(ms / 100) / 10;
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;
}

function Thought({ id, text, live }: { id: string; text: string; live: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <div id={id} className="text-xs text-zinc-500">
      <button id={`${id}-toggle`} type="button" onClick={() => setOpen((current) => !current)} className="flex items-center gap-1 hover:text-zinc-300">
        {open ? <ChevronDown id={`${id}-chevron`} size={12} /> : <ChevronRight id={`${id}-chevron`} size={12} />}
        <Brain id={`${id}-icon`} size={12} className={live ? "agent-pulse" : undefined} />
        <span id={`${id}-label`}>{live ? "Thinking…" : "Thought"}</span>
      </button>
      {open ? (
        <p id={`${id}-text`} className="mt-1 border-l border-zinc-800 pl-3 whitespace-pre-wrap text-zinc-500 italic">
          {text}
        </p>
      ) : null}
    </div>
  );
}

function Plan({ id, entries }: { id: string; entries: AcpPlanEntry[] }) {
  const done = entries.filter((entry) => entry.status === "completed").length;
  return (
    <div id={id} className="rounded-md border border-zinc-800 bg-zinc-900/60 px-2.5 py-2 text-xs">
      <p id={`${id}-title`} className="mb-1 font-medium text-zinc-300">
        Plan · {done}/{entries.length}
      </p>
      <ul id={`${id}-list`} className="flex flex-col gap-0.5">
        {entries.map((entry, index) => (
          <li id={`${id}-entry-${index}`} key={index} className="flex items-start gap-1.5">
            {entry.status === "completed" ? (
              <CircleCheck id={`${id}-entry-icon-${index}`} size={12} className="mt-0.5 shrink-0 text-emerald-400" />
            ) : entry.status === "in_progress" ? (
              <Loader2 id={`${id}-entry-icon-${index}`} size={12} className="mt-0.5 shrink-0 animate-spin text-sky-300" />
            ) : (
              <CircleDashed id={`${id}-entry-icon-${index}`} size={12} className="mt-0.5 shrink-0 text-zinc-600" />
            )}
            <span id={`${id}-entry-text-${index}`} className={cn("text-zinc-300", entry.status === "completed" && "text-zinc-500 line-through")}>
              {entry.content}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The conversation for one session. Follows new output while the user is scrolled to the bottom. */
export const AgentTranscript = memo(function AgentTranscript({ session, project, logs, onRetry, onOpenDiff, scope = "" }: Props) {
  const sid = (id: string) => (scope ? `${scope}-${id}` : id);
  const permissionMode = useSettings((state) => state.agents.permissionMode);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const scrollSession = useRef(session.key);
  const [expandedLogs, setExpandedLogs] = useState<Record<string, boolean>>({});
  const [expandedRuns, setExpandedRuns] = useState<Record<string, boolean>>({});
  const runningTurn = session.running?.turnId ?? null;

  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (scroller && stickRef.current) scroller.scrollTop = scroller.scrollHeight;
  }, [session.items, runningTurn]);

  useEffect(() => {
    if (scrollSession.current !== session.key) {
      scrollSession.current = session.key;
      stickRef.current = true;
    }
  }, [session.key]);

  const items = session.items;
  const lastThoughtIndex = items.reduce((last, item, index) => (item.kind === "thought" ? index : last), -1);

  const renderItem = (item: TranscriptItem, index: number, showCompletionNote = true) => {
    const id = `agent-item-${item.id.replace(/[^\w-]/g, "_")}`;
    switch (item.kind) {
            case "user": {
              const mentioned = new Set(mentionSpans(item.text).map((span) => span.token));
              const attached = item.context.filter((entry) => {
                const token = contextMentionToken(entry);
                return token == null || !mentioned.has(token);
              });
              const rewind = (mode: "edit" | "keep") => void useAgents.getState().rewindChat(item.id, mode, { agent: session.agent, session: session.name });
              return (
                <div id={id} key={item.id} data-chat-user={item.id} className="group relative flex max-w-[92%] flex-col gap-1 self-end">
                  {item.media.length > 0 ? (
                    <div id={`${id}-media`} className="flex flex-wrap justify-end gap-1">
                      {item.media.map((file, index) => (
                        <span id={`${id}-media-${index}`} key={`${file.path}:${index}`} className="flex items-center gap-1 rounded bg-zinc-800 px-1.5 py-0.5 text-[10.5px] text-zinc-300" title={file.path}>
                          {file.kind === "video" ? <Film id={`${id}-media-icon-${index}`} size={11} className="shrink-0 text-sky-300" /> : null}
                          <span id={`${id}-media-name-${index}`} className="max-w-40 truncate font-mono">
                            {file.name}
                          </span>
                        </span>
                      ))}
                    </div>
                  ) : null}
                  {attached.length > 0 ? (
                    <div id={`${id}-context`} className="flex flex-wrap justify-end gap-1">
                      {attached.map((context) => {
                        if (context.page) {
                          return (
                            <span
                              id={`${id}-context-${context.id}`}
                              key={context.id}
                              className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10.5px] text-sky-300"
                              title={`${context.page.selector}\n${context.page.url}`}
                            >
                              {context.page.name}
                            </span>
                          );
                        }
                        if (context.chat) {
                          return (
                            <span
                              id={`${id}-context-${context.id}`}
                              key={context.id}
                              className="inline-flex items-center gap-1 rounded bg-zinc-800 px-1.5 py-0.5 text-[10.5px] text-sky-300"
                              title={`${context.chat.agent} · ${context.chat.session}`}
                            >
                              <MessageCircle id={`${id}-context-icon-${context.id}`} size={11} className="shrink-0" />
                              {context.chat.title.trim() || context.chat.session}
                            </span>
                          );
                        }
                        const range = context.startLine ? `:${context.startLine}${context.endLine && context.endLine !== context.startLine ? `-${context.endLine}` : ""}` : "";
                        const path = context.folder ? `${context.path.replace(/\/+$/, "")}/` : context.path;
                        const label = `${fileName(context.path)}${context.folder ? "/" : ""}${range}`;
                        return context.folder ? (
                          <span id={`${id}-context-${context.id}`} key={context.id} title={path} className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10.5px] text-sky-300">
                            {label}
                          </span>
                        ) : (
                          <button
                            id={`${id}-context-${context.id}`}
                            key={context.id}
                            type="button"
                            title={path}
                            onClick={() => useEditor.getState().openFile(context.path, { line: context.startLine ?? undefined, column: 1, preview: true })}
                            className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10.5px] text-sky-300 hover:bg-zinc-700"
                          >
                            {label}
                          </button>
                        );
                      })}
                    </div>
                  ) : null}
                  {item.text ? (
                    <p
                      id={`${id}-text`}
                      className="rounded-lg rounded-br-sm bg-sky-600/20 px-3 py-2 whitespace-pre-wrap text-zinc-100"
                      style={{ fontSize: "var(--chat-text-size)", lineHeight: "var(--chat-line-height)" }}
                    >
                      <MentionText id={`${id}-text`} text={item.text} />
                    </p>
                  ) : null}
                  <div id={`${id}-actions`} className="pointer-events-none absolute top-full right-0 z-10 flex justify-end gap-1 pt-0.5 opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100">
                    <button
                      id={`${id}-edit`}
                      type="button"
                      title="Edit this message and continue from here"
                      aria-label="Edit this message"
                      disabled={Boolean(session.running)}
                      onClick={() => rewind("edit")}
                      className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-30"
                    >
                      <Pencil id={`${id}-edit-icon`} size={11} />
                      <span id={`${id}-edit-label`}>Edit</span>
                    </button>
                    <button
                      id={`${id}-revert`}
                      type="button"
                      title="Drop the reply and everything after this message"
                      aria-label="Revert to this message"
                      disabled={Boolean(session.running)}
                      onClick={() => rewind("keep")}
                      className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-30"
                    >
                      <Undo2 id={`${id}-revert-icon`} size={11} />
                      <span id={`${id}-revert-label`}>Revert</span>
                    </button>
                  </div>
                </div>
              );
            }
            case "message":
              {
                const resultItem = items.find((entry) => entry.kind === "result" && entry.turnId === item.turnId);
                const askedToAct = PERMISSION_QUESTION.test(item.text);
                return (
                  <div id={id} key={item.id} className="flex flex-col items-start gap-1.5">
                    <AgentMarkdown id={`${id}-body`} source={item.text} project={project} />
                    {askedToAct && resultItem?.kind === "result" && resultItem.result.status === "done" ? (
                      <Button id={`${id}-allow`} size="xs" variant="primary" onClick={() => onRetry(resultItem.prompt, ALLOW_ALL_POLICY, resultItem.context, resultItem.media)}>
                        <ShieldCheck id={`${id}-allow-icon`} size={12} />
                        Allow and retry
                      </Button>
                    ) : null}
                  </div>
                );
              }
            case "thought":
              return <Thought key={item.id} id={id} text={item.text} live={item.turnId === runningTurn && index === lastThoughtIndex && index === items.length - 1} />;
            case "tool":
              return <ToolCallCard key={item.id} item={item} project={project} onOpenDiff={onOpenDiff} agent={session.agent} session={session.name} />;
            case "plan":
              return <Plan key={item.id} id={id} entries={item.entries} />;
            case "permission":
              return (
                <div id={id} key={item.id} className="flex items-center gap-1.5 text-xs text-amber-300">
                  <ShieldAlert id={`${id}-icon`} size={13} />
                  <span id={`${id}-text`}>{item.title} asked for permission. The current permission mode decided it.</span>
                </div>
              );
            case "result": {
              const { result } = item;
              const note = showCompletionNote ? completionNote(items, index) : null;
              const ok = result.status === "done";
              const showLogs = expandedLogs[item.id];
              const turnLogs = logs[result.turnId] ?? [];
              return (
                <div id={id} key={item.id} className="flex flex-col gap-1.5">
                  {note ? (
                    <div id={`${id}-completion-note`} className="rounded-md border border-zinc-800 px-3 py-2 text-sm text-zinc-300">
                      <span className="mb-1 block text-[10px] text-zinc-500">ce-ade completion note</span>
                      <p>{note}</p>
                    </div>
                  ) : null}
                  <div id={`${id}-line`} className="flex items-center gap-2 text-[11px] text-zinc-500">
                    <span id={`${id}-rule-left`} className="h-px flex-1 bg-zinc-800" />
                    {ok ? (
                      <CircleCheck id={`${id}-icon`} size={11} className="text-emerald-500" />
                    ) : result.status === "cancelled" ? (
                      <Clock id={`${id}-icon`} size={11} />
                    ) : (
                      <TriangleAlert id={`${id}-icon`} size={11} className="text-amber-400" />
                    )}
                    <span id={`${id}-label`}>
                      {TURN_LABELS[result.status]}
                      {result.stopReason && result.stopReason !== "end_turn" ? ` · ${result.stopReason}` : ""} · {formatDuration(item.durationMs)}
                    </span>
                    <span id={`${id}-rule-right`} className="h-px flex-1 bg-zinc-800" />
                  </div>
                  {!ok && result.status !== "cancelled" ? (
                    <div id={`${id}-error`} className="rounded-md border border-amber-500/30 bg-amber-500/5 px-2.5 py-2 text-xs text-amber-100">
                      <p id={`${id}-message`} className="whitespace-pre-wrap">
                        {result.message ?? "The agent stopped with an error."}
                      </p>
                      <div id={`${id}-actions`} className="mt-2 flex flex-wrap gap-1.5">
                        {result.status === "permissionDenied" && permissionMode !== "read-project-strict" ? (
                          <Button id={`${id}-allow`} size="xs" variant="primary" onClick={() => onRetry(item.prompt, ALLOW_ALL_POLICY, item.context, item.media)}>
                            <ShieldCheck id={`${id}-allow-icon`} size={12} />
                            Allow and retry
                          </Button>
                        ) : null}
                        <Button id={`${id}-retry`} size="xs" onClick={() => onRetry(item.prompt, null, item.context, item.media)}>
                          <RotateCcw id={`${id}-retry-icon`} size={12} />
                          Retry
                        </Button>
                        {result.stderr || turnLogs.length > 0 ? (
                          <Button id={`${id}-logs`} size="xs" variant="ghost" onClick={() => setExpandedLogs((current) => ({ ...current, [item.id]: !current[item.id] }))}>
                            {showLogs ? "Hide details" : "Show details"}
                          </Button>
                        ) : null}
                      </div>
                      {showLogs ? (
                        <pre id={`${id}-stderr`} className="mt-2 max-h-48 overflow-auto rounded bg-zinc-950 px-2 py-1.5 font-mono text-[10.5px] whitespace-pre-wrap text-zinc-400">
                          {[result.argv.length > 0 ? `$ ${result.argv.join(" ")}` : "", result.stderr, ...turnLogs.map((log) => `[${log.stream}] ${log.line}`)]
                            .filter(Boolean)
                            .join("\n")}
                        </pre>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              );
            }
          }
  };

  const renderedItems = [];
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (item.kind !== "user") {
      renderedItems.push(renderItem(item, index));
      continue;
    }
    renderedItems.push(renderItem(item, index));
    let endIndex = index + 1;
    while (endIndex < items.length && items[endIndex].kind !== "user" && items[endIndex].turnId === item.turnId) endIndex += 1;
    const lastIndex = endIndex - 1;
    const result = items[lastIndex];
    if (lastIndex <= index || (result.kind !== "result" && item.turnId !== "history")) continue;
    const hasResult = result.kind === "result";

    let summaryIndex = hasResult ? lastIndex - 1 : lastIndex;
    while (summaryIndex > index) {
      const candidate = items[summaryIndex];
      if (candidate.kind === "message" && candidate.text.trim()) break;
      summaryIndex -= 1;
    }
    const hasSummary = summaryIndex > index && items[summaryIndex].kind === "message";
    const detailCount = lastIndex - index - (hasResult ? 1 : 0) - (hasSummary ? 1 : 0);
    const groupKey = hasResult ? result.id : item.id;
    const open = Boolean(expandedRuns[groupKey]);
    const runId = sid(`agent-run-${groupKey.replace(/[^\w-]/g, "_")}`);
    renderedItems.push(
      <div id={runId} key={groupKey} className="flex flex-col gap-2 rounded-lg border border-zinc-800 bg-zinc-900/30 px-3 py-2.5">
        <div id={`${runId}-summary`} className="flex flex-col gap-1.5">
          <span id={`${runId}-heading`} className="text-[10px] font-medium tracking-wide text-zinc-500 uppercase">Run summary</span>
          {hasSummary ? renderItem(items[summaryIndex], summaryIndex) : (
            <p id={`${runId}-fallback`} className="text-sm text-zinc-300">
              {hasResult && result.result.status === "cancelled"
                ? "This run was cancelled. Some work may be incomplete."
                : hasResult && result.result.status !== "done"
                  ? result.result.message ?? `This run ${TURN_LABELS[result.result.status].toLowerCase()}.`
                  : detailCount > 0
                    ? "This run ended without a final summary. Expand actions to review what happened."
                    : "This run ended without a final summary."}
            </p>
          )}
          {hasResult ? renderItem(result, lastIndex, false) : null}
        </div>
        {detailCount > 0 ? (
          <>
            <button
              id={`${runId}-toggle`}
              type="button"
              aria-expanded={open}
              aria-controls={`${runId}-details`}
              onClick={() => setExpandedRuns((current) => ({ ...current, [groupKey]: !current[groupKey] }))}
              className="flex items-center gap-1.5 self-start text-xs text-zinc-400 hover:text-zinc-200"
            >
              {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              {open ? "Hide" : "Show"} actions ({detailCount})
            </button>
            {open ? (
              <div id={`${runId}-details`} className="flex flex-col gap-2 border-t border-zinc-800 pt-2">
                {items.slice(index + 1, hasResult ? lastIndex : endIndex).map((entry, offset) => index + 1 + offset === summaryIndex ? null : renderItem(entry, index + 1 + offset))}
              </div>
            ) : null}
          </>
        ) : null}
      </div>,
    );
    index = lastIndex;
  }

  return (
    <div
      id={sid("agent-transcript")}
      ref={scrollRef}
      onScroll={(event) => {
        const target = event.currentTarget;
        stickRef.current = target.scrollHeight - target.scrollTop - target.clientHeight < 40;
      }}
      className="min-h-0 flex-1 overflow-y-auto px-3 py-3"
    >
      {items.length === 0 && !session.running ? (
        <div id={sid("agent-transcript-empty")} className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
          <p id={sid("agent-transcript-empty-title")} className="text-sm font-medium text-zinc-300">
            Ask {session.agent} about this project
          </p>
          <p id={sid("agent-transcript-empty-copy")} className="text-xs text-zinc-500">
            Type @ to attach files, paste or drop an image or video, or / for plan, ask, and skills. Press Ctrl+L in the editor to add a selection. Rules in .ce-ade/rules.md are sent with every message. Paths in .ce-ade/.agent_ignore or .agentignore are hidden from the agent.
          </p>
        </div>
      ) : null}
      <div id={sid("agent-transcript-items")} className="flex flex-col" style={{ gap: "var(--chat-message-gap)" }}>
        {renderedItems}
        {session.running ? (
          <div id={sid("agent-working")} className="flex items-center gap-2 text-xs text-violet-300">
            <Loader2 id={sid("agent-working-icon")} size={12} className="animate-spin" />
            <span id={sid("agent-working-label")}>{session.running.cancelling ? "Cancelling…" : `${session.agent} is working…`}</span>
          </div>
        ) : null}
      </div>
    </div>
  );
});
