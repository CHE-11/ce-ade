import { SwarmRunCard } from "./SwarmRunCard";
import { assignmentText, decisionText } from "./Orchestrator/orchestrator-transcript";
import { CheapRunCard } from "./CheapRunCard";
import { buildLayout, layoutBlock, rowOffset, visibleRange, type TranscriptLayout } from "../../lib/transcript-layout";
import { profiling, sample } from "../../lib/performance/profiler";
import { markTurn } from "../../lib/performance/agent-timing";
import { ArrowDown, Brain, ChevronDown, ChevronRight, CircleCheck, CircleDashed, Clock, Film, Loader2, MessageCircle, Network, RotateCcw, ShieldAlert, TriangleAlert } from "lucide-react";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction, type ReactNode } from "react";
import {
  estimateTranscriptHeight,
  createTranscriptSearch,
  indexTranscript,
  groupTranscript,
  startupWarning,
  activitySummary,
  type TranscriptGroup,
} from "../../lib/agent-transcript-rows";
import { observeResize } from "../../lib/observe-resize";
import { registerTranscriptFind } from "../../lib/transcript-find";
import type { AcpPlanEntry, AgentAttachment } from "../../../../types/agents";
import { contextMentionToken, mentionSpans } from "../../lib/agent-mentions";
import { cn } from "../../lib/cn";
import { completionNote } from "../../lib/agent-completion";
import { runImages } from "../../lib/chat-images";
import { fileName } from "../../lib/paths";
import { planDetails, planReply } from "../../lib/agent-plan";
import { planBuildAction } from "../../lib/agent-work-modes";
import { savedPlans, TURN_LABELS, useAgents, type SessionState, type TranscriptItem } from "../../lib/stores/agents";
import { useCommandClock } from "../../lib/useCommandClock";
import { useEditor } from "../../lib/stores/editor";
import { Button } from "../Button";
import { parseReport } from "../../lib/security-test";
import { SecurityTestReport } from "./SecurityTestReport";
import { AgentMarkdown } from "./AgentMarkdown";
import { AttachmentPreviewButton } from "./AttachmentPreviewButton";
import { ChatImage } from "./ChatImage";
import { ToolCallCard } from "./ToolCallCard";

function MessageIncludes({ id, kind, names, count = names?.length }: { id: string; kind: "rule" | "skill"; names?: string[]; count?: number }) {
  if (count === undefined) return null;
  const label = count === 0 ? `No ${kind}s included` : `${count} ${kind}${count === 1 ? "" : "s"} included`;
  if (!names?.length) {
    return <span id={id} className="ml-auto block w-fit px-1 py-0.5 text-[11px] text-zinc-400">{label}</span>;
  }
  return (
    <details id={id} className="group/includes ml-auto w-fit max-w-full text-xs text-zinc-400">
      <summary
        id={id + "-toggle"}
        className="ml-auto flex w-fit cursor-pointer list-none items-center gap-1 rounded px-1 py-0.5 text-[11px] hover:bg-zinc-800 hover:text-zinc-200 focus-visible:outline-2 focus-visible:outline-sky-400"
      >
        <ChevronRight id={id + "-arrow"} aria-hidden size={12} className="group-open/includes:rotate-90" />
        {label}
      </summary>
      <ul id={id + "-list"} className="mt-1 max-h-40 overflow-y-auto border-l border-zinc-700 pl-2 text-zinc-300">
        {names.map((name, index) => (
          <li id={id + "-" + index} key={index} className="py-0.5 [overflow-wrap:anywhere]">{name}</li>
        ))}
      </ul>
    </details>
  );
}

type Props = {
  session: SessionState;
  remote?: boolean;
  onLoadEarlier?: () => void;
  runSummary?: React.ReactElement;
  project: string | null;
  onRetry: (text: string, policyOverride: string | null, context: Extract<TranscriptItem, { kind: "user" }>["context"], media: AgentAttachment[]) => void;
  onOpenDiff: (path: string) => void;
  /** Prefix so a docked chat and an editor chat can be mounted together. */
  scope?: string;
  visible?: boolean;
};

function TurnError({ id, item, showLogs, onRetry, setExpandedLogs }: {
  id: string;
  item: Extract<TranscriptItem, { kind: "result" }>;
  showLogs: boolean;
  onRetry: Props["onRetry"];
  setExpandedLogs: Dispatch<SetStateAction<Record<string, boolean>>>;
}) {
  const { result } = item;
  const turnLogs = useAgents(state => showLogs ? state.logs[result.turnId] : undefined) ?? [];
  const hasLogs = useAgents(state => Boolean(state.logs[result.turnId]?.length));
  return (
    <div id={`${id}-error`} className="rounded-md border border-amber-500/30 bg-amber-500/5 px-2.5 py-2 text-xs text-amber-100">
      <p id={`${id}-message`} className="whitespace-pre-wrap">
        {result.message ?? "The agent stopped with an error."}
      </p>
      <div id={`${id}-actions`} className="mt-2 flex flex-wrap gap-1.5">
        <Button id={`${id}-retry`} size="xs" onClick={() => onRetry(item.prompt, null, item.context, item.media)}>
          <RotateCcw id={`${id}-retry-icon`} size={12} />
          Retry
        </Button>
        {result.stderr || hasLogs ? (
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
  );
}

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

function ActivityGroup({ id, items, open, live, onToggle, children }: {
  id: string;
  items: Extract<TranscriptGroup, { kind: "activity" }>["items"];
  open: boolean;
  live: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const tools = items.filter((item) => item.kind === "tool");
  const failed = tools.filter((tool) => tool.status === "failed").length;
  const active = live || tools.some((tool) => tool.status === "pending" || tool.status === "in_progress");
  return (
    <div id={id} className="flex min-w-0 flex-col gap-2">
      <button
        id={id + "-toggle"}
        type="button"
        aria-expanded={open}
        aria-controls={id + "-details"}
        onClick={onToggle}
        className="flex items-center gap-1.5 self-start rounded text-xs text-zinc-400 hover:text-zinc-200 focus-visible:outline-2 focus-visible:outline-sky-400"
      >
        {open ? <ChevronDown id={id + "-chevron"} size={13} /> : <ChevronRight id={id + "-chevron"} size={13} />}
        <span id={id + "-label"}>{activitySummary(items)}</span>
        {active ? <Loader2 id={id + "-running"} size={12} aria-label="Running" className="animate-spin text-sky-300 motion-reduce:animate-none" /> : null}
        {failed > 0 ? <span id={id + "-failed"} className="text-red-400">{failed} failed</span> : null}
      </button>
      {open ? <div id={id + "-details"} className="flex flex-col gap-2 border-l border-zinc-800 pl-3">{children}</div> : null}
    </div>
  );
}

// Store updates replace changed items. Compare references before building JSX
// so streaming tool output never needs to be serialized into the DOM.
const StableRow = memo(function StableRow({ id, render }: { id: string; deps: unknown[]; render: () => ReactNode }) {
  return <div id={id}>{render()}</div>;
}, (a, b) => a.id === b.id && a.deps.length === b.deps.length && a.deps.every((value, i) => value === b.deps[i]));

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

const RUN_IMAGES = 6;
/** Each row can hold a long Markdown reply, so a chat that opens at its end only builds the rows near it. */
const VIRTUAL_ROWS = 10;

/** A finished run folds its steps away. The screenshots it took stay in sight. */
function RunImages({ id, sources, project }: { id: string; sources: string[]; project: string | null }) {
  if (!sources.length) return null;
  const hidden = sources.length - RUN_IMAGES;
  return (
    <div id={id} role="group" aria-label="Images from this run" className="flex flex-wrap items-end gap-1.5">
      {sources.slice(-RUN_IMAGES).map(src => <ChatImage key={src} src={src} project={project} small />)}
      {hidden > 0 ? <span id={id + "-more"} className="text-xs text-zinc-400">{hidden} more in actions</span> : null}
    </div>
  );
}

type ViewState = {
  top: number; stick: boolean; runs: Record<string, boolean>; logs: Record<string, boolean>;
  activity: Record<string, boolean>; heights: Record<string, number>;
};
const views = new Map<string, ViewState>();

/** The conversation for one session. Follows new output while the user is scrolled to the bottom. */
import { TurnChangesSummary } from "./TurnChangesSummary";

export const AgentTranscript = memo(function AgentTranscript({ session, project, remote = false, onLoadEarlier, onRetry, onOpenDiff, runSummary, scope = "", visible = true }: Props) {
  const sid = (id: string) => (scope ? `${scope}-${id}` : id);
  const scrollRef = useRef<HTMLDivElement>(null);
  const anchor = useRef<{ key: string; y: number; items: TranscriptItem[] } | null>(null);
  const [showLoading, setShowLoading] = useState(false);
  useEffect(() => {
    if (!visible || !session.readingHistory) { setShowLoading(false); return; }
    const timer = window.setTimeout(() => setShowLoading(true), 150);
    return () => window.clearTimeout(timer);
  }, [session.readingHistory, visible, session.key]);
  const viewKey = JSON.stringify([project, scope, session.key, session.recordId]);
  const [saved] = useState(() => views.get(viewKey));
  const stickRef = useRef(saved?.stick ?? true);
  const [awayFromBottom, setAwayFromBottom] = useState(false);
  const scrollSession = useRef(session.key);
  const now = useCommandClock(Boolean(session.running) && visible);
  const [expandedLogs, setExpandedLogs] = useState<Record<string, boolean>>(saved?.logs ?? {});
  const [expandedRuns, setExpandedRuns] = useState<Record<string, boolean>>(saved?.runs ?? {});
  const [expandedActivity, setExpandedActivity] = useState<Record<string, boolean>>(saved?.activity ?? {});
  const [scrollTop, setScrollTop] = useState(saved?.top ?? 0);
  const [viewport, setViewport] = useState(480);
  const [gap, setGap] = useState(8);
  const heightsRef = useRef<Record<string, number>>(saved?.heights ?? {});
  const [heightTick, setHeightTick] = useState(0);
  const windowStartRef = useRef(0);
  const savedScrollTopRef = useRef(saved?.top ?? 0);
  const prevVisibleRef = useRef(false);
  useLayoutEffect(() => () => {
    views.delete(viewKey);
    views.set(viewKey, { top: savedScrollTopRef.current, stick: stickRef.current,
      runs: expandedRuns, logs: expandedLogs, activity: expandedActivity, heights: heightsRef.current });
    if (views.size > 48) views.delete(views.keys().next().value!);
  }, [viewKey, expandedRuns, expandedLogs, expandedActivity]);
  const runningTurn = session.running?.turnId ?? null;

  useEffect(() => {
    if (scrollSession.current !== session.key) {
      scrollSession.current = session.key;
      stickRef.current = true;
      heightsRef.current = {};
      cachedLayout.current = undefined;
      setHeightTick(tick => tick + 1);
      savedScrollTopRef.current = 0;
      setScrollTop(0);
      setAwayFromBottom(false);
    }
  }, [session.key]);

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller || !visible) return;
    if (scroller.clientHeight > 0) setViewport(scroller.clientHeight);
    return observeResize(scroller, () => {
      if (scroller.clientHeight > 0) setViewport(scroller.clientHeight);
    });
  }, [session.key, visible]);

  const items = session.items;
  useLayoutEffect(() => {
    if (!profiling || !visible) return;
    const last = items.at(-1);
    if (last?.kind === "message" && last.turnId && last.text) markTurn(last.turnId, "messageCommit");
  }, [items, visible]);
  const previous = useRef<ReturnType<typeof indexTranscript> | undefined>(undefined);
  const index = useMemo(() => {
    const start = profiling ? performance.now() : 0;
    const result = indexTranscript(items, previous.current);
    if (profiling) sample("agent.index", start);
    return result;
  }, [items]);
  const [search] = useState(createTranscriptSearch);
  useLayoutEffect(() => {
    search.commit(index, previous.current);
    previous.current = index;
  }, [index, search]);
  const rows = index.rows;
  const hasEarlier = remote ? Boolean(onLoadEarlier) : Boolean(session.older);
  const loadEarlier = () => {
    if (!hasEarlier || session.readingOlder || session.running || session.rewind || session.queue.length) return;
    const scroller = scrollRef.current;
    if (!scroller) return;
    const top = scroller.getBoundingClientRect().top;
    const node = Array.from(scroller.querySelectorAll<HTMLElement>("[data-transcript-row]"))
      .find(element => element.getBoundingClientRect().bottom > top);
    const row = rows[Number(node?.dataset.transcriptRow)];
    if (row && node) {
      anchor.current = { key: row.key, y: node.getBoundingClientRect().top - top, items };
      stickRef.current = false;
    }
    if (remote) onLoadEarlier?.();
    else void useAgents.getState().loadOlder(session.agent, session.name);
  };
  const virtual = rows.length > VIRTUAL_ROWS;
  const dirty = useRef(new Set<number>());
  const cachedLayout = useRef<{ layout: TranscriptLayout; runs: typeof expandedRuns; rows: TranscriptGroup[] } | undefined>(undefined);
  const layout = useMemo(() => {
    const cache = cachedLayout.current;
    const reused = cache?.runs !== expandedRuns ? 0
      : cache.rows === rows ? rows.length : index.reused;
    const start = profiling ? performance.now() : 0;
    const next = buildLayout(rows.length, i => {
      const row = rows[i];
      return heightsRef.current[row.key] ?? estimateTranscriptHeight(row, row.kind === "run" && Boolean(expandedRuns[row.groupKey]));
    }, gap, cache?.layout, reused, dirty.current);
    if (profiling) sample("agent.layout", start);
    return next;
  }, [rows, index, gap, expandedRuns, heightTick]);
  useLayoutEffect(() => {
    cachedLayout.current = { layout, runs: expandedRuns, rows };
    dirty.current.clear();
  }, [layout, expandedRuns, rows]);

  useEffect(() => {
    const root = scrollRef.current?.closest<HTMLElement>("[data-text-find]");
    if (!root) return;
    return registerTranscriptFind(root, {
      virtualRows: true,
      matchRows: (query, caseSensitive) => search.match(index, query, caseSensitive),
      revealRow: (row) => {
        const scroller = scrollRef.current;
        if (!scroller) return;
        const target = rows[row];
        if (!target) return;
        if (target.kind === "run" && target.detailCount && !expandedRuns[target.groupKey]) {
          setExpandedRuns(current => ({ ...current, [target.groupKey]: true }));
        }
        if (target.kind === "activity" && target.items.length > 1 && !expandedActivity[target.key]) {
          setExpandedActivity(current => ({ ...current, [target.key]: true }));
        }
        stickRef.current = false;
        scroller.scrollTop = Math.max(0, rowOffset(layout, row) - 24);
        savedScrollTopRef.current = scroller.scrollTop;
        setScrollTop(scroller.scrollTop);
        const node = scroller.querySelector(`[data-transcript-row="${row}"]`);
        if (node instanceof HTMLElement) node.scrollIntoView({ block: "nearest" });
      },
    });
  }, [index, rows, expandedRuns, expandedActivity, layout, search]);

  const parent = !remote && /^orchestrator-[0-9a-f-]{36}$/.test(session.name);
  const worker = !remote && /^assignment-[0-9a-f-]{36}$/.test(session.name);
  const managed = parent || worker;
  const renderItem = (item: TranscriptItem, index: number, showCompletionNote = true) => {
    const id = `agent-item-${item.id.replace(/[^\w-]/g, "_")}`;
    switch (item.kind) {
      case "user": {
        if (managed) {
          const text = worker ? assignmentText(item.text) : item.text;
          const review = parent && /^Review progress · (\d+ of \d+) assignments reviewed$/.exec(text);
          // Older parents saved only the short goal, not the inclusion metadata.
          const rules = parent && !item.skills && !item.rules?.length ? undefined : item.rules;
          return <div id={id} key={item.id} data-chat-user={item.id} className={cn("min-w-0", review
            ? "mt-1 flex flex-wrap items-start justify-between gap-x-3 gap-y-1 border-t border-zinc-800 pt-3 text-zinc-400"
            : worker ? "space-y-2 border-b border-zinc-800 pb-3" : "ml-auto w-fit max-w-[90%] space-y-1")}>
            {review ? <div className="flex min-w-0 items-center gap-2 py-0.5" title={text}>
              <Clock aria-hidden size={14} className="shrink-0" />
              <span>At review start · {review[1]} reviewed</span>
            </div> : <>
              {worker && <h3 className="flex items-center gap-2 font-semibold text-zinc-100"><Network size={15} aria-hidden className="text-sky-400"/>From Orchestrator</h3>}
              <AgentMarkdown id={`${id}-text`} source={text} project={project} user={!worker} copyCodeBlocks renderMermaid />
              {text !== item.text && <details className="text-zinc-400"><summary className="cursor-pointer">Original assignment</summary>
                <pre className="max-h-48 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere]">{item.text}</pre>
              </details>}
            </>}
            <div className={cn("orchestrator-includes flex min-w-0 flex-wrap gap-x-2 [&>details]:ml-0 [&>span]:ml-0", !worker && !review && "justify-end")}>
              <MessageIncludes id={id + "-rules"} kind="rule" names={rules} />
              <MessageIncludes id={id + "-skills"} kind="skill" names={item.skills} />
            </div>
          </div>;
        }
        if (item.planId && project) {
          const planId = item.planId;
          const active = session.plan?.turnId === planId;
          const plan = active ? session.plan : savedPlans(project, session.agent, session.name).completed?.find(p => p.turnId === planId);
          const name = plan ? planDetails(plan.markdown).name : item.text.replace(/^Build plan: /, "");
          const blocked = !plan || (!active && Boolean(session.plan));
          const busy = Boolean(session.running || session.queue.length);
          const action = planBuildAction(session.workMode);
          const run = (build: boolean) => useAgents.getState().usePlan(session.key, planId, build);
          return (
            <div id={id + "-wrap"} key={item.id} className="min-w-0">
              <div id={id} data-chat-user={item.id} className="ml-auto flex w-fit min-w-0 max-w-full items-center gap-2 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs">
                <span className="shrink-0 text-sky-400">{plan && !active ? "Completed" : "Plan"}</span>
                <span className="truncate font-medium text-zinc-100" title={name}>{name}</span>
                <Button id={id + "-edit"} size="xs" disabled={blocked || (!active && busy)} onClick={() => run(false)}>Edit</Button>
                <Button id={id + "-build"} size="xs" variant="primary" title={action.title} disabled={action.disabled || blocked || busy || !plan?.markdown.trim()} onClick={() => run(true)}>Build</Button>
              </div>
              <MessageIncludes id={id + "-rules"} kind="rule" names={item.rules} />
              <MessageIncludes id={id + "-skills"} kind="skill" names={item.skills} />
              <SwarmRunCard project={project} id={id + "-swarm"} turn={item.swarmId ?? item.turnId} />
              {item.cheapId && <CheapRunCard project={project} id={id + "-cheap"} turn={item.cheapId} />}
            </div>
          );
        }
        const mentioned = new Set(mentionSpans(item.text).map((span) => span.token));
        const attached = item.context.filter((entry) => {
          const token = contextMentionToken(entry);
          return token == null || !mentioned.has(token);
        });
        return (
          <div id={id+"-wrap"} key={item.id} className="min-w-0">
          <div id={id} key={item.id} data-chat-user={item.id} className="ml-auto flex w-fit min-w-0 max-w-[90%] flex-col items-end gap-1">
            {item.media.length > 0 ? (
              <div id={`${id}-media`} className="flex flex-wrap justify-end gap-1">
                {item.media.map((file, mediaIndex) => (
                  <span id={`${id}-media-${mediaIndex}`} key={`${file.path}:${mediaIndex}`} data-attachment-media={mediaIndex} className="flex items-center gap-1 rounded bg-zinc-800 px-1.5 py-0.5 text-[10.5px] text-zinc-300" title={file.path}>
                    {file.kind === "video" ? <Film id={`${id}-media-icon-${mediaIndex}`} size={11} className="shrink-0 text-sky-300" /> : null}
                    <span id={`${id}-media-name-${mediaIndex}`} className="max-w-40 truncate font-mono">
                      {file.name}
                    </span>
                  </span>
                ))}
              </div>
            ) : null}
            {attached.length > 0 || item.historyLabels?.length ? (
              <div id={`${id}-context`} className="flex flex-wrap justify-end gap-1">
                {item.historyLabels?.map((label, index) => (
                  <span id={`${id}-history-${index}`} key={index} title={label} className="max-w-60 truncate rounded bg-zinc-800 px-1.5 py-0.5 text-[10.5px] text-sky-300">
                    {fileName(label) || label}
                  </span>
                ))}
                {attached.map((context) => {
                  if (context.page) {
                    return (
                      <span
                        id={`${id}-context-${context.id}`}
                        key={context.id}
                        data-attachment-id={context.id}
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
                        data-attachment-id={context.id}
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
                  return context.folder || context.pasted ? (
                    <span id={`${id}-context-${context.id}`} key={context.id} data-attachment-id={context.id} title={path} className="inline-flex items-center gap-1 rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10.5px] text-sky-300">
                      {label}
                      {context.pasted && <AttachmentPreviewButton id={`${id}-preview-${context.id}`} project={project} item={context} />}
                    </span>
                  ) : (
                    <button
                      id={`${id}-context-${context.id}`}
                      key={context.id}
                      data-attachment-id={context.id}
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
              <AgentMarkdown id={`${id}-text`} source={item.text} project={project} remote={remote} user copyCodeBlocks renderMermaid />
            ) : null}
            <MessageIncludes id={id + "-rules"} kind="rule" names={item.rules} count={item.ruleCount} />
            <MessageIncludes id={id + "-skills"} kind="skill" names={item.skills} count={item.skillCount} />
          </div>
          {!remote && <SwarmRunCard project={project} id={id+"-swarm"} turn={item.swarmId??item.turnId} />}
          {item.cheapId && <CheapRunCard project={project} id={id + "-cheap"} turn={item.cheapId} />}
          </div>
        );
      }
      case "message": {
        const update = parent && item.turnId !== runningTurn && decisionText(item.text);
        if (update) return <div id={id} key={item.id} data-chat-reply={item.id} className="min-w-0 space-y-1">
          <AgentMarkdown id={`${id}-body`} source={update} project={project} copyCodeBlocks renderMermaid />
          <details className="text-zinc-400"><summary className="cursor-pointer">Coordination details</summary>
            <pre className="max-h-48 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere]">{item.text}</pre>
          </details>
        </div>;
        const report = !remote && parseReport(item.text);
        if (report) return <SecurityTestReport key={item.id} id={id} report={report} project={project}
          retry={report.retry && project && !session.running ? () => {
            const store = useAgents.getState();
            if (store.project === project && store.states[session.key]?.recordId === session.recordId)
              store.send(report.focus, { agent: session.agent, session: session.name, workMode: "security-test",
                retryReview: report.retry!, context: [], media: [] });
          } : undefined} />;
        return (
          <div id={id} key={item.id} data-chat-reply={item.id} className="flex flex-col items-start gap-1.5">
            <AgentMarkdown
              id={`${id}-body`}
              source={planReply(item.text, item.turnId === runningTurn) || (item.turnId === runningTurn ? "Updating plan…" : "Plan update")}
              project={project}
              remote={remote}
              streaming={item.turnId === runningTurn}
              copyCodeBlocks
              renderMermaid
            />
          </div>
        );
      }
      case "thought":
        return <Thought key={item.id} id={id} text={item.text} live={item.turnId === runningTurn && index === items.length - 1} />;
      case "tool":
        return <ToolCallCard key={item.id} item={item} project={project} onOpenDiff={onOpenDiff} agent={session.agent} session={session.name} />;
      case "plan":
        return <Plan key={item.id} id={id} entries={item.entries} />;
      case "permission":
        return (
          <div id={id} key={item.id} className="flex items-center gap-1.5 text-xs text-amber-300">
            <ShieldAlert id={`${id}-icon`} size={13} />
            <span id={`${id}-text`}>{item.title} requested permission.</span>
          </div>
        );
      case "result": {
        const { result } = item;
        const note = showCompletionNote ? completionNote(items, index) : null;
        const ok = result.status === "done";
        const showLogs = expandedLogs[item.id];
        return (
          <div id={id} key={item.id} className="flex flex-col gap-1.5">
            {note ? (
              <div id={`${id}-completion-note`} className="rounded-md border border-zinc-800 px-3 py-2 text-sm text-zinc-300">
                <span className="mb-1 block text-[10px] text-zinc-500">ce-ade completion note</span>
                <p>{note}</p>
              </div>
            ) : null}
            <div id={`${id}-line`} className={cn("flex items-center gap-2", managed ? "text-zinc-400" : "text-[11px] text-zinc-500")}>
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
              <TurnError id={id} item={item} showLogs={showLogs} onRetry={onRetry} setExpandedLogs={setExpandedLogs} />
            ) : null}
          </div>
        );
      }
    }
  };

  const renderRow = (row: TranscriptGroup): ReactNode => {
    if (row.kind === "item") return renderItem(row.item, row.index, row.showCompletionNote);
    if (row.kind === "activity") {
      if (row.items.length === 1 && row.items[0].kind === "tool") {
        return <ToolCallCard key={row.key} item={row.items[0]} project={project} onOpenDiff={onOpenDiff} agent={session.agent} session={session.name} />;
      }
      const activityId = sid(`agent-activity-${row.key.replace(/[^\w-]/g, "_")}`);
      const open = Boolean(expandedActivity[row.key]);
      const last = row.items[row.items.length - 1];
      const live = Boolean(runningTurn && last.turnId === runningTurn && last === items[items.length - 1]);
      return (
        <ActivityGroup
          key={row.key}
          id={activityId}
          items={row.items}
          open={open}
          live={live}
          onToggle={() => setExpandedActivity((current) => ({ ...current, [row.key]: !current[row.key] }))}
        >
          {row.items.map((entry, entryIndex) => entry.kind === "thought"
            ? <Thought key={entry.id} id={`agent-item-${entry.id.replace(/[^\w-]/g, "_")}`} text={entry.text} live={live && entryIndex === row.items.length - 1} />
            : <ToolCallCard key={entry.id} item={entry} initiallyOpen={false} project={project} onOpenDiff={onOpenDiff} agent={session.agent} session={session.name} />)}
        </ActivityGroup>
      );
    }
    const result = items[row.lastIndex];
    const open = Boolean(expandedRuns[row.groupKey]);
    const runId = sid(`agent-run-${row.groupKey.replace(/[^\w-]/g, "_")}`);
    const actions = row.detailCount > 0 && (
      <button id={`${runId}-toggle`} type="button" aria-expanded={open} aria-controls={`${runId}-details`}
        onClick={() => setExpandedRuns((current) => ({ ...current, [row.groupKey]: !current[row.groupKey] }))}
        className={cn("flex items-center gap-1.5 text-zinc-400 hover:text-zinc-200", managed ? "rounded px-1 py-0.5 hover:bg-zinc-800" : "self-start text-xs")}>
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        {managed ? `${row.detailCount} action${row.detailCount === 1 ? "" : "s"}` : `${open ? "Hide" : "Show"} actions (${row.detailCount})`}
      </button>
    );
    return (
      <div id={runId} className={cn("flex min-w-0 w-full flex-col gap-2", !managed && "overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900/30 px-3 py-2.5")}>
        <div id={`${runId}-summary`} className="flex min-w-0 flex-col gap-1.5 [&>*]:min-w-0">
          {managed ? <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <h3 id={`${runId}-heading`} className="flex items-center gap-2 font-semibold text-zinc-100">
              {parent ? <Network size={15} aria-hidden className="shrink-0 text-sky-400" /> : <MessageCircle size={15} aria-hidden className="shrink-0 text-sky-400" />}
              {parent ? "Orchestrator update" : "Assignment report"}
            </h3>
            {actions}
          </div> : <span id={`${runId}-heading`} className="text-[10px] font-medium tracking-wide text-zinc-500 uppercase">Run summary</span>}
          {row.hasSummary ? renderItem(items[row.summaryIndex], row.summaryIndex) : (
            <p id={`${runId}-fallback`} className={managed ? "text-zinc-300" : "text-sm text-zinc-300"}>
              {row.hasResult && result?.kind === "result" && result.result.status === "cancelled"
                ? "This run was cancelled. Some work may be incomplete."
                : row.hasResult && result?.kind === "result" && result.result.status !== "done"
                  ? result.result.message ?? `This run ${TURN_LABELS[result.result.status].toLowerCase()}.`
                  : row.detailCount > 0
                    ? "This run ended without a final summary. Expand actions to review what happened."
                    : "This run ended without a final summary."}
            </p>
          )}
          {open ? null : <RunImages id={`${runId}-images`} sources={runImages(items, row.userIndex + 1, row.endIndex, row.summaryIndex)} project={project} />}
          {row.hasResult && result ? renderItem(result, row.lastIndex, false) : null}
        </div>
        {row.detailCount > 0 ? (
          <>
            {!managed && actions}
            {open ? (
              <div id={`${runId}-details`} className="flex flex-col gap-2 border-t border-zinc-800 pt-2">
                {groupTranscript(items, row.userIndex + 1, row.hasResult ? row.lastIndex : row.endIndex).map(detail =>
                  detail.kind === "item" && (detail.index === row.summaryIndex || startupWarning(detail.item)) ? null : renderRow(detail)
                )}
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    );
  };

  // Start at the tail when following output. Mounting the first page and then
  // jumping to the last page would parse two sets of Markdown before paint.
  const pending = anchor.current;
  const anchoredRow = pending && pending.items !== items && items.length > pending.items.length &&
    (remote ? items.at(-1)?.id === pending.items.at(-1)?.id : items.at(-1) === pending.items.at(-1)) ? rows.findIndex(row => row.key === pending.key) : -1;
  const offset = anchoredRow >= 0 ? rowOffset(layout, anchoredRow) : virtual && stickRef.current
    ? Math.max(0, rowOffset(layout, rows.length) - viewport)
    : scrollTop;
  const overscan = stickRef.current ? 2 : undefined;
  const windowRange = virtual ? visibleRange(layout, offset, viewport, overscan) : { start: 0, end: rows.length, padTop: 0, padBottom: 0 };
  windowStartRef.current = windowRange.start;
  const rowDeps = (row: TranscriptGroup): unknown[] => {
    const base = [row.kind, project, session.key, onOpenDiff];
    if (row.kind === "activity") {
      const last = row.items[row.items.length - 1];
      return [...base, ...row.items, Boolean(expandedActivity[row.key]), Boolean(runningTurn && last.turnId === runningTurn && last === items[items.length - 1])];
    }
    if (row.kind === "item") {
      const item = row.item;
      const deps: unknown[] = [...base, item, row.showCompletionNote];
      if (item.kind === "user" && item.planId) deps.push(session.plan, session.workMode, runningTurn, session.queue.length);
      if (item.kind === "message") deps.push(item.turnId === runningTurn);
      if (item.kind === "thought") deps.push(item.turnId === runningTurn && row.index === items.length - 1);
      if (item.kind === "result") return [...deps, expandedLogs[item.id], onRetry];
      return deps;
    }
    const open = Boolean(expandedRuns[row.groupKey]);
    return [...base, open, row.detailCount, row.hasSummary, row.hasResult, items[row.summaryIndex],
      items[row.lastIndex], expandedLogs, onRetry, runningTurn,
      ...(open ? items.slice(row.userIndex, row.endIndex) : [])];
  };
  const renderedItems = rows.slice(windowRange.start, windowRange.end).map((row, offset) => {
    const index = windowRange.start + offset;
    const end = row.kind === "item" ? row.index : row.kind === "run" ? row.lastIndex : items.lastIndexOf(row.items[row.items.length - 1]);
    const next = items[end + 1];
    const summary = end >= 0 && (!next || next.kind === "user" || next.turnId !== items[end].turnId);
    const rowId = sid(`agent-transcript-row-${row.key.replace(/[^\w-]/g, "_")}`);
    return (
      <div id={`${rowId}-slot`} key={row.key} data-transcript-row={index}>
        <StableRow id={rowId} deps={rowDeps(row)} render={() => renderRow(row)} />
        {summary && project && <TurnChangesSummary id={rowId+"-changes"} session={session} end={end} project={project} />}
      </div>
    );
  });

  useLayoutEffect(() => {
    const becameVisible = !prevVisibleRef.current && visible;
    prevVisibleRef.current = visible;
    const scroller = scrollRef.current;
    if (!scroller || !visible || scroller.clientHeight <= 0) return;
    const list = scroller.querySelector<HTMLElement>(`#${CSS.escape(sid("agent-transcript-items"))}`);
    if (list) {
      const nextGap = Number.parseFloat(getComputedStyle(list).rowGap || getComputedStyle(list).gap) || 0;
      if (Math.abs(nextGap - gap) > 0.5) setGap(nextGap);
    }
    let changed = false;
    let aboveDelta = 0;
    scroller.querySelectorAll<HTMLElement>("[data-transcript-row]").forEach((node) => {
      const index = Number(node.dataset.transcriptRow);
      const row = rows[index];
      if (!row) return;
      const height = node.getBoundingClientRect().height;
      const previous = heightsRef.current[row.key];
      if (height > 0 && Math.abs((previous ?? 0) - height) > 1) {
        if (previous != null && index < windowStartRef.current) aboveDelta += height - previous;
        heightsRef.current[row.key] = height;
        dirty.current.add(layoutBlock(index));
        changed = true;
      }
    });
    const anchoredNode = anchoredRow >= 0 ? scroller.querySelector<HTMLElement>(`[data-transcript-row="${anchoredRow}"]`) : null;
    if (anchoredNode && pending) {
      scroller.scrollTop += anchoredNode.getBoundingClientRect().top - scroller.getBoundingClientRect().top - pending.y;
      if (!changed) anchor.current = null;
      setAwayFromBottom(scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > 140);
    } else if (becameVisible) {
      scroller.scrollTop = stickRef.current ? scroller.scrollHeight : savedScrollTopRef.current;
    } else {
      if (aboveDelta && !stickRef.current) scroller.scrollTop += aboveDelta;
      if (stickRef.current) scroller.scrollTop = scroller.scrollHeight;
    }
    savedScrollTopRef.current = scroller.scrollTop;
    if (virtual || anchoredNode) setScrollTop(scroller.scrollTop);
    if (scroller.clientHeight > 0) setViewport(scroller.clientHeight);
    if (changed) setHeightTick((tick) => tick + 1);
  }, [visible, session.items, runningTurn, heightTick, expandedRuns, expandedLogs, expandedActivity, virtual, rows, gap, session.key, windowRange.start, windowRange.end, anchoredRow, pending, runSummary?.key]);

  useLayoutEffect(() => {
    if (!session.readingOlder && anchoredRow < 0) anchor.current = null;
  }, [session.readingOlder, anchoredRow, session.key]);

  const runningLabel = useMemo(() => {
    if (!session.running) return "";
    if (session.running.cancelling) return "Cancelling…";
    if (session.running.awaitingSummary) return "Waiting for run summary…";
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const item = items[i];
      if (item.turnId !== session.running.turnId) break;
      if (item.kind === "tool" && (item.status === "pending" || item.status === "in_progress")) {
        return item.toolKind === "edit" ? "Editing files…" : `Running ${item.title}…`;
      }
      if (item.kind === "thought") return `${session.agent} is thinking…`;
      if (item.kind === "message") return `${session.agent} is writing…`;
    }
    if (session.running.stage && now - session.running.startedAt >= 500) {
      switch (session.running.stage) {
        case "preparing": return "Preparing message…";
        case "starting": return `Starting ${session.agent}…`;
        case "integration": return "Waiting for the project server…";
        case "launched": return `Waiting for ${session.agent}…`;
      }
    }
    return `${session.agent} is working…`;
  }, [items, session.agent, session.running, now]);

  const jumpToBottom = () => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    stickRef.current = true;
    setAwayFromBottom(false);
    scroller.scrollTop = scroller.scrollHeight;
    savedScrollTopRef.current = scroller.scrollTop;
    setScrollTop(scroller.scrollTop);
  };

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        id={sid("agent-transcript")}
        data-visible-agent-turn={visible ? runningTurn : undefined}
        ref={scrollRef}
        onScroll={(event) => {
          const target = event.currentTarget;
          if (!visible || target.clientHeight <= 0) return;
          savedScrollTopRef.current = target.scrollTop;
          const distance = target.scrollHeight - target.scrollTop - target.clientHeight;
          stickRef.current = distance < 40;
          setAwayFromBottom(distance > 140);
          setScrollTop(target.scrollTop);
          setViewport(target.clientHeight);
          if (target.scrollTop < 64 && distance > 140 && !session.olderError && !anchor.current) loadEarlier();
        }}
        className={cn("min-h-0 flex-1 overflow-y-auto px-3 py-3", managed && "orchestrator-text")}
      >
        {hasEarlier && !session.running ? (
          <div id={sid("agent-history-controls")} className="mb-2 text-center text-xs text-zinc-400">
            <button id={sid("agent-history-earlier")} type="button" className="rounded px-2 py-1 hover:bg-zinc-800 hover:text-zinc-200 focus-visible:outline-2 disabled:opacity-60"
              disabled={Boolean(session.readingOlder || session.rewind || session.queue.length)} onClick={loadEarlier}>
              {session.readingOlder ? "Loading earlier messages…" : session.olderError ? "Retry earlier messages" : "Load earlier messages"}
            </button>
            {session.olderError && <p role="alert">{session.olderError}</p>}
          </div>
        ) : null}
        {items.length === 0 && session.readingHistory && showLoading && <p role="status" className="text-xs text-zinc-400">Opening chat…</p>}
        <div
          id={sid("agent-transcript-items")}
          className="flex flex-col"
          style={{ gap: "var(--chat-message-gap)", paddingTop: windowRange.padTop, paddingBottom: windowRange.padBottom }}
        >
          {renderedItems}
          {session.running ? (
            <div id={sid("agent-working")} className={cn("flex items-center gap-2 text-violet-300", !managed && "text-xs")}>
              <Loader2 id={sid("agent-working-icon")} size={12} className="animate-spin motion-reduce:animate-none" />
              <span id={sid("agent-working-label")}>{runningLabel}</span>
              <span className={cn("tabular-nums", managed ? "text-zinc-400" : "text-[11px] text-zinc-500")}>
                {formatDuration(Math.max(0, now - session.running.startedAt))}
              </span>
            </div>
          ) : null}
        </div>
        {runSummary}
      </div>
      {awayFromBottom ? (
        <button
          id={sid("agent-scroll-bottom")}
          type="button"
          onClick={jumpToBottom}
          className="absolute right-4 bottom-3 z-10 flex items-center gap-1.5 rounded-full border border-zinc-700 bg-zinc-900/95 px-2.5 py-1 text-[11px] text-zinc-200 shadow-lg backdrop-blur hover:border-zinc-600 hover:bg-zinc-800"
        >
          {session.running ? <span className="size-1.5 animate-pulse rounded-full bg-sky-400" /> : null}
          <ArrowDown size={11} />
          <span>Jump to latest</span>
        </button>
      ) : null}
    </div>
  );
});
